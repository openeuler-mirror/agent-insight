import { deploymentProjectId } from '../../../packages/core/foundation/common/context/deployment-project';
import { spawn } from 'node:child_process';
import { hostname } from 'node:os';
import { setTimeout as delay } from 'node:timers/promises';
import type { WorkClaim, WorkerStop } from '../../../packages/core/foundation/fault-injection/fault-injection-service';
import { createDeviceRequest, DeviceRequestError } from '../src/communication/device-request';

import {
  faultRunnerArgs, readFaultRunnerReport, readFaultRunnerSettings, resolveFaultWorkspace, terminateFaultRunner,
} from '../src/handlers/fault-execution';

const uuid = /^[0-9a-f-]{36}$/;

function required(name: string) {
  const value = process.env[name];
  if (!value) throw new Error('FAULT_WORKER_CONFIGURATION_MISSING');
  return value;
}

async function runWorker() {
  if (process.argv.length !== 3 || process.argv[2] !== '--once') throw new Error('FAULT_WORKER_ONCE_REQUIRED');
  const workerId = required('FAULT_WORKER_ID');
  const request = createDeviceRequest({
    url: required('FAULT_WORKER_PLATFORM_URL'), projectId: deploymentProjectId(process.env.FAULT_WORKER_PROJECT_ID), token: required('FAULT_WORKER_TOKEN'),
  }, '/fault-injection', 'platform');
  const { workspaceRoot, output, binary, platforms, runnerEnv } = await readFaultRunnerSettings(process.env);
  const stopped = new AbortController();
  for (const event of ['SIGTERM', 'SIGINT'] as const) process.once(event, () => stopped.abort());
  const send = (path: string, method: string, body?: Record<string, unknown>, signal: AbortSignal = stopped.signal) => request(path, method,
    body === undefined ? undefined : { workerId, ...body }, signal);
  const heartbeat = (active: readonly { runId: string; leaseToken: string }[] = [], signal?: AbortSignal) => send('/worker/heartbeat', 'POST', {
    inventory: { platforms }, active, hostname: hostname(), version: '1',
  }, signal);

  async function execute(job: WorkClaim, requestStarted: number) {
    const { runId, leaseToken, leaseMs, workspaceLogical, platform } = job;
    if (!uuid.test(runId) || !leaseToken || !uuid.test(leaseToken) ||
      !Object.hasOwn(platforms, platform) || !platforms[platform].ready || typeof leaseMs !== 'number' ||
      !Number.isSafeInteger(leaseMs) || leaseMs < 1000 || leaseMs > 300000) throw new Error('FAULT_WORKER_JOB_INVALID');
    const leaseBudget = leaseMs * 0.9;
    const workspace = await resolveFaultWorkspace(workspaceRoot, workspaceLogical);
    if (performance.now() >= requestStarted + leaseBudget) return;
    const runNamespace = runId + '-' + leaseToken.slice(0, 8);
    const seconds = Math.max(1, Math.min(300, job.timeoutSeconds ?? 120));
    const args = faultRunnerArgs(job, workspace, output, runNamespace, seconds);
    const separateGroup = process.platform !== 'win32';
    const child = spawn(binary, args, { cwd: workspace, env: runnerEnv, stdio: 'ignore', detached: separateGroup });
    const lifetime = new AbortController();
    const jobSignal = AbortSignal.any([stopped.signal, lifetime.signal]);
    let stopRequested = false;
    let leaseLost = false;
    let running = true;
    const terminate = (signal: NodeJS.Signals) => { if (running) terminateFaultRunner(child, signal); };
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
      payload = await readFaultRunnerReport(output, runNamespace);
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

  try {
    await heartbeat();
    const started = performance.now();
    const { runs } = await send('/worker/claim', 'POST', { limit: 1 }) as { runs: WorkClaim[] };
    if (runs.length) await execute(runs[0], started);
  } catch (error) {
    if (!stopped.signal.aborted) throw error;
  }
}

void runWorker().catch(error => {
  process.stderr.write((error instanceof DeviceRequestError ? error.code :
    error instanceof Error && /^FAULT_WORKER_[A-Z0-9_]+$/.test(error.message) ? error.message : 'FAULT_WORKER_FAILED') + '\n');
  process.exitCode = 1;
});
