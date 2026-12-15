import { execFile, spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, realpathSync } from 'node:fs';
import { lstat, mkdir, mkdtemp, readFile, realpath, rename, rm, writeFile } from 'node:fs/promises';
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

export function hostSandboxAvailable(): boolean {
  if (process.platform === 'darwin') return existsSync('/usr/bin/sandbox-exec');
  if (process.platform === 'linux') return spawnSync('bwrap', ['--version'], { stdio: 'ignore' }).status === 0;
  return false;
}

export async function codingDemoSupported(stateDirectory: string): Promise<boolean> {
  if (!hostSandboxAvailable()) return false;
  let probe: string | undefined;
  try {
    const root = resolve(stateDirectory, 'coding-demo');
    await mkdir(root, { recursive: true, mode: 0o700 });
    probe = await mkdtemp(join(root, 'probe-'));
    const verification = await realpath(probe);
    await writeFiles(verification, {
      'test/acceptance.test.js': "require('node:assert/strict').ok(process.permission);",
    });
    await runAcceptanceProcess(verification, 5_000);
    return true;
  } catch {
    return false;
  } finally {
    if (probe) await rm(probe, { recursive: true, force: true }).catch(() => {});
  }
}

const profilePath = (value: string) => value.replaceAll('\\', '\\\\').replaceAll('"', '\\"');

export function codingDemoHostSandbox(verification: string, node: string, nodeArgs: readonly string[]): {
  command: string; args: string[];
} {
  if (process.platform === 'darwin') {
    if (!existsSync('/usr/bin/sandbox-exec')) throw new CodingDemoSandboxUnavailable();
    const runtime = existsSync(node) ? realpathSync(node) : node;
    const profile = [
      '(version 1)',
      '(deny default)',
      '(allow process*)',
      '(allow file-map-executable)',
      '(allow file-read-xattr)',
      '(allow file-read-metadata)',
      // The host layer restricts reads to the runtime, the verification directory and the root
      // directory entry itself; Node's permission model is not a security boundary for
      // untrusted code, so the allow-list must not fall back to a global file read.
      '(allow file-read-data',
      '  (literal "/")',
      `  (subpath "${profilePath(verification)}")`,
      `  (literal "${profilePath(runtime)}")`,
      `  (literal "${profilePath(node)}")`,
      '  (subpath "/System") (subpath "/usr") (subpath "/Library") (subpath "/private/etc") (subpath "/dev"))',
      `(allow file-write* (subpath "${profilePath(verification)}"))`,
      '(allow sysctl-read)',
      '(allow mach-lookup)',
      '(allow ipc-posix*)',
      '(deny network*)',
    ].join('\n');
    return { command: '/usr/bin/sandbox-exec', args: ['-p', profile, node, ...nodeArgs] };
  }
  if (process.platform === 'linux') {
    if (!hostSandboxAvailable()) throw new CodingDemoSandboxUnavailable();
    const nodeDir = dirname(node);
    const covered = ['/usr', '/bin', '/lib', '/lib64', '/etc'].some(prefix =>
      nodeDir === prefix || nodeDir.startsWith(prefix + '/'));
    const libs = ['/lib', '/lib64'].filter(path => existsSync(path))
      .flatMap(path => ['--ro-bind', path, path]);
    return { command: 'bwrap', args: [
      '--unshare-all', '--die-with-parent', '--new-session', '--dev', '/dev', '--proc', '/proc', '--tmpfs', '/tmp',
      '--ro-bind', '/usr', '/usr', '--ro-bind', '/bin', '/bin', '--ro-bind', '/etc', '/etc', ...libs,
      ...(covered ? [] : ['--ro-bind', nodeDir, nodeDir]),
      '--bind', verification, verification, '--chdir', verification, '--', node, ...nodeArgs,
    ] };
  }
  throw new CodingDemoSandboxUnavailable();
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

async function runAcceptanceProcess(verification: string, timeout: number, signal?: AbortSignal) {
  const env: NodeJS.ProcessEnv = { NODE_OPTIONS: '' };
  for (const name of ['PATH', 'LANG', 'LC_ALL', 'TZ', 'SystemRoot', 'WINDIR']) {
    if (process.env[name]) env[name] = process.env[name];
  }
  env.HOME = verification;
  env.TMPDIR = verification;
  env.TEMP = verification;
  env.TMP = verification;
  const args = codingDemoAcceptanceArgs(verification, process.allowedNodeEnvironmentFlags);
  const sandbox = codingDemoHostSandbox(verification, process.execPath, args);
  await runNode(sandbox.command, sandbox.args, {
    cwd: verification, timeout, signal, env,
  });
}

async function acceptance(root: string, files: CodingDemoInput['files'], source: Record<string, string>, signal?: AbortSignal) {
  // Resolve the real path so the Node permission allow-list matches the directory Node sees on macOS.
  const verification = await realpath(await mkdtemp(join(root, 'verify-')));
  await writeFiles(verification, { ...source, 'package.json': files['package.json'],
    ...Object.fromEntries(fixedTests.map(path => [path, files[path]])) });
  try {
    await runAcceptanceProcess(verification, 120_000, signal);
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
          // The agent cannot run bash, so give it the incoming acceptance result as read-only feedback.
          const initialSource = await sourceSnapshot(workspace, input);
          const initialAcceptance = await acceptance(root, input.files, initialSource, signal);
          await writeFile(join(workspace, 'test', 'acceptance.result.json'), JSON.stringify(initialAcceptance, null, 2));
          await writeFiles(workspace, { ['.agents/skills/' + codingDemoSkill + '/SKILL.md']: input.skill });
          trace = await runCodingDemoOpenCode({
            binary: options.binary, cwd: workspace, model: options.model, configPath: options.configPath,
            traceId: input.traceId, signal,
            prompt: 'Load the patchCodingAgent skill with the skill tool and follow its instructions to repair the sample order service. '
              + 'Read README.md and test/acceptance.result.json first. The platform will run the full acceptance after you finish. '
              + 'Do not run tests, change tests, or install dependencies.',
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
