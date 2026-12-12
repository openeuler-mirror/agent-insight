export const benchmarkAdapterKeyPattern = /^[A-Za-z0-9_-][A-Za-z0-9_./:-]{0,159}$/;

export function isBenchmarkArtifactName(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(value);
}

type JsonValue = string | number | boolean | null | JsonValue[] | { [key: string]: JsonValue };

export interface BenchmarkDeviceTask {
  runId: string;
  caseId: string;
  externalCaseId: string;
  adapterKey: string;
  agent: string;
  model: string;
  timeoutSeconds: number;
  input: string;
  payload: JsonValue;
}

export interface BenchmarkDeviceDelivery extends BenchmarkDeviceTask {
  callbackToken: string;
}
import type { DeviceSocketCommand } from './schemas/socket';

export const deviceBenchmarkKind = 'benchmark.execute';

export interface HarborJobInput {
  kind: 'harbor-job';
  jobId: string;
  runIds: string[];
  bundle: { digest: string; sizeBytes: number };
  timeoutSeconds: number;
  callbackToken: string;
  deferredTrace?: true;
  reliability?: true;
  selection?: { agent: string; model: string; platform?: string };
}

export interface HarborJobResult {
  kind: 'harbor-job';
  status: 'succeeded' | 'failed' | 'cancelled' | 'interrupted';
  issue?: string;
}

export interface HarborJobProgress {
  kind: 'harbor-job';
  completedTrials: number;
  startedRunIds?: string[];
  startedAtByRunId?: Record<string, number>;
  scoringStartedAtByRunId?: Record<string, number>;
}

export const harborTraceFailures = ['missing_key', 'missing_atif', 'missing_trace', 'conversion_failed', 'upload_failed'] as const;
export type HarborTraceFailure = typeof harborTraceFailures[number];

export function harborTraceFailure(value: unknown): value is HarborTraceFailure {
  return harborTraceFailures.some(status => status === value);
}

export interface HarborPreparationInput {
  kind: 'harbor-prepare';
  platform: string;
  agent: string;
  model: string;
  reliability?: { catalogVersion: string };
}

export const harborReliabilityProtocol = 'harbor-reliability/v1';

export interface HarborPreparationResult {
  kind: 'harbor-prepare';
  issue?: string;
  reliability?: { protocol: string; catalogVersion: string };
}

export interface HarborCaseResult<Completion> {
  kind: 'harbor-case';
  runId: string;
  completion: Completion;
}

export const maximumHarborJobBundleBytes = 1024 ** 3;
export const maximumHarborTrialBytes = 32 * 1024 ** 2;

export function supportsHarborJob(inventory: unknown) {
  return !!inventory && typeof inventory === 'object' && 'harborJob' in inventory && inventory.harborJob === true;
}

export function supportsHarborPreparation(inventory: unknown) {
  return !!inventory && typeof inventory === 'object' && 'harborPreparation' in inventory && inventory.harborPreparation === true;
}

export interface BenchmarkDeviceCommand extends DeviceSocketCommand {
  readonly type: typeof deviceBenchmarkKind;
  readonly version: '1';
  readonly input: BenchmarkDeviceDelivery | HarborJobInput | HarborPreparationInput;
}
