import { codingDemoSupported, createCodingDemoHandler } from '../src/handlers/coding-demo';
import { deploymentProjectId } from '../../../packages/core/foundation/common/context/deployment-project';
import { createHash } from 'node:crypto';
import { dirname, resolve } from 'node:path';
import { readFile, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { setTimeout as delay } from 'node:timers/promises';
import { createNativeOpenCodeEvaluationRuntime } from '../src/capabilities/execution/native-opencode-evaluation';
import { isEnterpriseEvaluationAgent, teamDeviceEvaluationVersion, deviceEvaluationKind, deviceExecutionFailures, harborPreparationTimeoutMs, isOpenCodeAgentId } from '../../../packages/core/foundation/device-protocol/evaluation-execution';
import { createNativeXiaoOEvaluationRuntime, xiaoOTraceExecutable } from '../src/capabilities/execution/native-xiaoo-evaluation';
import { createNativeJiuwenEvaluationRuntime } from '../src/capabilities/execution/native-jiuwen-evaluation';
import { ApplicationError } from '../../../packages/core/foundation/common/errors/runtime';
import type { DevicePlatformReport } from '../../../packages/core/foundation/device-management/device-lifecycle-service';
import { benchmarkExecutionCapability, benchmarkSpoolScope, createBenchmarkCommandHandler, openBenchmarkSpool } from '../src/bootstrap/benchmark-worker';
import { createHarborJobRunner } from '../src/capabilities/execution/harbor-job';
import { harborJobScript } from '../src/capabilities/execution/harbor-assets';
import { createHarborPreparation } from '../src/capabilities/execution/harbor-preparation';
import { detectHarborRuntime, findNativePython, type PrepareHarborRuntime } from '../src/capabilities/execution/harbor-runtime';
import { detectDevicePlatforms, resolveOpenCodeAgent } from '../src/capabilities/execution/device-platforms';
import { findExecutable, probeCommand } from '../src/capabilities/execution/environment-probe';
import { startDeviceControl } from '../src/bootstrap/device-control';
import { createDeviceCommandWorker, openDeviceCommandSpool, pollDeviceCommands } from '../src/bootstrap/device-command-worker';
import { DeviceRequestError } from '../src/communication/device-request';
import { createDeviceCommandWebSocket, deviceCommandSocketUrl } from '../src/communication/evaluation-websocket';
import { createBenchmarkRunner } from '../src/handlers/benchmark-execution';
import { createEvaluationCommandHandler } from '../src/handlers/evaluation-execution';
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

async function openWorker(config: { url: string; token: string; projectId: string; clientId: string }, scope: string) {
  const directory = required('DEVICE_CLIENT_STATE_DIRECTORY');
  const binary = process.env.DEVICE_OPENCODE_BINARY ?? await findExecutable('opencode');
  const model = process.env.DEVICE_OPENCODE_MODEL;
  const script = process.env.DEVICE_HARBOR_JOB_SCRIPT ?? await harborJobScript(directory).catch(() => undefined);
  const managedRuntime = resolve(directory, 'benchmark-runtime');
  const legacyRuntime = resolve(process.env.AGENT_INSIGHT_HOME || resolve(homedir(), '.agent-insight'), 'client', 'benchmark-runtime');
  async function nativeTrial(signal: AbortSignal) {
    const preparation = AbortSignal.any([signal, AbortSignal.timeout(harborPreparationTimeoutMs)]);
    try {
      if (!script) throw new Error('DEVICE_HARBOR_PREPARATION_UNAVAILABLE');
      const python = await findNativePython(managedRuntime, preparation, legacyRuntime);
      if (!python) throw new Error('DEVICE_HARBOR_BOOTSTRAP_UNAVAILABLE');
      return { python, script: resolve(dirname(script), 'native_trial.py'), archives: resolve(directory, 'harbor-native', scope) };
    } catch {
      signal.throwIfAborted();
      const code = !script ? 'DEVICE_HARBOR_PREPARATION_UNAVAILABLE' : 'DEVICE_HARBOR_BOOTSTRAP_UNAVAILABLE';
      throw new ApplicationError({ code, category: 'unavailable', safeMessage: deviceExecutionFailures[code], retryable: false });
    }
  }
  const runtime = binary && createNativeOpenCodeEvaluationRuntime({
    binary, cwd: process.env.DEVICE_OPENCODE_WORKING_DIRECTORY || process.cwd(),
    configPath: process.env.DEVICE_OPENCODE_CONFIG, model,
    harbor: nativeTrial,
  });
  let control: Awaited<ReturnType<typeof startDeviceControl>> | undefined;
  const fault = await createFaultExecutionHandler(process.env, process.env.OPEN_CODE_FAULT_BINARY ? async signal => {
    if (!control) throw new Error('DEVICE_CONFIGURATION_CONTROL_UNAVAILABLE');
    return control.pinOpenCodeConfig(signal);
  } : undefined);
  const handlers = [
    binary && await codingDemoSupported(directory) ? createCodingDemoHandler({ stateDirectory: directory, binary, model, configPath: process.env.DEVICE_OPENCODE_CONFIG }) : undefined,
    fault,
  ]
    .filter(handler => handler !== undefined);
  const benchmarkBinary = process.env.DEVICE_BENCHMARK_RUNNER;
  const benchmark = benchmarkBinary ? await createBenchmarkRunner(benchmarkBinary, process.env.DEVICE_BENCHMARK_RUNNER_CONFIG) : undefined;
  const inventory = process.env.DEVICE_CLIENT_PLATFORM_INVENTORY;
  const detectHarbor = () => script ? detectHarborRuntime(managedRuntime, legacyRuntime, process.env.DEVICE_HARBOR_PYTHON) : undefined;
  const detectNative = async (signal: AbortSignal) => Boolean(script && await findNativePython(managedRuntime, signal, legacyRuntime));
  const [initialRuntime, initialNative, xiaoOBinary] = await Promise.all([
    detectHarbor(), detectNative(AbortSignal.timeout(harborPreparationTimeoutMs)).catch(() => false),
    inventory ? undefined : xiaoOTraceExecutable(),
  ]);
  let harborRuntime = initialRuntime;
  const prepare: PrepareHarborRuntime = async (signal, validate) => {
    if (!harborRuntime) throw new Error('DEVICE_HARBOR_PREPARATION_UNAVAILABLE');
    return harborRuntime(signal, validate);
  };
  const xiaoO = xiaoOBinary ? createNativeXiaoOEvaluationRuntime(xiaoOBinary, nativeTrial) : undefined;
  const jiuwen = createNativeJiuwenEvaluationRuntime(script, nativeTrial, config);
  async function discoverPlatforms(previous?: DevicePlatformReport, signal?: AbortSignal) {
    if (inventory) return readPlatformInventory(inventory);
    const discovered = await detectDevicePlatforms(binary, model, script, previous, signal);
    for (const platform of discovered) {
      if (platform.id === 'xiaoo' && xiaoO) {
        platform.evaluationAgents = [{ id: 'xiaoo', label: 'xiaoo', models: (platform.models ?? []).slice(0, 256) }];
      }
    }
    return discovered;
  }
  const platforms = await discoverPlatforms();
  const version = runtime && binary && platforms.some(item => item.id === 'opencode')
    ? await probeCommand(binary, ['--version']) : undefined;
  const multiTurn = /^(?:opencode\s+)?v?2\./i.test(version ?? '');
  if (runtime || xiaoO || script) handlers.push(createEvaluationCommandHandler({
    async execute(input, signal) {
      if (input.runtime?.platform === 'openjiuwen') return jiuwen.execute(input, signal);
      if (input.runtime?.platform === 'xiaoo' && xiaoO) return xiaoO.execute(input, signal);
      if ((!input.runtime || input.runtime.platform === 'opencode') && runtime) {
        const agent = input.runtime?.agent ?? (process.env.DEVICE_OPENCODE_AGENT || 'build');
        try {
          if (!isOpenCodeAgentId(agent)) throw new Error('DEVICE_OPENCODE_AGENT_UNAVAILABLE');
          await resolveOpenCodeAgent(binary, agent, signal ?? new AbortController().signal);
        } catch (error) {
          if (!(error instanceof Error) || error.message !== 'DEVICE_OPENCODE_AGENT_UNAVAILABLE') throw error;
          throw new ApplicationError({ code: error.message, category: 'unavailable',
            safeMessage: deviceExecutionFailures.DEVICE_OPENCODE_AGENT_UNAVAILABLE, retryable: false });
        }
        return runtime.execute({ ...input, runtime: { platform: 'opencode', agent } }, signal);
      }
      throw new Error('DEVICE_EVALUATION_RUNTIME_UNAVAILABLE');
    },
  }, config, { multiTurn, skillSnapshot: multiTurn && !inventory,
    ...(xiaoO && !inventory && { xiaooSkillSnapshot: true }),
    ...(script && !inventory && platforms.some(item => item.id === 'openjiuwen') && { jiuwenSkillSnapshot: true }) }));
  // A slow enterprise login at startup must not permanently remove the v6 handler.
  const hasTeams = (report: DevicePlatformReport) => report.some(p => p.id === 'openjiuwen' &&
    p.evaluationAgents?.some(a => isEnterpriseEvaluationAgent(a.id)));
  if (script && !inventory) {
    handlers.push(createEvaluationCommandHandler(jiuwen, config, teamDeviceEvaluationVersion));
  }
  const harbor = script ? await createHarborJobRunner({
    prepare, script, openCode: binary, captureKey: process.env.DEVICE_HARBOR_CAPTURE_KEY, cache: resolve(directory, 'harbor-cache'),
  }, config).catch(error => {
    process.stderr.write(errorCode(error) + '\n');
    return undefined;
  }) : undefined;
  const benchmarkSpool = benchmark || harbor ? await openBenchmarkSpool(directory, benchmarkSpoolScope(config)) : undefined;
  // Keep handlers for pending receipts even while unavailable for new tasks.
  const ordinaryCapabilities = handlers.map(handler => handler.capability);
  function commandCapabilities(native: boolean, jobs: boolean, teams: boolean) {
    const available = ordinaryCapabilities.filter(capability => capability.type !== deviceEvaluationKind ||
      (native && (capability.version !== teamDeviceEvaluationVersion || teams)));
    if (jobs) return [...available, { ...benchmarkExecutionCapability, inventory: { harborJob: true, harborPreparation: true, harborAgentSkill: true, harborSkillGroups: true } }];
    return benchmark ? [...available, benchmarkExecutionCapability] : available;
  }
  let publishedNative = initialNative;
  let publishedHarbor = Boolean(harbor && harborRuntime);
  let publishedTeams = hasTeams(platforms);
  const capabilities = commandCapabilities(publishedNative, publishedHarbor, publishedTeams);
  const readyPath = process.env.DEVICE_CLIENT_READY_FILE;
  const startId = process.env.DEVICE_CLIENT_START_ID;
  if (!!readyPath !== !!startId) throw new Error('DEVICE_CLIENT_READINESS_CONFIGURATION_INVALID');
  if (!handlers.length && !benchmarkSpool && !process.env.DEVICE_RAS_CONFIG_DIRECTORY && !platforms.length) throw new Error('DEVICE_CLIENT_CAPABILITY_REQUIRED');
  const spool = await openDeviceCommandSpool(directory, scope);
  const channel = createDeviceCommandWebSocket(deviceCommandSocketUrl(config), config.token, config.projectId, capabilities);
  const checkHarbor = script && harbor ? createHarborPreparation({ script, prepare, openCode: binary, openCodeModel: model }) : undefined;
  if (benchmarkSpool) handlers.push(createBenchmarkCommandHandler(benchmarkSpool, channel, config, benchmark, harbor, checkHarbor));
  const worker = handlers.length ? createDeviceCommandWorker(spool, channel, handlers) : undefined;
  const startControl = async (signal: AbortSignal) => {
    control = await startDeviceControl({ channel, clientId: config.clientId, stateDirectory: directory,
      configDirectory: process.env.DEVICE_RAS_CONFIG_DIRECTORY, platforms, signal,
      async discoverPlatforms(active, previous) {
        const [nextRuntime, native, discovered] = await Promise.all([detectHarbor(), detectNative(active), discoverPlatforms(previous, active)]);
        active.throwIfAborted();
        harborRuntime = nextRuntime;
        const jobs = Boolean(harbor && nextRuntime);
        const teams = hasTeams(discovered);
        if (jobs !== publishedHarbor || native !== publishedNative || teams !== publishedTeams) {
          await channel.updateCapabilities(commandCapabilities(native, jobs, teams), active);
          publishedTeams = teams;
          publishedHarbor = jobs;
          publishedNative = native;
        }
        return discovered;
      },
      agentVersion: process.env.DEVICE_CLIENT_AGENT_VERSION,
      readiness: readyPath && startId ? { path: readyPath, startId } : undefined,
      onError: error => process.stderr.write(errorCode(error) + '\n') });
    return control;
  };
  return { spool, channel, worker, benchmarkSpool, startControl, supportsHarbor: !!harbor, deliverHarborTraces: harbor?.deliverTraces };
}

async function main() {
  if (process.argv.length > 2) throw new Error('DEVICE_CLIENT_INVALID_ARGUMENTS');
  const url = required('DEVICE_CLIENT_URL');
  const token = required('DEVICE_CLIENT_TOKEN');
  const identity = { projectId: deploymentProjectId(process.env.DEVICE_CLIENT_PROJECT_ID), clientId: required('DEVICE_CLIENT_ID') };
  const scope = createHash('sha256').update(JSON.stringify([new URL(url).href.replace(/\/$/, ''), identity])).digest('hex');
  const { spool, channel, worker, benchmarkSpool, startControl, supportsHarbor, deliverHarborTraces } = await openWorker({ url, token, ...identity }, scope);
  const lock = await spool.lock();
  let benchmarkLock: Awaited<ReturnType<typeof spool.lock>> | undefined;
  let control: Awaited<ReturnType<typeof startDeviceControl>> | undefined;
  let traceDelivery: Promise<void> | undefined;
  const stop = new AbortController();
  const interrupt = () => stop.abort();
  process.once('SIGINT', interrupt);
  process.once('SIGTERM', interrupt);
  const lockLost = () => lock.signal.aborted || benchmarkLock?.signal.aborted;
  try {
    benchmarkLock = await benchmarkSpool?.lock();
    const signal = AbortSignal.any([stop.signal, lock.signal, ...(benchmarkLock ? [benchmarkLock.signal] : [])]);
    control = await startControl(signal);
    traceDelivery = deliverHarborTraces?.(signal, error => process.stderr.write(errorCode(error) + '\n'));
    const unauthorized = (error: unknown) => error instanceof DeviceRequestError &&
      ['DEVICE_AUTH_REQUIRED', 'DEVICE_SCOPE_FORBIDDEN', 'AUTH_REQUIRED', 'PROJECT_FORBIDDEN'].includes(error.code);
    let fatal: unknown;
    const report = (error: unknown) => {
      if (unauthorized(error)) {
        fatal = error;
        stop.abort();
        return false;
      }
      process.stderr.write(errorCode(error) + '\n');
      return true;
    };
    async function poll(work: () => Promise<boolean>) {
      let retryDelay = 1000;
      while (!signal.aborted) {
        try {
          if (await work()) {
            retryDelay = 1000;
          }
        } catch (error) {
          if (signal.aborted || !report(error)) return;
          await delay(retryDelay + Math.floor(Math.random() * 500), undefined, { signal }).catch(() => undefined);
          retryDelay = Math.min(retryDelay * 2, 30_000);
        }
      }
    }
    if (worker && supportsHarbor) await pollDeviceCommands(channel, worker, signal, report);
    else await poll(() => worker?.work(signal, undefined, signal, report) ?? channel.waitForDisconnect(signal));
    if (fatal) throw fatal;
    if (lockLost()) throw new Error('DEVICE_CLIENT_SPOOL_LOCK_LOST');
  } finally {
    stop.abort();
    await Promise.all([traceDelivery, worker?.waitForIdle()]);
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
