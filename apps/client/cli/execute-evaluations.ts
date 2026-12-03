import { deploymentProjectId } from '../../../packages/core/foundation/common/context/deployment-project';
import { createHash } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { createNativeOpenCodeEvaluationRuntime } from '../src/capabilities/native-opencode-evaluation';
import { ApplicationError } from '../../../packages/core/foundation/common/errors/runtime';
import { createEvaluationWorker } from '../src/bootstrap/evaluation-worker';
import { createEvaluationChannel, DeviceRequestError } from '../src/communication/evaluation-channel';
import { openEvaluationSpool } from '../src/communication/evaluation-spool';
import { createEvaluationHandler } from '../src/handlers/evaluation-execution';

function required(name: string) {
  const value = process.env[name];
  if (!value) throw new Error('DEVICE_CLIENT_CONFIGURATION_MISSING_' + name);
  return value;
}

function errorCode(error: unknown) {
  if (error instanceof ApplicationError) return error.definition.code;
  if (error instanceof DeviceRequestError) return error.code;
  if (error instanceof Error && /^DEVICE_[A-Z0-9_]+$/.test(error.message)) return error.message;
  return 'DEVICE_CLIENT_REQUEST_FAILED';
}

async function main() {
  const args = process.argv.slice(2);
  if (args.length > 1 || (args.length === 1 && args[0] !== '--once')) throw new Error('DEVICE_CLIENT_INVALID_ARGUMENTS');
  const url = required('DEVICE_CLIENT_URL');
  const token = required('DEVICE_CLIENT_TOKEN');
  const identity = { projectId: deploymentProjectId(process.env.DEVICE_CLIENT_PROJECT_ID), clientId: required('DEVICE_CLIENT_ID') };
  const once = args[0] === '--once';
  const channel = createEvaluationChannel({ url, token, ...identity }, { transport: once ? 'rest' : 'websocket' });
  const scope = createHash('sha256').update(JSON.stringify([new URL(url).href.replace(/\/$/, ''), identity])).digest('hex');
  const spool = await openEvaluationSpool(required('DEVICE_CLIENT_STATE_DIRECTORY'), scope);
  const runtime = createNativeOpenCodeEvaluationRuntime({
    binary: required('DEVICE_OPENCODE_BINARY'), cwd: process.env.DEVICE_OPENCODE_WORKING_DIRECTORY || process.cwd(),
    configPath: process.env.DEVICE_OPENCODE_CONFIG, model: process.env.DEVICE_OPENCODE_MODEL, agent: process.env.DEVICE_OPENCODE_AGENT,
  });
  const worker = createEvaluationWorker(spool, channel, createEvaluationHandler(runtime, identity));
  const lock = await spool.lock();
  const stop = new AbortController();
  const interrupt = () => stop.abort();
  process.once('SIGINT', interrupt);
  process.once('SIGTERM', interrupt);
  const signal = AbortSignal.any([stop.signal, lock.signal]);
  let retryDelay = 1000;
  try {
    while (!signal.aborted) {
      try {
        const worked = await worker.work(signal);
        if (once) return;
        if (worked) retryDelay = 1000;
      } catch (error) {
        if (stop.signal.aborted) return;
        if (lock.signal.aborted) throw new Error('DEVICE_CLIENT_SPOOL_LOCK_LOST');
        if (once || error instanceof DeviceRequestError && (error.status === 401 || error.status === 403)) throw error;
        process.stderr.write(errorCode(error) + '\n');
        await delay(retryDelay + Math.floor(Math.random() * 500), undefined, { signal }).catch(() => undefined);
        retryDelay = Math.min(retryDelay * 2, 30_000);
      }
    }
    if (lock.signal.aborted) throw new Error('DEVICE_CLIENT_SPOOL_LOCK_LOST');
  } finally {
    process.off('SIGINT', interrupt);
    process.off('SIGTERM', interrupt);
    channel.close?.();
    await lock.release();
  }
}

void main().catch(error => {
  process.stderr.write(errorCode(error) + '\n');
  process.exitCode = 1;
});
