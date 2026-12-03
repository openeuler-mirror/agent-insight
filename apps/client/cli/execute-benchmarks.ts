import { deploymentProjectId } from '../../../packages/core/foundation/common/context/deployment-project';
import { createHash } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { createBenchmarkWorker, openBenchmarkSpool } from '../src/bootstrap/benchmark-worker';
import { createBenchmarkChannel } from '../src/communication/benchmark-channel';
import { DeviceRequestError } from '../src/communication/device-request';
import { createBenchmarkRunner } from '../src/handlers/benchmark-execution';

function required(name: string) {
  const value = process.env[name];
  if (!value) throw new Error('DEVICE_CLIENT_CONFIGURATION_MISSING_' + name);
  return value;
}

function code(error: unknown) {
  if (error instanceof DeviceRequestError) return error.code;
  if (error instanceof Error && /^DEVICE_[A-Z0-9_]+$/.test(error.message)) return error.message;
  return 'DEVICE_BENCHMARK_REQUEST_FAILED';
}

async function main() {
  const args = process.argv.slice(2);
  if (args.length > 1 || (args.length === 1 && args[0] !== '--once')) throw new Error('DEVICE_CLIENT_INVALID_ARGUMENTS');
  const url = required('DEVICE_CLIENT_URL');
  const projectId = deploymentProjectId(process.env.DEVICE_CLIENT_PROJECT_ID);
  const clientId = required('DEVICE_CLIENT_ID');
  const channel = createBenchmarkChannel({ url, projectId, clientId, token: required('DEVICE_CLIENT_TOKEN') });
  const scope = createHash('sha256').update(JSON.stringify(['benchmark', new URL(url).href.replace(/\/$/, ''), projectId, clientId])).digest('hex');
  const spool = await openBenchmarkSpool(required('DEVICE_CLIENT_STATE_DIRECTORY'), scope);
  const run = await createBenchmarkRunner(required('DEVICE_BENCHMARK_RUNNER'), process.env.DEVICE_BENCHMARK_RUNNER_CONFIG);
  const worker = createBenchmarkWorker(spool, channel, run, rejected => process.stderr.write(rejected + '\n'));
  const lock = await spool.lock();
  const stop = new AbortController();
  const interrupt = () => stop.abort();
  process.once('SIGINT', interrupt);
  process.once('SIGTERM', interrupt);
  const signal = AbortSignal.any([stop.signal, lock.signal]);
  const once = args[0] === '--once';
  let nextHeartbeat = 0;
  let heartbeat: ReturnType<typeof setTimeout> | undefined;
  async function pulse(initial: boolean) {
    try {
      nextHeartbeat = await channel.heartbeat(signal);
    } catch (error) {
      if (initial) throw error;
      nextHeartbeat = 5000;
      if (!signal.aborted) process.stderr.write(code(error) + '\n');
    }
    if (!once && !signal.aborted) heartbeat = setTimeout(() => void pulse(false), nextHeartbeat);
  }
  try {
    await pulse(true);
    while (!signal.aborted) {
      try {
        const worked = await worker.work(signal);
        if (once) return;
        if (!worked) await delay(1000, undefined, { signal });
      } catch (error) {
        if (stop.signal.aborted) return;
        if (lock.signal.aborted) throw new Error('DEVICE_CLIENT_SPOOL_LOCK_LOST');
        if (once || error instanceof DeviceRequestError && (error.status === 401 || error.status === 403)) throw error;
        process.stderr.write(code(error) + '\n');
        await delay(2000, undefined, { signal }).catch(() => undefined);
      }
    }
    if (lock.signal.aborted) throw new Error('DEVICE_CLIENT_SPOOL_LOCK_LOST');
  } finally {
    clearTimeout(heartbeat);
    stop.abort();
    process.off('SIGINT', interrupt);
    process.off('SIGTERM', interrupt);
    await lock.release();
  }
}

void main().catch(error => {
  process.stderr.write(code(error) + '\n');
  process.exitCode = 1;
});
