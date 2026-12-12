import { percentile } from './observation-fleet';
import type { ObservedExecution } from '../interfaces/observation-browser-service';
import type { VersionAnalysisQuery, VersionCompare, VersionMetrics, VersionTag, VersionTraces } from '../interfaces/observation-version-service';

type VersionTrace = VersionTraces['traces'][number];
type VersionRows = { readonly tag: VersionTag; readonly rows: VersionTrace[] };
const emptyQuestion = '__untitled__';

export function versionQuestion(query?: string | null) {
  return query?.trim().replace(/\s+/g, ' ') || emptyQuestion;
}
function mean(values: readonly number[]) {
  return values.length ? values.reduce((total, value) => total + value, 0) / values.length : null;
}
function measure(rows: readonly VersionTrace[], choose: (row: VersionTrace) => number | null) {
  return rows.flatMap(row => {
    const number = choose(row);
    return number === null ? [] : [number];
  });
}

function metrics(rows: readonly VersionTrace[]): VersionMetrics {
  const scores = measure(rows, row => row.taskCompletionScore);
  const elapsed = measure(rows, row => row.latencySec);
  return {
    traceCount: rows.length, taskCompletionScoreAvg: mean(scores), taskCompletionScoreCoverage: rows.length ? scores.length / rows.length : 0,
    runSuccessRate: rows.length ? rows.filter(row => row.traceStatus === 'success').length / rows.length : null,
    avgTokens: mean(measure(rows, row => row.tokens)), p95LatencySec: elapsed.length ? percentile(elapsed, .95) : null,
    avgCost: mean(measure(rows, row => row.cost)),
  };
}

export function versionTrace(row: ObservedExecution): VersionTrace {
  return {
    id: row.executionId, traceId: row.traceId, query: row.input ?? null, timestamp: row.timestamp,
    traceStatus: row.traceStatus === 'success' ? 'success' : 'running', taskCompletionScore: row.answerScore ?? null,
    tokens: row.tokens ?? null, latencySec: row.latencyMs === undefined ? null : row.latencyMs / 1000, cost: row.cost ?? null,
    finalResult: row.output ?? null,
  };
}

export function matchingVersionTrace(row: ObservedExecution, query: VersionAnalysisQuery): boolean {
  const timestamp = Date.parse(row.timestamp);
  return Boolean(row.isSubagent) === (query.scope === 'subagent') && (!query.agent || query.agent === row.agentName) &&
    (!query.framework || query.framework === row.framework || query.framework === row.platform) &&
    (query.from === undefined || timestamp >= query.from) && (query.to === undefined || timestamp < query.to);
}

export function buildVersionComparison(groups: readonly VersionRows[], questionKey?: string): VersionCompare {
  const unique = new Map<string, VersionTrace>();
  const questions = new Map<string, { versions: Set<string>; traces: Map<string, VersionTrace> }>();
  const versions = groups.map(({ tag, rows }) => {
    for (const row of rows) {
      const key = versionQuestion(row.query);
      const bucket = questions.get(key) ?? { versions: new Set(), traces: new Map() };
      bucket.versions.add(tag.id);
      bucket.traces.set(row.id, row);
      questions.set(key, bucket);
      if (!questionKey || questionKey === key) unique.set(row.id, row);
    }
    return { tag, ...metrics(questionKey ? rows.filter(row => versionQuestion(row.query) === questionKey) : rows) };
  });
  return {
    versions,
    questions: Array.from(questions, ([key, group]) => ({
      key, label: key === emptyQuestion ? 'Untitled question' : key, traceCount: group.traces.size, versionCount: group.versions.size,
      taskCompletionScoreAvg: mean(measure([...group.traces.values()], row => row.taskCompletionScore)),
    })).sort((left, right) => right.traceCount - left.traceCount || left.key.localeCompare(right.key)),
    summary: { ...metrics([...unique.values()]), versionTagCount: versions.length },
  };
}
