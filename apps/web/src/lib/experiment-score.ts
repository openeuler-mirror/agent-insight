import type { EvaluatorDescriptor, ExperimentResult } from './api/evaluation';

export function isTrajectoryExperimentScore(result: ExperimentResult, descriptors: readonly EvaluatorDescriptor[] = []): boolean {
  const category = result.evidence?.evaluatorCategory;
  if (category === 'traj' || category === 'res') return category === 'traj';
  return descriptors.find(item => item.key === result.evaluator.key && item.version === result.evaluator.version)
    ?.required.includes('trajectory') ?? false;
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
