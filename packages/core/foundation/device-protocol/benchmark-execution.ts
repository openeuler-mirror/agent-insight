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

export interface BenchmarkDeviceCommand extends DeviceSocketCommand {
  readonly type: typeof deviceBenchmarkKind;
  readonly version: '1';
  readonly input: BenchmarkDeviceDelivery;
}
