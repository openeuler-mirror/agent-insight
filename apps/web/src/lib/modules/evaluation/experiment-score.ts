import type { EvaluatorDescriptor, EvaluatorRef, Experiment, ExperimentResult } from '../../api/modules/evaluation/evaluation';

export function isTrajectoryEvaluator(ref: ExperimentResult['evaluator'], descriptors: readonly EvaluatorDescriptor[]) {
  return ref.key !== 'skill-trigger-analyzer' && descriptors.some(item => item.key === ref.key &&
    item.version === ref.version && item.required.includes('trajectory'));
}

export function isTrajectoryExperimentScore(result: ExperimentResult, descriptors: readonly EvaluatorDescriptor[] = []): boolean {
  const category = result.evidence?.evaluatorCategory;
  if (category === 'traj' || category === 'res') return category === 'traj';
  return isTrajectoryEvaluator(result.evaluator, descriptors);
}

export function automatedExperimentScore({ score, minimum, maximum }: Extract<ExperimentResult, { status: 'scored' }>): number | undefined {
  const range = maximum - minimum;
  if (!Number.isFinite(score) || !Number.isFinite(range) || range <= 0 || score < minimum || score > maximum) return undefined;
  return (score - minimum) * 100 / range;
}

export function effectiveExperimentScore(result: ExperimentResult): number | undefined {
  if (result.status !== 'scored') return undefined;
  return result.humanScore ?? automatedExperimentScore(result);
}

export function experimentScoreValues(results: readonly ExperimentResult[]): number[] {
  return results.map(effectiveExperimentScore).filter((score): score is number => score !== undefined);
}

export function averageExperimentScore(results: readonly ExperimentResult[]): number | undefined {
  const scores = experimentScoreValues(results);
  return scores.length ? scores.reduce((total, score) => total + score, 0) / scores.length : undefined;
}

export function metricId(ref: EvaluatorRef) {
  return JSON.stringify([ref.key, ref.version]);
}

export function experimentEvaluators(plan: Experiment['plan']): EvaluatorRef[] {
  return plan.mode === 'benchmark' ? [{ key: plan.evaluatorKey, version: '1' }, ...plan.additionalEvaluators ?? []] : plan.evaluators;
}

// A column represents one evaluator version, even when it has not produced any scores yet.
export function indexExperimentResults(plan: Experiment['plan'] | undefined, results: readonly ExperimentResult[]) {
  const grouped = new Map<string, Map<string, ExperimentResult>>();
  const refs = new Map((plan ? experimentEvaluators(plan) : []).map(ref => [metricId(ref), ref]));
  for (const result of results) {
    if ('provisional' in result && result.provisional) continue;
    const id = metricId(result.evaluator);
    refs.set(id, result.evaluator);
    const group = grouped.get(result.caseId) ?? new Map<string, ExperimentResult>();
    group.set(id, result);
    grouped.set(result.caseId, group);
  }
  return { grouped, refs };
}

export function evaluatorScoreSummary(plan: Experiment['plan'] | undefined, results: readonly ExperimentResult[]) {
  const { grouped, refs } = indexExperimentResults(plan, results);
  const byCase = new Map<string, readonly ExperimentResult[]>();
  const totals = new Map<string, { sum: number; count: number; name?: string }>();
  for (const [caseId, row] of grouped) {
    byCase.set(caseId, [...row.values()]);
    for (const [id, result] of row) {
      const total = totals.get(id) ?? { sum: 0, count: 0 };
      if (typeof result.evidence?.evaluatorName === 'string') total.name ||= result.evidence.evaluatorName.trim();
      const value = effectiveExperimentScore(result);
      if (value !== undefined && Number.isFinite(value)) {
        total.sum += value;
        total.count++;
      }
      totals.set(id, total);
    }
  }
  const columns = [...refs].map(([id, ref]) => {
    const total = totals.get(id);
    return { ...ref, id, count: total?.count ?? 0, average: total?.count ? total.sum / total.count : undefined, name: total?.name };
  });
  return { columns, byCase };
}
