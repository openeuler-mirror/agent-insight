import type { ExperimentTraceAgent } from './experiment-agent-choices';
import type { ExperimentComparisonPair, ExperimentReport, ExperimentResult } from '../../api/modules/evaluation/evaluation';
import type { Translate } from '../../../i18n/messages';
import { averageExperimentScore, effectiveExperimentScore } from './experiment-score';

export type AutomaticExperimentMode = 'watch' | 'comparison';

export function formatExperimentTimestamp(now: Date): string {
  const pad = (value: number) => String(value).padStart(2, '0');
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())} ${pad(now.getHours())}:${pad(now.getMinutes())}`;
}

export function defaultExperimentName(t: Translate, openedAt: Date): string {
  return t('evaluation.experimentParity.defaultName', { time: formatExperimentTimestamp(openedAt) });
}

export function automaticTraceSource(mode: AutomaticExperimentMode, agent: string, left = '', right = '', scope?: Omit<ExperimentTraceAgent, 'agentName'>) {
  const agentName = agent.trim();
  if (!agentName) return { error: 'selectAgent' } as const;
  if (mode === 'watch') return { watch: { agentName, ...scope } } as const;

  const modelA = left.trim();
  const modelB = right.trim();
  if (!modelA || !modelB) return { error: 'selectModels' } as const;
  if (modelA === modelB) return { error: 'distinctModels' } as const;
  return { comparison: { agentName, ...scope, modelA, modelB } } as const;
}

function caseScoreAverages(results: readonly ExperimentResult[]) {
  const totals = new Map<string, { count: number; sum: number }>();
  for (const row of results) {
    const score = effectiveExperimentScore(row);
    if (score === undefined) continue;
    const tally = totals.get(row.caseId) ?? { count: 0, sum: 0 };
    tally.count++;
    tally.sum += score;
    totals.set(row.caseId, tally);
  }
  return new Map([...totals].map(([id, score]) => [id, score.sum / score.count]));
}

export function comparisonScores(pairs: readonly ExperimentComparisonPair[], results: readonly ExperimentResult[]) {
  const byCase = caseScoreAverages(results);
  const comparable = pairs.filter(pair => pair.status === 'paired');
  const mean = (side: 'caseA' | 'caseB') => {
    const ids = new Set(comparable.map(pair => pair[side]));
    return averageExperimentScore(results.filter(row => ids.has(row.caseId)));
  };
  return {
    paired: comparable.length, unpaired: pairs.filter(pair => pair.status === 'unpaired').length,
    incomparable: pairs.filter(pair => pair.status === 'incomparable').length,
    scores: { a: mean('caseA'), b: mean('caseB') }, byCase,
  };
}

export function skillComparisonScores(
  pairs: NonNullable<ExperimentReport['skillComparison']>['casePairs'],
  results: readonly ExperimentResult[],
) {
  const byCase = caseScoreAverages(results);
  let executionCount = 0;
  let comparableCaseCount = 0;
  let totalA = 0;
  let totalB = 0;
  for (const { caseA, caseB } of pairs) {
    executionCount += Number(caseA !== undefined) + Number(caseB !== undefined);
    const a = caseA === undefined ? undefined : byCase.get(caseA);
    const b = caseB === undefined ? undefined : byCase.get(caseB);
    if (a === undefined || b === undefined) continue;

    comparableCaseCount++;
    totalA += a;
    totalB += b;
  }
  return {
    caseCount: pairs.length,
    executionCount,
    comparableCaseCount,
    scores: {
      a: comparableCaseCount ? totalA / comparableCaseCount : undefined,
      b: comparableCaseCount ? totalB / comparableCaseCount : undefined,
    },
  };
}

export function comparisonPairVerdict(a: number | undefined, b: number | undefined) {
  if (a === undefined && b === undefined) return 'pending';
  if (b === undefined || (a !== undefined && a > b)) return 'a';
  if (a === undefined || b > a) return 'b';
  return 'tie';
}
