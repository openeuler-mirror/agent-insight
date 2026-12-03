import { deploymentProjectId } from '../../../packages/core/foundation/common/context/deployment-project';
import { spawn } from 'node:child_process';
import { constants } from 'node:fs';
import { open, readFile, realpath, stat } from 'node:fs/promises';
import { hostname } from 'node:os';
import { isAbsolute, join, sep } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import type { WorkClaim, WorkerPlatform, WorkerStop } from '../../../packages/core/foundation/fault-injection/fault-injection-service';
import { createDeviceRequest, DeviceRequestError } from '../src/communication/device-request';

const uuid = /^[0-9a-f-]{36}$/;
const logical = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;
const maximumReportBytes = 112 * 1024;

async function readReport(output: string, namespace: string): Promise<Record<string, unknown>> {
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

function required(name: string) {
  const value = process.env[name];
  if (!value) throw new Error('FAULT_WORKER_CONFIGURATION_MISSING');
  return value;
}

async function absoluteDirectory(name: string) {
  const value = required(name);
  if (!isAbsolute(value)) throw new Error('FAULT_WORKER_CONFIGURATION_INVALID');
  const path = await realpath(value);
  if (!(await stat(path)).isDirectory()) throw new Error('FAULT_WORKER_CONFIGURATION_INVALID');
  return path;
}

async function runWorker() {
  const once = process.argv.length === 3 && process.argv[2] === '--once';
  if (!once && process.argv.length !== 2) throw new Error('FAULT_WORKER_CONFIGURATION_INVALID');
  const workerId = required('FAULT_WORKER_ID');
  const request = createDeviceRequest({
    url: required('FAULT_WORKER_PLATFORM_URL'), projectId: deploymentProjectId(process.env.FAULT_WORKER_PROJECT_ID), token: required('FAULT_WORKER_TOKEN'),
  }, '/fault-injection', 'platform');
  const workspaceRoot = await absoluteDirectory('FAULT_WORKER_WORKSPACE_ROOT');
  const output = await absoluteDirectory('FAULT_WORKER_OUTPUT_DIRECTORY');
  if (workspaceRoot === output || output.startsWith(workspaceRoot + sep) || workspaceRoot.startsWith(output + sep)) {
    throw new Error('FAULT_WORKER_CONFIGURATION_INVALID');
  }
  const binary = required('FAULT_WORKER_RUNNER');
  if (!isAbsolute(binary) || !(await stat(binary)).isFile()) throw new Error('FAULT_WORKER_CONFIGURATION_INVALID');
  const platforms = JSON.parse(await readFile(required('FAULT_WORKER_INVENTORY'), 'utf8')) as Record<string, WorkerPlatform>;
  const forwarded = new Set(['PATH', 'HOME', 'LANG', 'LC_ALL', 'TMPDIR', 'SYSTEMROOT',
    ...(process.env.FAULT_WORKER_FORWARD_ENV ?? '').split(',').map(key => key.trim()).filter(key => /^[A-Za-z_][A-Za-z0-9_]*$/.test(key))]);
  const runnerEnv = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
    forwarded.has(key) && !/^(?:FAULT_WORKER_|OBS_TOKEN$|EVALUATION_DEVICE_TOKEN$|NODE_OPTIONS$|LD_PRELOAD$|DYLD_)/.test(key)));
  const stopped = new AbortController();
  for (const event of ['SIGTERM', 'SIGINT'] as const) process.once(event, () => stopped.abort());
  const send = (path: string, method: string, body?: Record<string, unknown>, signal: AbortSignal = stopped.signal) => request(path, method,
    body === undefined ? undefined : { workerId, ...body }, signal);
  const heartbeat = (active: readonly { runId: string; leaseToken: string }[] = [], signal?: AbortSignal) => send('/worker/heartbeat', 'POST', {
    inventory: { platforms }, active, hostname: hostname(), version: '1',
  }, signal);

  async function execute(job: WorkClaim, requestStarted: number) {
    const { runId, leaseToken, leaseMs, workspaceLogical, platform } = job;
    if (!uuid.test(runId) || !leaseToken || !uuid.test(leaseToken) || !logical.test(workspaceLogical) ||
      !Object.hasOwn(platforms, platform) || !platforms[platform].ready || typeof leaseMs !== 'number' ||
      !Number.isSafeInteger(leaseMs) || leaseMs < 1000 || leaseMs > 300000) throw new Error('FAULT_WORKER_JOB_INVALID');
    const leaseBudget = leaseMs * 0.9;
    const workspace = await realpath(join(workspaceRoot, workspaceLogical));
    if (!workspace.startsWith(workspaceRoot + sep) || !(await stat(workspace)).isDirectory()) {
      throw new Error('FAULT_WORKER_WORKSPACE_INVALID');
    }
    if (performance.now() >= requestStarted + leaseBudget) return;
    const runNamespace = runId + '-' + leaseToken.slice(0, 8);
    const seconds = Math.max(1, Math.min(300, job.timeoutSeconds ?? 120));
    const args = ['run', '--platform=' + job.platform, '--agent=' + job.agent, '--fault=' + job.fault,
      '--prompt=' + job.prompt, '--workspace=' + workspace, '--output-dir=' + output, '--run-id=' + runNamespace,
      '--timeout-seconds=' + seconds, '--no-auto',
      ...(job.model ? ['--model=' + job.model] : []), ...(job.submode ? ['--submode=' + job.submode] : [])];
    const separateGroup = process.platform !== 'win32';
    const child = spawn(binary, args, { cwd: workspace, env: runnerEnv, stdio: 'ignore', detached: separateGroup });
    const lifetime = new AbortController();
    const jobSignal = AbortSignal.any([stopped.signal, lifetime.signal]);
    let stopRequested = false;
    let leaseLost = false;
    let running = true;
    const terminate = (signal: NodeJS.Signals) => {
      if (!running || !child.pid) return;
      try {
        if (separateGroup) process.kill(-child.pid, signal);
        else child.kill(signal);
      } catch (error) {
        if ((error as { code?: string }).code !== 'ESRCH') throw error;
      }
    };
    const loseLease = () => {
      if (!running) return;
      leaseLost = true;
      terminate('SIGKILL');
    };
    const abort = () => terminate('SIGKILL');
    stopped.signal.addEventListener('abort', abort, { once: true });
    const ended = new Promise<number | null>(resolve => {
      child.once('error', () => resolve(1));
      child.once('close', code => resolve(code));
    });
    const deadline = setTimeout(() => terminate('SIGKILL'), (seconds + 15) * 1000);
    let expiry = setTimeout(loseLease, Math.max(0, requestStarted + leaseBudget - performance.now()));
    let stopDeadline: ReturnType<typeof setTimeout> | undefined;
    let pulse: ReturnType<typeof setTimeout> | undefined;
    const maintainLease = async () => {
      try {
        const started = performance.now();
        const renewed = await heartbeat([{ runId, leaseToken }], jobSignal) as { renewed?: string[] };
        if (!running || leaseLost) return;
        if (!renewed.renewed?.includes(runId)) {
          loseLease();
          return;
        }
        clearTimeout(expiry);
        expiry = setTimeout(loseLease, Math.max(0, started + leaseBudget - performance.now()));
        const { commands } = await send('/worker/commands?workerId=' + encodeURIComponent(workerId), 'GET', undefined, jobSignal) as { commands: WorkerStop[] };
        if (running && !stopRequested && commands.some(command => command.type === 'stop' && command.runId === runId)) {
          stopRequested = true;
          terminate('SIGTERM');
          stopDeadline = setTimeout(() => terminate('SIGKILL'), 2000);
        }
      } catch (error) {
        if (error instanceof DeviceRequestError && [401, 403].includes(error.status)) loseLease();
      }
      if (running && !leaseLost && !stopped.signal.aborted) pulse = setTimeout(() => void maintainLease(), Math.min(2000, leaseBudget / 3));
    };
    void maintainLease();
    let status: number | null;
    try { status = await ended; } finally {
      if (separateGroup) terminate('SIGKILL');
      running = false;
      lifetime.abort();
      clearTimeout(deadline);
      clearTimeout(expiry);
      clearTimeout(pulse);
      clearTimeout(stopDeadline);
      stopped.signal.removeEventListener('abort', abort);
    }
    if (leaseLost || stopped.signal.aborted) return;
    let payload: Record<string, unknown> = {};
    try {
      payload = await readReport(output, runNamespace);
    } catch {
      payload = { error: 'FAULT_WORKER_REPORT_MISSING' };
    }
    const result = { ...payload, leaseToken, framework: platform, fault: job.fault,
      stopped: stopRequested, allowPartial: false, ...(status !== 0 && !stopRequested && { error: 'FAULT_WORKER_RUN_FAILED' }) };
    for (let attempt = 0; attempt < 4; attempt++) {
      try {
        await send('/runs/' + runId + '/collect-result', 'POST', result);
        return;
      } catch (error) {
        if (error instanceof DeviceRequestError && error.status === 409) return;
        if (attempt === 3 || error instanceof DeviceRequestError && error.status >= 400 && error.status < 500) throw error;
        await delay(1000, undefined, { signal: stopped.signal });
      }
    }
  }

  while (!stopped.signal.aborted) {
    try {
      await heartbeat();
      const started = performance.now();
      const { runs } = await send('/worker/claim', 'POST', { limit: 1 }) as { runs: WorkClaim[] };
      if (runs.length) await execute(runs[0], started);
      if (once) return;
      if (!runs.length) await delay(2000, undefined, { signal: stopped.signal });
    } catch (error) {
      if (stopped.signal.aborted) return;
      if (once || error instanceof DeviceRequestError && [401, 403].includes(error.status)) throw error;
      process.stderr.write('FAULT_WORKER_RETRY\n');
      await delay(2000, undefined, { signal: stopped.signal }).catch(() => undefined);
    }
  }
}

void runWorker().catch(error => {
  process.stderr.write((error instanceof DeviceRequestError ? error.code : 'FAULT_WORKER_FAILED') + '\n');
  process.exitCode = 1;
});
