import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, join, relative } from 'node:path';
import { createInterface } from 'node:readline';
import type { Duplex } from 'node:stream';
import { deviceExecutionFailures, isDeviceSkillExecution, type DeviceEvaluationInput, type DeviceSourceTrial } from '../../../../../packages/core/foundation/device-protocol/evaluation-execution';
import { ApplicationError } from '../../../../../packages/core/foundation/common/errors/runtime';
import { probeCommand } from './environment-probe';

export interface NativeTrialRuntime {
  python: string;
  script: string;
  archives: string;
}

export type NativeTrialProvider = (signal: AbortSignal) => Promise<NativeTrialRuntime>;

interface Launch {
  harness: string;
  options: Record<string, string>;
  binary?: string;
  harnessEnv?: Record<string, string>;
  model?: string;
}

type Execute<T> = (args: string[], cwd: string, stdin: string, signal: AbortSignal, skillsDir?: string) => Promise<T>;

export const skillNotVerified = () => new ApplicationError({ code: 'DEVICE_SKILL_NOT_VERIFIED', category: 'invalid-content',
  safeMessage: deviceExecutionFailures.DEVICE_SKILL_NOT_VERIFIED, retryable: false });

// Only local, pinned sources are passed to Harbor. Never interpret a device input as a Git URL or host path.
async function stageSkills(root: string, execution: DeviceEvaluationInput['skillExecution']) {
  if (execution === undefined) return [];
  if (!isDeviceSkillExecution(execution)) throw new Error('Invalid device Skill snapshot');
  const snapshot = execution.skill;
  if (!snapshot) return [];
  const source = './skills/' + snapshot.name;
  for (const [path, content] of Object.entries(snapshot.files)) {
    const file = join(root, source, path);
    await mkdir(dirname(file), { recursive: true, mode: 0o700 });
    await writeFile(file, content, { flag: 'wx', mode: path.startsWith('scripts/') ? 0o700 : 0o600 });
  }
  return [source];
}

// A private socket per Trial. The task cannot provide the program, environment or import paths.
export async function runNativeTrial<T extends { text: string }>(runtime: NativeTrialRuntime,
  input: DeviceEvaluationInput, launch: Launch, execute: Execute<T>, signal: AbortSignal): Promise<T & { sourceTrial: DeviceSourceTrial }> {
  signal.throwIfAborted();
  await mkdir(runtime.archives, { recursive: true, mode: 0o700 });
  const root = await realpath(await mkdtemp(join(runtime.archives, 'trial-')));
  let completed = false;
  try {
    const skills = await stageSkills(root, input.skillExecution);
    signal.throwIfAborted();
    const child = spawn(runtime.python, ['-I', '-B', runtime.script], {
      cwd: root, stdio: ['pipe', 'ignore', 'ignore', 'pipe'],
      env: { PATH: process.env.PATH, HOME: process.env.HOME, ...launch.harnessEnv, LITELLM_LOCAL_MODEL_COST_MAP: 'True' },
    });
    const socket = child.stdio[3] as Duplex;
    const controller = new AbortController();
    const active = AbortSignal.any([signal, controller.signal]);
    const lines = createInterface({ input: socket });
    const stop = () => { lines.close(); child.kill('SIGKILL'); socket.destroy(); };
    const exited = new Promise<boolean>(resolve => {
      child.once('error', () => { controller.abort(); lines.close(); resolve(false); });
      child.once('exit', code => { controller.abort(); resolve(code === 0); });
    });
    signal.addEventListener('abort', stop, { once: true });
    const fail = () => { controller.abort(); stop(); };
    child.stdin!.on('error', fail);
    lines.on('error', fail);
    socket.on('error', fail);
    socket.once('close', () => lines.close());
    let result: T | undefined;
    try {
      child.stdin!.end(JSON.stringify({ prompt: input.prompt, timeoutMs: input.timeoutMs,
        harness: launch.harness, model: launch.model, options: launch.options, skills }));
      let workspace: string | undefined;
      for await (const line of lines) {
        active.throwIfAborted();
        const { operation, args, cwd, stdin, skillsDir } = JSON.parse(line);
        if (!Array.isArray(args) || !args.every(arg => typeof arg === 'string') ||
          !/^native-[a-zA-Z0-9_-]+\/workspace$/.test(relative(root, cwd)) || await realpath(cwd) !== cwd) {
          throw new Error('Invalid device workspace');
        }
        let stdout: string;
        if (operation === 'probe' && !workspace && !stdin) {
          workspace = cwd;
          if (!launch.binary && args.length) throw new Error('Unexpected gateway probe');
          stdout = launch.binary ? await probeCommand(launch.binary, args, { cwd, signal: active }) ?? '' : 'ready';
        } else if (operation === 'run' && cwd === workspace && !result && typeof stdin === 'string') {
          const snapshot = input.skillExecution?.skill;
          if (snapshot) {
            const base = dirname(cwd);
            if (typeof skillsDir !== 'string' || !isAbsolute(skillsDir) || !skillsDir.startsWith(base + '/') ||
              await realpath(skillsDir) !== skillsDir) throw skillNotVerified();
            for (const [path, expected] of Object.entries(snapshot.files)) {
              const file = join(skillsDir, snapshot.name, path);
              if (await realpath(file).catch(() => '') !== file ||
                  await readFile(file, 'utf8').catch(() => undefined) !== expected) throw skillNotVerified();
            }
          } else if (skillsDir !== undefined) throw new Error('Unexpected Harbor skills directory');
          result = await execute(args, cwd, stdin, active, skillsDir);
          stdout = result.text;
          if (Buffer.byteLength(JSON.stringify(stdout)) > 512 * 1024) throw new Error('Device answer too large');
        } else throw new Error('Unexpected device operation');
        socket.write(JSON.stringify({ return_code: 0, stdout }) + '\n');
      }
      signal.throwIfAborted();
      if (!await exited || !result) throw new Error('Incomplete device Trial');
      const source = join(root, 'source');
      const answer = await readFile(join(source, 'artifacts/tmp/answer.txt'));
      const receipt = JSON.parse(await readFile(join(source, 'result.json'), 'utf8'));
      if (answer.toString('utf8') !== result.text || !receipt.id || receipt.exception_info || receipt.verifier_result) {
        throw new Error('Invalid device Trial receipt');
      }
      signal.throwIfAborted();
      const manifest = JSON.parse(await readFile(join(source, 'artifacts/manifest.json'), 'utf8'));
      const answerSha256 = createHash('sha256').update(answer).digest('hex');
      // Local paths and environment settings are not portable grading inputs.
      receipt.config.trials_dir = '.';
      receipt.config.task.path = 'task';
      receipt.task_id = { path: 'task' };
      const sourceTrial = { result: receipt, manifest, answerSha256 };
      if (Buffer.byteLength(JSON.stringify(sourceTrial)) > 64 * 1024) throw new Error('Oversized Trial receipt');
      await writeFile(join(root, 'complete.json'), JSON.stringify({
        runId: input.runId, caseId: input.caseId, traceId: input.traceId, spanId: input.spanId,
        trialId: receipt.id, answerSha256,
      }), { flag: 'wx', mode: 0o600 });
      signal.throwIfAborted();
      completed = true;
      return { ...result, sourceTrial };
    } finally {
      signal.removeEventListener('abort', stop);
      stop();
      await exited;
    }
  } finally {
    if (!completed) await rm(root, { recursive: true, force: true });
    else if (input.skillExecution?.skill) await rm(join(root, 'skills'), { recursive: true, force: true });
  }
}
