import type { BenchmarkArtifactReceipt, BenchmarkCallbackProgress, BenchmarkExecutionCompletion } from '../../../../packages/core/evaluation/interfaces/benchmark-service';
import type { BenchmarkDeviceDelivery } from '../../../../packages/core/foundation/device-protocol/benchmark-execution';
import { createDeviceRequest, deviceIdPattern } from './device-request';

const benchmarkRoute = '/evaluation/benchmark';
const reliabilityRoute = '/platform/reliability/clients';
const callbackPattern = /^[!-~]{24,512}$/;
const safeText = (value: unknown, max: number) => typeof value === 'string' && value.trim() &&
  value.length <= max && !/[\x00-\x1f\x7f]/.test(value);
type ExecutionStage = Extract<BenchmarkCallbackProgress, { kind: 'execution' }>['stage'];

export function parseBenchmarkDelivery(raw: unknown): BenchmarkDeviceDelivery {
  const item = raw as Partial<BenchmarkDeviceDelivery> | null;
  if (!item || typeof item.runId !== 'string' || !deviceIdPattern.test(item.runId) ||
      !safeText(item.caseId, 256) || !safeText(item.externalCaseId, 256) || !safeText(item.adapterKey, 128) ||
      !safeText(item.agent, 128) || typeof item.model !== 'string' || item.model.length > 256 ||
      /[\x00-\x1f\x7f]/.test(item.model) || typeof item.input !== 'string' ||
      !item.input.trim() || item.input.includes('\0') || Buffer.byteLength(item.input) > 96 * 1024 ||
      item.payload === undefined || !Number.isInteger(item.timeoutSeconds) || item.timeoutSeconds! < 1 ||
      item.timeoutSeconds! > 3600 || typeof item.callbackToken !== 'string' || !callbackPattern.test(item.callbackToken)) {
    throw new Error('DEVICE_BENCHMARK_COMMAND_INVALID');
  }
  const { runId, caseId, externalCaseId, adapterKey, agent, model, timeoutSeconds, input, payload, callbackToken } = item;
  return { runId, caseId, externalCaseId, adapterKey, agent, model, timeoutSeconds, input, payload, callbackToken } as BenchmarkDeviceDelivery;
}

export function createBenchmarkChannel(config: { url: string; projectId: string; clientId: string; token: string }) {
  if (!deviceIdPattern.test(config.clientId)) throw new Error('DEVICE_CLIENT_CONFIGURATION_INVALID');
  const requests = createDeviceRequest(config, benchmarkRoute);
  const lifecycle = createDeviceRequest(config, reliabilityRoute);
  const callback = (token: string) => createDeviceRequest({ ...config, token }, benchmarkRoute);

  return {
    async poll(signal?: AbortSignal) {
      const response = await requests('/devices/' + config.clientId + '/commands', 'GET', undefined, signal) as { items?: unknown } | undefined;
      if (!Array.isArray(response?.items) || response.items.length > 1) throw new Error('DEVICE_BENCHMARK_POLL_INVALID');
      return response.items.map(parseBenchmarkDelivery);
    },
    async heartbeat(signal?: AbortSignal) {
      const response = await lifecycle('/heartbeat', 'POST', {}, signal) as { nextHeartbeatSeconds?: number } | undefined;
      const seconds = response?.nextHeartbeatSeconds;
      return (typeof seconds === 'number' && Number.isFinite(seconds) ? Math.min(120, Math.max(1, seconds)) : 30) * 1000;
    },
    async progress(claim: BenchmarkDeviceDelivery, stage: ExecutionStage, signal?: AbortSignal) {
      const response = await callback(claim.callbackToken)('/runs/' + claim.runId + '/progress', 'POST',
        { kind: 'execution', stage, occurredAt: new Date().toISOString() }, signal) as { accepted?: boolean; desiredState?: string } | undefined;
      if (response?.accepted !== true || response.desiredState !== 'continue') {
        throw new Error('DEVICE_BENCHMARK_PROGRESS_NOT_ACCEPTED');
      }
    },
    async upload(claim: BenchmarkDeviceDelivery, file: { name: string; mediaType: string; sha256: string; bytes: Buffer }, signal?: AbortSignal) {
      const upload = createDeviceRequest({ ...config, token: claim.callbackToken }, '/artifacts');
      const response = await upload('', 'POST', file.bytes, signal, {
        'Content-Type': file.mediaType, 'X-Artifact-Purpose': 'benchmark.execution', 'X-Artifact-Resource': claim.runId,
        'X-Artifact-Name': file.name, 'X-Artifact-Sha256': file.sha256,
      }) as BenchmarkArtifactReceipt | undefined;
      if (typeof response?.artifactId !== 'string' || !deviceIdPattern.test(response.artifactId) ||
        response.sha256 !== file.sha256 || response.size !== file.bytes.length) throw new Error('DEVICE_BENCHMARK_ARTIFACT_RECEIPT_INVALID');
      return { artifactId: response.artifactId, name: file.name, sha256: response.sha256 };
    },
    async complete(claim: BenchmarkDeviceDelivery, completion: BenchmarkExecutionCompletion, signal?: AbortSignal) {
      const response = await callback(claim.callbackToken)('/runs/' + claim.runId + '/complete', 'POST', completion, signal) as
        { accepted?: boolean } | undefined;
      if (response?.accepted !== true) throw new Error('DEVICE_BENCHMARK_COMPLETION_NOT_ACCEPTED');
    },
  };
}

export type BenchmarkChannel = ReturnType<typeof createBenchmarkChannel>;
