import { createHash } from 'node:crypto';
import type { BenchmarkCaseResult, BenchmarkCaseState } from '../interfaces/benchmark-service';

export const stableBenchmarkJson = (input: unknown) => JSON.stringify(input, (_, value) =>
  value && typeof value === 'object' && !Array.isArray(value) ?
    Object.fromEntries(Object.keys(value).sort().map(key => [key, value[key]])) : value);
export const benchmarkFingerprint = (input: unknown) => 'sha256:' + createHash('sha256').update(stableBenchmarkJson(input)).digest('hex');
export const settledBenchmarkStates: readonly BenchmarkCaseState[] = [
  'evaluated', 'submission_invalid', 'evaluation_failed', 'execution_failed', 'dispatch_failed', 'blocked', 'cancelled',
];
export const settledBenchmarkCase = ({ runStatus }: BenchmarkCaseResult) => settledBenchmarkStates.includes(runStatus);
