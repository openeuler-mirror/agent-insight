import { codingDemoSupported, createCodingDemoHandler } from '../src/handlers/coding-demo';
import { deploymentProjectId } from '../../../packages/core/foundation/common/context/deployment-project';
import { createHash } from 'node:crypto';
import { dirname, resolve } from 'node:path';
import { readFile, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { setTimeout as delay } from 'node:timers/promises';
import { createNativeOpenCodeEvaluationRuntime } from '../src/capabilities/execution/native-opencode-evaluation';
import { isEnterpriseEvaluationAgent, nativeDeviceEvaluationVersion } from '../../../packages/core/foundation/device-protocol/evaluation-execution';
import { createNativeXiaoOEvaluationRuntime, xiaoOTraceExecutable } from '../src/capabilities/execution/native-xiaoo-evaluation';
import { createNativeJiuwenEvaluationRuntime } from '../src/capabilities/execution/native-jiuwen-evaluation';
import { ApplicationError } from '../../../packages/core/foundation/common/errors/runtime';
import type { DevicePlatformReport } from '../../../packages/core/foundation/device-management/device-lifecycle-service';
import { benchmarkExecutionCapability, benchmarkSpoolScope, createBenchmarkCommandHandler, openBenchmarkSpool } from '../src/bootstrap/benchmark-worker';
import { createHarborJobRunner } from '../src/capabilities/execution/harbor-job';
import { harborJobScript, verifyHarborAgentAssets } from '../src/capabilities/execution/harbor-assets';
import { detectHarborRuntime } from '../src/capabilities/execution/harbor-runtime';
import { prepareHarborEnterprise } from '../src/capabilities/execution/harbor-enterprise';
import { detectDevicePlatforms, resolveHarborJiuwenModel, resolveHarborOpenCodeModel, resolveMountedHarborOpenCode,
  resolveOpenCodeAgent } from '../src/capabilities/execution/device-platforms';
import { findExecutable, probeCommand } from '../src/capabilities/execution/environment-probe';
import type { HarborPreparationInput, HarborPreparationResult } from '../../../packages/core/foundation/device-protocol/benchmark-execution';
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
  const runtime = binary && createNativeOpenCodeEvaluationRuntime({
    binary, cwd: process.env.DEVICE_OPENCODE_WORKING_DIRECTORY || process.cwd(),
    configPath: process.env.DEVICE_OPENCODE_CONFIG, model, agent: process.env.DEVICE_OPENCODE_AGENT,
  });
  let control: Awaited<ReturnType<typeof startDeviceControl>> | undefined;
  const fault = await createFaultExecutionHandler(process.env, process.env.OPEN_CODE_FAULT_BINARY ? async signal => {
    if (!control) throw new Error('DEVICE_CONFIGURATION_CONTROL_UNAVAILABLE');
    return control.pinOpenCodeConfig(signal);
  } : undefined);
  const handlers = [
    runtime ? createEvaluationCommandHandler(runtime, config) : undefined,
    binary && codingDemoSupported() ? createCodingDemoHandler({ stateDirectory: directory, binary, model, configPath: process.env.DEVICE_OPENCODE_CONFIG }) : undefined,
    fault,
  ]
    .filter(handler => handler !== undefined);
  const benchmarkBinary = process.env.DEVICE_BENCHMARK_RUNNER;
  const benchmark = benchmarkBinary ? await createBenchmarkRunner(benchmarkBinary, process.env.DEVICE_BENCHMARK_RUNNER_CONFIG) : undefined;
  const legacyRuntime = resolve(process.env.AGENT_INSIGHT_HOME || resolve(homedir(), '.agent-insight'), 'client', 'benchmark-runtime');
  const script = process.env.DEVICE_HARBOR_JOB_SCRIPT ?? await harborJobScript(directory).catch(() => undefined);
  const inventory = process.env.DEVICE_CLIENT_PLATFORM_INVENTORY;
  const [prepare, xiaoOBinary] = await Promise.all([
    script && detectHarborRuntime(resolve(directory, 'benchmark-runtime'), legacyRuntime, process.env.DEVICE_HARBOR_PYTHON, script),
    inventory ? undefined : xiaoOTraceExecutable(),
  ]);
  const xiaoO = xiaoOBinary ? createNativeXiaoOEvaluationRuntime(xiaoOBinary) : undefined;
  const jiuwen = createNativeJiuwenEvaluationRuntime(script);
  async function discoverPlatforms() {
    if (inventory) return readPlatformInventory(inventory);
    const discovered = await detectDevicePlatforms(binary, model, script);
    for (const platform of discovered) {
      if (platform.id === 'xiaoo' && xiaoO) {
        platform.evaluationAgents = [{ id: 'xiaoo', label: 'defaultagent', models: (platform.models ?? []).slice(0, 256) }];
      }
    }
    return discovered;
  }
  const platforms = await discoverPlatforms();
  if (runtime || xiaoO || script) handlers.push(createEvaluationCommandHandler({
    async execute(input, signal) {
      if (input.runtime?.platform === 'openjiuwen') return jiuwen.execute(input, signal);
      if (input.runtime?.platform === 'xiaoo' && xiaoO) return xiaoO.execute(input, signal);
      if (input.runtime?.platform === 'opencode' && runtime) {
        await resolveOpenCodeAgent(binary, input.runtime.agent, signal ?? new AbortController().signal);
        return runtime.execute(input, signal);
      }
      throw new Error('DEVICE_EVALUATION_RUNTIME_UNAVAILABLE');
    },
  }, config, nativeDeviceEvaluationVersion));
  const harbor = script && prepare ? await createHarborJobRunner({
    prepare, script, openCode: binary, captureKey: process.env.DEVICE_HARBOR_CAPTURE_KEY, cache: resolve(directory, 'harbor-cache'),
  }, config).catch(error => {
    process.stderr.write(errorCode(error) + '\n');
    return undefined;
  }) : undefined;
  const benchmarkSpool = benchmark || harbor ? await openBenchmarkSpool(directory, benchmarkSpoolScope(config)) : undefined;
  const capabilities = handlers.map(handler => handler.capability);
  if (benchmark || harbor) capabilities.push({ ...benchmarkExecutionCapability, ...(harbor && { inventory: { harborJob: true, harborPreparation: true } }) });
  const readyPath = process.env.DEVICE_CLIENT_READY_FILE;
  const startId = process.env.DEVICE_CLIENT_START_ID;
  if (!!readyPath !== !!startId) throw new Error('DEVICE_CLIENT_READINESS_CONFIGURATION_INVALID');
  if (!capabilities.length && !process.env.DEVICE_RAS_CONFIG_DIRECTORY && !platforms.length) throw new Error('DEVICE_CLIENT_CAPABILITY_REQUIRED');
  const spool = await openDeviceCommandSpool(directory, scope);
  const channel = createDeviceCommandWebSocket(deviceCommandSocketUrl(config), config.token, config.projectId, capabilities);
  const adapters: Readonly<Record<string, string>> = {
    opencode: 'opencode_v2:OpenCodeV2', xiaoo: 'xiaoo_agent:XiaoO',
    jiuwenswarm: 'jiuwen_agent:JiuwenSwarm', 'jiuwenswarm-enterprise': 'jiuwen_enterprise_agent:JiuwenEnterprise',
  };
  const checkHarbor = script && prepare && harbor ? async (input: HarborPreparationInput, signal: AbortSignal): Promise<HarborPreparationResult> => {
    try {
      const detected = await detectDevicePlatforms(binary, model, script);
      const platform = detected.find(item => item.id === input.platform);
      const openCode = input.platform === 'opencode';
      const enterprise = input.platform === 'openjiuwen' && isEnterpriseEvaluationAgent(input.agent);
      const kind = openCode ? 'opencode' : enterprise ? 'jiuwenswarm-enterprise' : input.agent;
      const models = input.platform === 'openjiuwen'
        ? platform?.benchmarkAgents?.find(item => item.id === input.agent ||
          input.agent === 'jiuwenswarm-enterprise' && item.id === process.env.INSIGHT_HARBOR_ENTERPRISE_AGENT)?.models
        : openCode || input.agent === input.platform ? platform?.models : undefined;
      const mountedOpenCode = openCode && input.agent !== 'opencode';
      const adapter = mountedOpenCode ? 'opencode_v2:OpenCodeMounted' : adapters[kind];
      if (!adapter || !models?.includes(input.model)) return { kind: 'harbor-prepare', issue: 'DEVICE_HARBOR_AGENT_OR_MODEL_UNAVAILABLE' };
      await verifyHarborAgentAssets(script, kind);
      if (mountedOpenCode) {
        await resolveMountedHarborOpenCode(binary, input.agent.replace(/^opencode-host\./, ''), input.model, signal);
      } else if (openCode) {
        await resolveHarborOpenCodeModel(binary, input.model, signal);
      } else if (kind === 'jiuwenswarm') {
        await resolveHarborJiuwenModel(input.model, signal);
      }
      const runtime = await prepare(signal);
      if (enterprise) await prepareHarborEnterprise(runtime.python, script, input.agent, signal);
      const checked = await probeCommand(runtime.python, [script, 'check-agent', kind, '--', input.model], { signal, timeout: 20_000,
        ...(enterprise && input.agent !== kind && { env: { ...process.env, INSIGHT_HARBOR_ENTERPRISE_AGENT: input.agent } }) });
      if (!checked) return { kind: 'harbor-prepare', issue: 'DEVICE_HARBOR_AGENT_CONFIGURATION_UNAVAILABLE' };
      const schema = await probeCommand(runtime.binary, ['agent', 'schema', adapter, '--json'], {
        signal, timeout: 10_000, env: { ...process.env, PYTHONPATH: dirname(script), LITELLM_LOCAL_MODEL_COST_MAP: 'True' },
      });
      return { kind: 'harbor-prepare', ...(!schema && { issue: 'DEVICE_HARBOR_ADAPTER_UNAVAILABLE' }) };
    } catch (error) {
      signal.throwIfAborted();
      const code = error instanceof Error ? error.message : '';
      return { kind: 'harbor-prepare', issue: code === 'DEVICE_OPENCODE_AGENT_UNAVAILABLE' ? 'DEVICE_HARBOR_OPENCODE_AGENT_UNAVAILABLE'
        : /^DEVICE_HARBOR_[A-Z0-9_]+$/.test(code) ? code : 'DEVICE_HARBOR_PREPARATION_FAILED' };
    }
  } : undefined;
  if (benchmarkSpool) handlers.push(createBenchmarkCommandHandler(benchmarkSpool, channel, config, benchmark, harbor, checkHarbor || undefined));
  const worker = handlers.length ? createDeviceCommandWorker(spool, channel, handlers) : undefined;
  const startControl = async (signal: AbortSignal) => {
    control = await startDeviceControl({ channel, clientId: config.clientId, stateDirectory: directory,
      configDirectory: process.env.DEVICE_RAS_CONFIG_DIRECTORY, platforms, discoverPlatforms, signal,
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
    else await poll(() => worker?.work(signal) ?? channel.waitForDisconnect(signal));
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
