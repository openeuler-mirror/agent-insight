import { deploymentProjectId } from '../../../packages/core/foundation/common/context/deployment-project';
import { createHash } from 'node:crypto';
import { readFile, stat } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { createNativeOpenCodeEvaluationRuntime } from '../src/capabilities/native-opencode-evaluation';
import { ApplicationError } from '../../../packages/core/foundation/common/errors/runtime';
import type { DevicePlatformReport } from '../../../packages/core/foundation/device-management/device-lifecycle-service';
import { benchmarkExecutionCapability, benchmarkSpoolScope, createBenchmarkCommandHandler, openBenchmarkSpool } from '../src/bootstrap/benchmark-worker';
import { startDeviceControl } from '../src/bootstrap/device-control';
import { createDeviceCommandWorker, openDeviceCommandSpool } from '../src/bootstrap/device-command-worker';
import { createEvaluationWorker } from '../src/bootstrap/evaluation-worker';
import { createEvaluationChannel, DeviceRequestError } from '../src/communication/evaluation-channel';
import { openEvaluationSpool } from '../src/communication/evaluation-spool';
import { createDeviceCommandWebSocket, deviceCommandSocketUrl } from '../src/communication/evaluation-websocket';
import { createBenchmarkRunner } from '../src/handlers/benchmark-execution';
import { createEvaluationCommandHandler, createEvaluationHandler } from '../src/handlers/evaluation-execution';
import { createFaultExecutionHandler } from '../src/handlers/fault-execution';

function required(name: string) {
  const value = process.env[name];
  if (!value) throw new Error('DEVICE_CLIENT_CONFIGURATION_MISSING_' + name);
  return value;
}

function errorCode(error: unknown) {
  if (error instanceof ApplicationError) return error.definition.code;
  if (error instanceof DeviceRequestError) return error.code;
  if (error instanceof Error && /^(DEVICE_|FAULT_WORKER_)[A-Z0-9_]+$/.test(error.message)) return error.message;
  return 'DEVICE_CLIENT_REQUEST_FAILED';
}

async function readPlatformInventory(path: string): Promise<DevicePlatformReport> {
  const maximumBytes = 128 * 1024;
  const invalid = () => new Error('DEVICE_CLIENT_PLATFORM_INVENTORY_INVALID');
  const text = (value: unknown): value is string => typeof value === 'string' && !!value.trim() &&
    value.length <= 256 && !/[\x00-\x1f\x7f]/.test(value);
  try {
    const metadata = await stat(path);
    if (!metadata.isFile() || metadata.size > maximumBytes) throw invalid();
    const bytes = await readFile(path);
    if (bytes.length > maximumBytes) throw invalid();
    const input: unknown = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
    if (!Array.isArray(input) || input.length < 1 || input.length > 3) throw invalid();
    const platforms: DevicePlatformReport = input.map(item => {
      const { id, version, models } = item as Partial<DevicePlatformReport[number]>;
      if ((id !== 'opencode' && id !== 'openjiuwen' && id !== 'xiaoo') ||
          (version !== undefined && !text(version)) ||
          (models !== undefined && (!Array.isArray(models) || !models.every(text)))) throw invalid();
      return { id, version: version?.trim(), models: models?.map(model => model.trim()) };
    });
    if (new Set(platforms.map(platform => platform.id)).size !== platforms.length) throw invalid();
    return platforms;
  } catch {
    throw invalid();
  }
}

async function openWorker(config: { url: string; token: string; projectId: string; clientId: string }, scope: string, once: boolean) {
  const directory = required('DEVICE_CLIENT_STATE_DIRECTORY');
  const binary = process.env.DEVICE_OPENCODE_BINARY;
  const model = process.env.DEVICE_OPENCODE_MODEL;
  const runtime = binary && createNativeOpenCodeEvaluationRuntime({
    binary, cwd: process.env.DEVICE_OPENCODE_WORKING_DIRECTORY || process.cwd(),
    configPath: process.env.DEVICE_OPENCODE_CONFIG, model, agent: process.env.DEVICE_OPENCODE_AGENT,
  });
  if (once) {
    if (!runtime) throw new Error('DEVICE_CLIENT_CONFIGURATION_MISSING_DEVICE_OPENCODE_BINARY');
    const spool = await openEvaluationSpool(directory, scope);
    const channel = createEvaluationChannel(config, { transport: 'rest' });
    return { spool, channel, worker: createEvaluationWorker(spool, channel, createEvaluationHandler(runtime, config)),
      benchmarkSpool: undefined, startControl: undefined };
  }
  let control: Awaited<ReturnType<typeof startDeviceControl>> | undefined;
  const fault = await createFaultExecutionHandler(process.env, process.env.OPEN_CODE_FAULT_BINARY ? async signal => {
    if (!control) throw new Error('DEVICE_CONFIGURATION_CONTROL_UNAVAILABLE');
    return control.pinOpenCodeConfig(signal);
  } : undefined);
  const handlers = [runtime ? createEvaluationCommandHandler(runtime, config) : undefined, fault]
    .filter(handler => handler !== undefined);
  const benchmarkBinary = process.env.DEVICE_BENCHMARK_RUNNER;
  const benchmark = benchmarkBinary ? await createBenchmarkRunner(benchmarkBinary, process.env.DEVICE_BENCHMARK_RUNNER_CONFIG) : undefined;
  const benchmarkSpool = benchmark ? await openBenchmarkSpool(directory, benchmarkSpoolScope(config)) : undefined;
  const capabilities = handlers.map(handler => handler.capability);
  if (benchmark) capabilities.push(benchmarkExecutionCapability);
  const readyPath = process.env.DEVICE_CLIENT_READY_FILE;
  const startId = process.env.DEVICE_CLIENT_START_ID;
  if (!!readyPath !== !!startId) throw new Error('DEVICE_CLIENT_READINESS_CONFIGURATION_INVALID');
  const inventory = process.env.DEVICE_CLIENT_PLATFORM_INVENTORY;
  const platforms: DevicePlatformReport | undefined = inventory ? await readPlatformInventory(inventory)
    : runtime ? [{ id: 'opencode', ...(model && { models: [model] }) }] : undefined;
  if (!capabilities.length && !process.env.DEVICE_RAS_CONFIG_DIRECTORY && !platforms) throw new Error('DEVICE_CLIENT_CAPABILITY_REQUIRED');
  const spool = await openDeviceCommandSpool(directory, scope);
  const channel = createDeviceCommandWebSocket(deviceCommandSocketUrl(config), config.token, config.projectId, capabilities);
  if (benchmark && benchmarkSpool) handlers.push(createBenchmarkCommandHandler(benchmarkSpool, channel, config, benchmark));
  const worker = handlers.length ? createDeviceCommandWorker(spool, channel, handlers) : { work: channel.waitForDisconnect };
  const startControl = async (signal: AbortSignal) => {
    control = await startDeviceControl({ channel, clientId: config.clientId, stateDirectory: directory,
      configDirectory: process.env.DEVICE_RAS_CONFIG_DIRECTORY, platforms, signal,
      agentVersion: process.env.DEVICE_CLIENT_AGENT_VERSION,
      readiness: readyPath && startId ? { path: readyPath, startId } : undefined,
      onError: error => process.stderr.write(errorCode(error) + '\n') });
    return control;
  };
  return { spool, channel, worker, benchmarkSpool, startControl };
}

async function main() {
  const args = process.argv.slice(2);
  if (args.length > 1 || (args.length === 1 && args[0] !== '--once')) throw new Error('DEVICE_CLIENT_INVALID_ARGUMENTS');
  const url = required('DEVICE_CLIENT_URL');
  const token = required('DEVICE_CLIENT_TOKEN');
  const identity = { projectId: deploymentProjectId(process.env.DEVICE_CLIENT_PROJECT_ID), clientId: required('DEVICE_CLIENT_ID') };
  const once = args[0] === '--once';
  const scope = createHash('sha256').update(JSON.stringify([new URL(url).href.replace(/\/$/, ''), identity])).digest('hex');
  const { spool, channel, worker, benchmarkSpool, startControl } = await openWorker({ url, token, ...identity }, scope, once);
  const lock = await spool.lock();
  let benchmarkLock: Awaited<ReturnType<typeof spool.lock>> | undefined;
  let control: Awaited<ReturnType<typeof startDeviceControl>> | undefined;
  const stop = new AbortController();
  const interrupt = () => stop.abort();
  process.once('SIGINT', interrupt);
  process.once('SIGTERM', interrupt);
  const lockLost = () => lock.signal.aborted || benchmarkLock?.signal.aborted;
  let retryDelay = 1000;
  try {
    benchmarkLock = await benchmarkSpool?.lock();
    const signal = AbortSignal.any([stop.signal, lock.signal, ...(benchmarkLock ? [benchmarkLock.signal] : [])]);
    control = await startControl?.(signal);
    while (!signal.aborted) {
      try {
        const worked = await worker.work(signal);
        if (once) return;
        if (worked) retryDelay = 1000;
      } catch (error) {
        if (stop.signal.aborted) return;
        if (lockLost()) throw new Error('DEVICE_CLIENT_SPOOL_LOCK_LOST');
        if (once || error instanceof DeviceRequestError && (error.status === 401 || error.status === 403)) throw error;
        process.stderr.write(errorCode(error) + '\n');
        await delay(retryDelay + Math.floor(Math.random() * 500), undefined, { signal }).catch(() => undefined);
        retryDelay = Math.min(retryDelay * 2, 30_000);
      }
    }
    if (lockLost()) throw new Error('DEVICE_CLIENT_SPOOL_LOCK_LOST');
  } finally {
    process.off('SIGINT', interrupt);
    process.off('SIGTERM', interrupt);
    control?.close();
    channel.close?.();
    await Promise.all([lock.release(), benchmarkLock?.release()]);
  }
}

void main().catch(error => {
  process.stderr.write(errorCode(error) + '\n');
  process.exitCode = 1;
});
