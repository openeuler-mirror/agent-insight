import { createHash } from 'node:crypto';
import type { BenchmarkCaseResult, BenchmarkCaseState } from '../interfaces/benchmark-service';
import type { HarborSkillBinding } from '../interfaces/harbor-benchmark';

// Legacy jobs attest the same reference for both groups, with an unloaded control.
export function benchmarkSkillEvidence(binding: HarborSkillBinding, group: 'control' | 'skill') {
  const snapshot = 'groups' in binding ? binding.groups[group] : binding;
  if (snapshot === null) return null;
  return { name: snapshot.name, version: snapshot.version,
    contentSha256: createHash('sha256').update(snapshot.files['SKILL.md']).digest('hex'),
    ...('groups' in binding && { loaded: true }) };
}

export const stableBenchmarkJson = (input: unknown) => JSON.stringify(input, (_, value) =>
  value && typeof value === 'object' && !Array.isArray(value) ?
    Object.fromEntries(Object.keys(value).sort().map(key => [key, value[key]])) : value);
export const benchmarkFingerprint = (input: unknown) => 'sha256:' + createHash('sha256').update(stableBenchmarkJson(input)).digest('hex');
export const settledBenchmarkStates: readonly BenchmarkCaseState[] = [
  'evaluated', 'submission_invalid', 'evaluation_failed', 'execution_failed', 'dispatch_failed', 'blocked', 'cancelled',
];
export const settledBenchmarkCase = ({ runStatus }: BenchmarkCaseResult) => settledBenchmarkStates.includes(runStatus);
