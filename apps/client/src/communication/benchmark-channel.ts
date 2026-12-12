import type { BenchmarkArtifactReceipt } from '../../../../packages/core/evaluation/interfaces/benchmark-service';
import type { BenchmarkDeviceDelivery, HarborJobInput } from '../../../../packages/core/foundation/device-protocol/benchmark-execution';
import { maximumHarborJobBundleBytes } from '../../../../packages/core/foundation/device-protocol/benchmark-execution';
import { createDeviceRequest, deviceIdPattern } from './device-request';

const callbackPattern = /^[!-~]{24,512}$/;
const safeText = (value: unknown, max: number) => typeof value === 'string' && value.trim() &&
  value.length <= max && !/[\x00-\x1f\x7f]/.test(value);
type CaseDelivery = Pick<BenchmarkDeviceDelivery, 'runId' | 'callbackToken'>;

export function parseHarborJob(input: unknown, messageId: string): HarborJobInput | undefined {
  const job = input as Partial<HarborJobInput> | null;
  if (job?.kind !== 'harbor-job') return;
  if (typeof job.jobId !== 'string' || !deviceIdPattern.test(job.jobId) ||
    !Array.isArray(job.runIds) || job.runIds.length < 1 || job.runIds.length > 2000 || job.runIds[0] !== messageId ||
    !job.runIds.every(id => typeof id === 'string' && deviceIdPattern.test(id)) || new Set(job.runIds).size !== job.runIds.length ||
    !job.bundle || !/^sha256:[a-f0-9]{64}$/.test(job.bundle.digest) || !Number.isSafeInteger(job.bundle.sizeBytes) ||
    job.bundle.sizeBytes < 1 || job.bundle.sizeBytes > maximumHarborJobBundleBytes ||
    typeof job.timeoutSeconds !== 'number' || !Number.isSafeInteger(job.timeoutSeconds) ||
    job.timeoutSeconds < 1 || job.timeoutSeconds > 30 * 86400 ||
    typeof job.callbackToken !== 'string' || !callbackPattern.test(job.callbackToken) ||
    (job.deferredTrace !== undefined && job.deferredTrace !== true) ||
    (job.reliability !== undefined && job.reliability !== true) ||
    (job.selection !== undefined && (!job.selection || !safeText(job.selection.agent, 128) ||
      (job.selection.platform !== undefined && !safeText(job.selection.platform, 128)) || typeof job.selection.model !== 'string' || job.selection.model.length > 256))) {
    throw new Error('DEVICE_HARBOR_JOB_INVALID');
  }
  return job as HarborJobInput;
}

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
  return {
    async upload(claim: CaseDelivery, file: { name: string; mediaType: string; sha256: string; bytes: Buffer }, signal?: AbortSignal) {
      const upload = createDeviceRequest({ ...config, token: claim.callbackToken }, '/artifacts');
      const response = await upload('', 'POST', file.bytes, signal, {
        'Content-Type': file.mediaType, 'X-Artifact-Purpose': 'benchmark.execution', 'X-Artifact-Resource': claim.runId,
        'X-Artifact-Name': file.name, 'X-Artifact-Sha256': file.sha256,
      }) as BenchmarkArtifactReceipt | undefined;
      if (typeof response?.artifactId !== 'string' || !deviceIdPattern.test(response.artifactId) ||
        response.sha256 !== file.sha256 || response.size !== file.bytes.length) throw new Error('DEVICE_BENCHMARK_ARTIFACT_RECEIPT_INVALID');
      return { artifactId: response.artifactId, name: file.name, sha256: response.sha256 };
    },
  };
}

export type BenchmarkChannel = ReturnType<typeof createBenchmarkChannel>;
