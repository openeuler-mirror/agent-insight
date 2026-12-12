import { spawn, type ChildProcess } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { constants } from 'node:fs';
import { access, open, readFile, realpath, stat } from 'node:fs/promises';
import { isAbsolute, join, sep } from 'node:path';
import type { WorkClaim, WorkerPlatform } from '../../../../packages/core/foundation/fault-injection/fault-injection-service';
import type { DeviceSocketCommand } from '../../../../packages/core/foundation/device-protocol/schemas/socket';
import type { DeviceCommandHandler } from '../bootstrap/device-command-worker';

const kind = 'fault.execute';
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const logical = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;
const maximumReportBytes = 112 * 1024;
const invalidSettings = () => new Error('FAULT_WORKER_CONFIGURATION_INVALID');
type FaultInput = Pick<WorkClaim, 'runId' | 'taskKey' | 'platform' | 'agent' | 'fault' | 'submode' | 'model' | 'prompt' | 'workspaceLogical' | 'timeoutSeconds'>;

export async function readFaultRunnerReport(output: string, namespace: string): Promise<Record<string, unknown>> {
  const directory = join(output, namespace);
  const report = join(directory, 'collect-result.json');
  if (await realpath(directory) !== directory || await realpath(report) !== report) throw new Error('FAULT_WORKER_REPORT_INVALID');
  const flags = constants.O_RDONLY | (process.platform === 'win32' ? 0 : constants.O_NOFOLLOW | constants.O_NONBLOCK);
  const handle = await open(report, flags);
  try {
    const metadata = await handle.stat();
    if (!metadata.isFile() || metadata.nlink !== 1 || metadata.size > maximumReportBytes) throw new Error('FAULT_WORKER_REPORT_INVALID');
    const buffer = Buffer.alloc(maximumReportBytes + 1);
    let total = 0;
    while (total < buffer.length) {
      const { bytesRead } = await handle.read(buffer, total, buffer.length - total, total);
      if (!bytesRead) break;
      total += bytesRead;
    }
    if (total > maximumReportBytes) throw new Error('FAULT_WORKER_REPORT_TOO_LARGE');
    const payload: unknown = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(buffer.subarray(0, total)));
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) throw new Error('FAULT_WORKER_REPORT_INVALID');
    return payload as Record<string, unknown>;
  } finally {
    await handle.close();
  }
}

export async function readFaultRunnerSettings(env: NodeJS.ProcessEnv) {
  const { FAULT_WORKER_RUNNER: binary, FAULT_WORKER_WORKSPACE_ROOT: workspace, FAULT_WORKER_OUTPUT_DIRECTORY: reports,
    FAULT_WORKER_INVENTORY: inventory } = env;
  if (!binary || !workspace || !reports || !inventory) throw invalidSettings();
  if (!isAbsolute(binary) || !isAbsolute(workspace) || !isAbsolute(reports)) throw invalidSettings();
  const [workspaceRoot, output] = await Promise.all([realpath(workspace), realpath(reports)]);
  if (!(await stat(workspaceRoot)).isDirectory() || !(await stat(output)).isDirectory() || workspaceRoot === output ||
      output.startsWith(workspaceRoot + sep) || workspaceRoot.startsWith(output + sep) || !(await stat(binary)).isFile()) throw invalidSettings();
  await access(binary, constants.X_OK);
  if ((await stat(inventory)).size > 128 * 1024) throw invalidSettings();
  const configured = JSON.parse(await readFile(inventory, 'utf8')) as Record<string, Partial<WorkerPlatform>> | null;
  if (!configured || typeof configured !== 'object' || Array.isArray(configured) || Object.keys(configured).length > 32) throw invalidSettings();
  const entries = (value: unknown) => {
    if (value === undefined) return [];
    if (!Array.isArray(value) || value.length > 128) throw invalidSettings();
    const rows = value.map(item => {
      if (!item || !validText(item.id, 128) || !item.id.trim() ||
          (item.label != null && (!validText(item.label, 128) || !item.label.trim()))) throw invalidSettings();
      return { id: item.id.trim(), label: item.label?.trim() ?? item.id.trim() };
    });
    if (new Set(rows.map(item => item.id)).size !== rows.length) throw invalidSettings();
    return rows;
  };
  const platforms = Object.fromEntries(Object.entries(configured).map(([platform, value]) => {
    if (!/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/.test(platform) || !value || typeof value !== 'object' || Array.isArray(value) ||
        (value.ready !== undefined && typeof value.ready !== 'boolean')) throw invalidSettings();
    return [platform, { ready: value.ready ?? false, agents: entries(value.agents), models: entries(value.models) }];
  }));
  const forwarded = new Set(['PATH', 'HOME', 'LANG', 'LC_ALL', 'TMPDIR', 'SYSTEMROOT',
    ...(env.FAULT_WORKER_FORWARD_ENV ?? '').split(',').map(key => key.trim()).filter(key => /^[A-Za-z_][A-Za-z0-9_]*$/.test(key))]);
  const runnerEnv = Object.fromEntries(Object.entries(env).filter(([key]) =>
    forwarded.has(key) && !/^(?:FAULT_WORKER_|PLATFORM_BOOTSTRAP_TOKEN$|EVALUATION_DEVICE_TOKEN$|NODE_OPTIONS$|LD_PRELOAD$|DYLD_)/.test(key)));
  return { binary, workspaceRoot, output, platforms, runnerEnv };
}

function validText(value: unknown, max: number): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= max && !value.includes('\0');
}

function validateFaultCommand(command: DeviceSocketCommand, platforms: Record<string, WorkerPlatform>): FaultInput {
  const input = command.input as FaultInput | undefined;
  if (command.type !== kind || command.version !== '1' || !input ||
      typeof input.runId !== 'string' || !uuid.test(input.runId) || typeof input.taskKey !== 'string' || !uuid.test(input.taskKey) ||
      command.messageId !== input.runId || command.correlationId !== input.taskKey ||
      !validText(input.platform, 64) || !logical.test(input.platform) || !validText(input.agent, 256) ||
      !validText(input.fault, 64) || !logical.test(input.fault) ||
      (input.submode !== null && !validText(input.submode, 64)) ||
      (input.model !== null && !validText(input.model, 256)) ||
      typeof input.prompt !== 'string' || input.prompt.includes('\0') || Buffer.byteLength(input.prompt) > 24 * 1024 ||
      !validText(input.workspaceLogical, 64) || !logical.test(input.workspaceLogical) ||
      (input.timeoutSeconds !== null && (!Number.isSafeInteger(input.timeoutSeconds) || input.timeoutSeconds < 1 || input.timeoutSeconds > 300))) {
    throw new Error('FAULT_WORKER_JOB_INVALID');
  }
  const target = Object.hasOwn(platforms, input.platform) && platforms[input.platform];
  if (!target || !target.ready || !target.agents.some(agent => agent.id === input.agent) ||
      input.model && !target.models.some(model => model.id === input.model)) throw new Error('FAULT_WORKER_JOB_INVALID');
  return input;
}

export async function resolveFaultWorkspace(root: string, name: string) {
  if (!logical.test(name)) throw new Error('FAULT_WORKER_WORKSPACE_INVALID');
  const workspace = await realpath(join(root, name));
  if (!workspace.startsWith(root + sep) || !(await stat(workspace)).isDirectory()) throw new Error('FAULT_WORKER_WORKSPACE_INVALID');
  return workspace;
}

export function faultRunnerArgs(job: FaultInput, workspace: string, output: string, namespace: string, seconds: number) {
  return ['run', '--platform=' + job.platform, '--agent=' + job.agent, '--fault=' + job.fault,
    '--prompt=' + job.prompt, '--workspace=' + workspace, '--output-dir=' + output, '--run-id=' + namespace,
    '--timeout-seconds=' + seconds, '--no-auto',
    ...(job.model ? ['--model=' + job.model] : []), ...(job.submode ? ['--submode=' + job.submode] : [])];
}

const separateGroup = process.platform !== 'win32';
export function terminateFaultRunner(child: ChildProcess, signal: NodeJS.Signals) {
  if (!child.pid) return;
  try {
    if (separateGroup) process.kill(-child.pid, signal);
    else child.kill(signal);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ESRCH') throw error;
  }
}

const reportFields = ['sessionTaskId', 'taskId', 'faultActivated', 'sessionAligned', 'interactions', 'markers', 'judge', 'rasEvents'];
const failed = () => ({ error: 'FAULT_WORKER_RUN_FAILED' });

export async function createFaultExecutionHandler(
  env: NodeJS.ProcessEnv = process.env,
  pinConfig?: (signal?: AbortSignal) => Promise<{
    directory: string;
    acknowledgeLoaded(proof: unknown, signal?: AbortSignal): Promise<void>;
    release(): Promise<void>;
  }>,
): Promise<DeviceCommandHandler | undefined> {
  if (![env.FAULT_WORKER_RUNNER, env.FAULT_WORKER_WORKSPACE_ROOT, env.FAULT_WORKER_OUTPUT_DIRECTORY, env.FAULT_WORKER_INVENTORY].some(Boolean)) return;
  const { binary, workspaceRoot, output, platforms, runnerEnv } = await readFaultRunnerSettings(env);
  if (!Object.values(platforms).some(platform => platform.ready)) return;
  return {
    capability: { type: kind, version: '1', inventory: { platforms, catalogScenarios: !pinConfig } },
    interrupted: () => ({ error: 'FAULT_WORKER_INTERRUPTED' }),
    cancelled: () => ({ stopped: true }),
    rejected: (_command, result) => (result as { error?: unknown; stopped?: unknown })?.error ||
      (result as { stopped?: unknown })?.stopped ? undefined : failed(),
    async execute(command, signal) {
      signal?.throwIfAborted();
      let pinned: Awaited<ReturnType<NonNullable<typeof pinConfig>>> | undefined;
      try {
        const job = validateFaultCommand(command, platforms);
        const workspace = await resolveFaultWorkspace(workspaceRoot, job.workspaceLogical);
        const namespace = job.runId + '-' + randomBytes(4).toString('hex');
        const seconds = job.timeoutSeconds ?? 120;
        const executionEnv = { ...runnerEnv };
        if (job.platform === 'opencode' && pinConfig) {
          pinned = await pinConfig(signal);
          executionEnv.DEVICE_RAS_CONFIG_DIRECTORY = pinned.directory;
          executionEnv.DEVICE_RAS_ACK_VIA_SOCKET = '1';
          executionEnv.DEVICE_CLIENT_ID = env.DEVICE_CLIENT_ID;
          delete executionEnv.DEVICE_CLIENT_URL;
          delete executionEnv.DEVICE_CLIENT_TOKEN;
        }
        signal?.throwIfAborted();
        const child = spawn(binary, faultRunnerArgs(job, workspace, output, namespace, seconds),
          { cwd: workspace, env: executionEnv, stdio: 'ignore', detached: separateGroup, windowsHide: true });
        const ended = new Promise<number | null>(resolve => {
          child.once('error', () => resolve(1));
          child.once('close', code => resolve(code));
        });
        let forced: NodeJS.Timeout | undefined;
        const stop = () => {
          terminateFaultRunner(child, 'SIGTERM');
          forced ??= setTimeout(() => terminateFaultRunner(child, 'SIGKILL'), 2_000);
        };
        signal?.addEventListener('abort', stop, { once: true });
        if (signal?.aborted) stop();
        const timeout = setTimeout(() => terminateFaultRunner(child, 'SIGKILL'), (seconds + 15) * 1000);
        try {
          const status = await ended;
          signal?.throwIfAborted();
          if (status !== 0) return failed();
          const report = await readFaultRunnerReport(output, namespace);
          if (report.error) return failed();
          await pinned?.acknowledgeLoaded(report.configLoad, signal);
          const result = Object.fromEntries(reportFields.flatMap(key => Object.hasOwn(report, key) ? [[key, report[key]]] : []));
          return Object.keys(result).length ? result : failed();
        } finally {
          clearTimeout(timeout);
          clearTimeout(forced);
          signal?.removeEventListener('abort', stop);
          if (separateGroup) terminateFaultRunner(child, 'SIGKILL');
        }
      } catch {
        signal?.throwIfAborted();
        return failed();
      } finally {
        await pinned?.release();
      }
    },
  };
}
