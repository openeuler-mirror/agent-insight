import type { EvaluatorDescriptor, ExperimentResult } from '../../api/modules/evaluation/evaluation';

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
