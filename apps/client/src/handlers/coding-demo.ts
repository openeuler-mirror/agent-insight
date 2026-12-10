import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { lstat, mkdir, mkdtemp, readFile, realpath, rename, writeFile } from 'node:fs/promises';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { promisify } from 'node:util';
import { codingDemoAcceptance, codingDemoCapability, codingDemoInput, codingDemoSkill,
  type CodingDemoInput } from '../../../../packages/core/foundation/device-protocol/coding-demo';
import type { DeviceCommandHandler } from '../bootstrap/device-command-worker';
import { runCodingDemoOpenCode } from '../capabilities/execution/coding-demo-opencode';

const runNode = promisify(execFile);
const acceptanceFile = join('test', 'acceptance.result.json');
const fixedTests = ['test/acceptance.test.js', 'test/support/harness.js'];

function resultError(code: string) {
  return { outcome: 'failed', error: { code, message: 'Coding Demo execution did not complete.',
    error_id: randomUUID(), request_id: randomUUID(), retryable: false } };
}

async function writeFiles(dir: string, files: Readonly<Record<string, string>>) {
  for (const [path, content] of Object.entries(files)) {
    const destination = join(dir, path);
    await mkdir(dirname(destination), { recursive: true });
    await writeFile(destination, content, { flag: 'wx' });
  }
}

async function sourceSnapshot(workspace: string, input: CodingDemoInput) {
  const root = await realpath(workspace);
  const source = Object.keys(input.files).filter(path => path.startsWith('src/'));
  return Object.fromEntries(await Promise.all(source.map(async path => {
    const file = join(root, path);
    const resolved = await realpath(file);
    const metadata = await lstat(file);
    if (relative(root, resolved).split(sep).join('/') !== path || !metadata.isFile() || metadata.size > 512 * 1024) {
      throw new Error('DEVICE_DEMO_SOURCE_INVALID');
    }
    return [path, await readFile(file, 'utf8')];
  })));
}

export const CODING_DEMO_SANDBOX_UNAVAILABLE = 'DEVICE_DEMO_SANDBOX_UNAVAILABLE';

export class CodingDemoSandboxUnavailable extends Error {
  readonly code = CODING_DEMO_SANDBOX_UNAVAILABLE;

  constructor() {
    super('Coding Demo acceptance sandbox is unavailable.');
    this.name = 'CodingDemoSandboxUnavailable';
  }
}

export function codingDemoAcceptanceArgs(verification: string, flags: ReadonlySet<string>,
  version = process.versions.node): string[] {
  const permission = flags.has('--permission') ? '--permission'
    : flags.has('--experimental-permission') ? '--experimental-permission' : undefined;
  // Node 22.13 accepts --experimental-test-isolation on the CLI but does not list it in
  // allowedNodeEnvironmentFlags, so choose the pre-rename flag from the runtime version.
  const [major, minor] = version.split('.').map(Number);
  const isolation = flags.has('--test-isolation') ? '--test-isolation=none'
    : major > 22 || (major === 22 && minor >= 8) ? '--experimental-test-isolation=none' : undefined;
  if (!permission || !isolation || !flags.has('--allow-fs-read') || !flags.has('--allow-fs-write')) {
    throw new CodingDemoSandboxUnavailable();
  }
  return [permission, '--allow-fs-read=' + verification, '--allow-fs-write=' + verification,
    '--test', isolation, 'test/acceptance.test.js'];
}

async function acceptance(root: string, files: CodingDemoInput['files'], source: Record<string, string>, signal?: AbortSignal) {
  // Resolve the real path so the Node permission allow-list matches the directory Node sees on macOS.
  const verification = await realpath(await mkdtemp(join(root, 'verify-')));
  await writeFiles(verification, { ...source, 'package.json': files['package.json'],
    ...Object.fromEntries(fixedTests.map(path => [path, files[path]])) });
  try {
    const env: NodeJS.ProcessEnv = { NODE_OPTIONS: '' };
    for (const name of ['PATH', 'LANG', 'LC_ALL', 'TZ', 'SystemRoot', 'WINDIR']) {
      if (process.env[name]) env[name] = process.env[name];
    }
    env.HOME = verification;
    env.TMPDIR = verification;
    env.TEMP = verification;
    env.TMP = verification;
    const args = codingDemoAcceptanceArgs(verification, process.allowedNodeEnvironmentFlags);
    await runNode(process.execPath, args, {
      cwd: verification, timeout: 120_000, signal, env,
    });
  } catch (error) {
    signal?.throwIfAborted();
    if (error instanceof CodingDemoSandboxUnavailable) throw error;
    if (typeof error !== 'object' || !error || !('code' in error) || error.code !== 1) throw error;
  }
  return codingDemoAcceptance.parse(JSON.parse(await readFile(join(verification, acceptanceFile), 'utf8')));
}

export function createCodingDemoHandler(options: { stateDirectory: string; binary: string; model?: string; configPath?: string }): DeviceCommandHandler {
  return {
    capability: codingDemoCapability,
    cancelled: () => resultError('DEVICE_DEMO_CANCELLED'),
    interrupted: () => resultError('DEVICE_DEMO_INTERRUPTED'),
    rejected: (_command, _result, error) => resultError(error.code),
    async execute(command, signal) {
      const validated = codingDemoInput.safeParse(command.input);
      if (!validated.success || command.messageId !== validated.data.runId || command.correlationId !== validated.data.sessionId) {
        return resultError('DEVICE_DEMO_COMMAND_INVALID');
      }
      const input = validated.data;
      const root = resolve(options.stateDirectory, 'coding-demo', input.sessionId);
      try {
        await mkdir(root, { recursive: true, mode: 0o700 });
        const workspace = await mkdtemp(join(root, input.runId + '-'));
        const snapshot = (step: string) => join(root, step + '.json');
        let files = input.files;
        if (input.step === 'round2' || input.step === 'verify') {
          try {
            const previous = JSON.parse(await readFile(snapshot(input.step === 'round2' ? 'round1' : 'round2'), 'utf8')) as Record<string, string>;
            files = Object.fromEntries(Object.entries(files).map(([path, content]) =>
              [path, path.startsWith('src/') && typeof previous[path] === 'string' ? previous[path] : content]));
          } catch (error) {
            if (!(error && typeof error === 'object' && 'code' in error && error.code === 'ENOENT')) throw error;
          }
        }
        await writeFiles(workspace, files);
        let trace: unknown;
        if (input.skill) {
          await writeFiles(workspace, { ['.agents/skills/' + codingDemoSkill + '/SKILL.md']: input.skill });
          trace = await runCodingDemoOpenCode({
            binary: options.binary, cwd: workspace, model: options.model, configPath: options.configPath,
            traceId: input.traceId, signal,
            prompt: 'Load the patchCodingAgent skill with the skill tool and follow its instructions to repair the sample order service. Use the tests as acceptance criteria. Do not change tests or install dependencies.',
          });
        }
        const source = await sourceSnapshot(workspace, input);
        const checked = await acceptance(root, input.files, source, signal);
        const saved = { acceptance: checked, source };
        const temporary = join(workspace, 'accepted.json');
        await writeFile(temporary, JSON.stringify(input.step === 'baseline' ? saved.acceptance : saved.source), { flag: 'wx' });
        await rename(temporary, snapshot(input.step));
        if (input.step !== 'baseline') {
          try {
            const baseline = codingDemoAcceptance.parse(JSON.parse(await readFile(snapshot('baseline'), 'utf8')));
            const failed = new Set(baseline.assertions.filter(item => item.status === 'failed').map(item => item.id));
            checked.regressions = checked.assertions.filter(item => item.status === 'failed' && !failed.has(item.id)).map(item => item.id);
          } catch (error) {
            if (!(error && typeof error === 'object' && 'code' in error && error.code === 'ENOENT')) throw error;
          }
        }
        return { outcome: 'processed', acceptance: checked, ...(trace !== undefined ? { trace } : {}) };
      } catch (error) {
        signal?.throwIfAborted();
        return resultError(error instanceof CodingDemoSandboxUnavailable
          ? CODING_DEMO_SANDBOX_UNAVAILABLE : 'DEVICE_DEMO_RUN_FAILED');
      }
    },
  };
}
