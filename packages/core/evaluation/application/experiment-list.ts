import type { ExperimentListSummary, ExperimentState } from '../interfaces/experiment-service';

type ScoredRow = { status: 'scored'; score: number };
type ListResult = ScoredRow | { status: 'unscored' };

export function summarizeExperimentList<T extends ListResult>(
  state: ExperimentState, caseCount: number, results: readonly T[], adjustedScore?: (row: T) => number | undefined,
): ExperimentListSummary {
  if (state !== 'completed') return { caseCount, overallScore: null, partial: false };
  let total = 0;
  let scored = 0;
  for (const row of results) {
    if (row.status !== 'scored') continue;
    total += adjustedScore?.(row) ?? row.score;
    scored += 1;
  }
  return {
    caseCount,
    overallScore: scored ? Math.round(total * 10 / scored) / 10 : null,
    partial: scored > 0 && scored < results.length,
  };
}
