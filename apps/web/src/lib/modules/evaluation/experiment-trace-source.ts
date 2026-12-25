import type { ExperimentEvidence } from '../../api/modules/evaluation/evaluation';
import { traceCaseSourceKey, type TraceCaseSource } from '../../api/modules/evaluation/dataset-backflow';
import type { TraceFilters } from '../../api/modules/observation/trace-operations';

export const experimentTracePeriods = [
  ['30m', 30, 'minutes'], ['1h', 1, 'hours'], ['6h', 6, 'hours'],
  ['1d', 1, 'days'], ['3d', 3, 'days'], ['7d', 7, 'days'],
  ['14d', 14, 'days'], ['30d', 30, 'days'], ['90d', 90, 'days'],
] as const;
const duration = { minutes: 60_000, hours: 3_600_000, days: 86_400_000 };

type Preset = (typeof experimentTracePeriods)[number][0];
export type ExperimentTraceFilters = Pick<TraceFilters, 'query' | 'traceHost' | 'timeFrom' | 'timeTo' | 'tagIds'> & {
  period?: Preset | 'custom';
};

export function experimentTracePeriod(period: Preset, now = Date.now()) {
  const [, count, unit] = experimentTracePeriods.find(item => item[0] === period)!;
  return { period, timeFrom: new Date(now - count * duration[unit]).toISOString() };
}

export const experimentTracePageSize = 10;
export const experimentTraceSelectionLimit = 100;

export function experimentTraceCandidates<T extends { traceId: string; executionId?: string }>(rows: readonly T[], selected: ReadonlySet<string>): T[] {
  const used = new Set(selected);
  const candidates: T[] = [];
  for (const row of rows) {
    if (used.size >= experimentTraceSelectionLimit) break;
    const key = row.executionId ?? row.traceId;
    if (used.has(key)) continue;
    used.add(key);
    candidates.push(row);
  }
  return candidates;
}

export function experimentTracePageNumbers(page: number, last: number): (number | 'ellipsis')[] {
  if (last <= 7) return Array.from({ length: last }, (_, index) => index + 1);
  if (page <= 3) return [1, 2, 3, 4, 'ellipsis', last];
  if (page >= last - 2) return [1, 'ellipsis', last - 3, last - 2, last - 1, last];
  return [1, 'ellipsis', page - 1, page, page + 1, 'ellipsis', last];
}

export function captureExperimentTraces(evidence: readonly ExperimentEvidence[],
  rows: readonly { id: string; input: string; expectedOutput?: string; actualOutput?: string }[]) {
  const index = new Map(evidence.map(item => [item.caseId, item]));
  const sources: TraceCaseSource[] = [];
  const labels = new Map<string, { input: string; output: string }>();
  for (const row of rows) {
    const entry = index.get(row.id);
    if (!entry) continue;
    const source = { traceId: entry.traceId, revision: entry.revision, ...(entry.executionSpanId && { spanId: entry.executionSpanId }) };
    const key = traceCaseSourceKey(source);
    if (labels.has(key)) continue;
    sources.push(source);
    labels.set(key, { input: row.input, output: row.expectedOutput ?? entry.referenceOutput ?? '' });
  }
  return { sources, labels };
}
