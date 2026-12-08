import type { BenchmarkCaseResult, BenchmarkCaseState } from './api/benchmark';
import type { EvaluatorDescriptor, ExperimentResult } from './api/evaluation';
import { experimentScoreValues } from './experiment-score';

const progressStage: Record<BenchmarkCaseState, number | null> = {
  pending: 0, dispatching: 0, dispatch_unknown: 0, dispatch_failed: 0, blocked: 1,
  running_agent: 2, execution_failed: 2, collecting: 3, uploading: 3, cleaning: 4,
  submitted: 5, submission_invalid: 5, evaluation_failed: 5, evaluated: 6, cancelled: null,
};

export function harborProgressSteps(status: BenchmarkCaseState, imported: boolean) {
  const current = progressStage[status];
  return Array.from({ length: 7 }, (_, index) => {
    if (imported && index < 4) return 'skipped';
    if (current === null) return 'unknown';
    if (status === 'evaluated' || index < current) return 'completed';
    if (index === current && harborCaseFailed(status)) return 'failed';
    if (index === current && status !== 'pending') return 'running';
    return 'pending';
  });
}

export function isNativeBenchmarkExperiment(id: string) {
  return id.startsWith('benchmark-native-') || /^bexp_[a-f0-9]{32}$/.test(id);
}

export function harborReportIsActive(status?: string) {
  return status === 'queued' || status === 'preparing' || status === 'running';
}

export function harborCaseFailed(state: BenchmarkCaseState) {
  return state === 'execution_failed' || state === 'dispatch_failed' || state === 'evaluation_failed' ||
    state === 'submission_invalid' || state === 'blocked';
}

export function harborCaseCanRerun(result: BenchmarkCaseResult, experimentStatus: string) {
  return result.canRerun ?? (experimentStatus === 'completed' && Boolean(result.execution.runId) && result.execution.submissionSource !== 'imported');
}

export function isHarborTrajectoryScore(result: ExperimentResult, descriptors: readonly EvaluatorDescriptor[]) {
  return descriptors.some(item => item.key === result.evaluator.key && item.version === result.evaluator.version &&
    item.required.includes('trajectory'));
}

export function harborCaseScores(
  item: BenchmarkCaseResult, results: readonly ExperimentResult[], evaluatorKey: string, descriptors: readonly EvaluatorDescriptor[],
) {
  if (item.runStatus !== 'evaluated' && !harborCaseFailed(item.runStatus) && item.runStatus !== 'cancelled') {
    return { overall: undefined, result: undefined, trajectory: undefined };
  }
  const additional = results.filter(result => result.caseId === item.caseId && result.evaluator.key !== evaluatorKey);
  const official = item.runStatus === 'evaluated'
    ? results.find(result => result.caseId === item.caseId && result.evaluator.key === evaluatorKey)?.humanScore ?? item.score ?? undefined
    : undefined;
  const result = [
    ...(official === undefined ? [] : [official]),
    ...experimentScoreValues(additional.filter(score => !isHarborTrajectoryScore(score, descriptors))),
  ];
  const trajectoryScores = experimentScoreValues(additional.filter(score => isHarborTrajectoryScore(score, descriptors)));
  const average = (scores: number[]) => scores.length
    ? scores.reduce((sum, value) => sum + value, 0) / scores.length : undefined;
  return { overall: average([...result, ...trajectoryScores]), result: average(result), trajectory: average(trajectoryScores) };
}

export function harborMetrics(item: BenchmarkCaseResult, locale: string, booleanLabels: { pass: string; fail: string }) {
  const source = item.nativeMetrics;
  const raw = source && typeof source === 'object' && !Array.isArray(source) ? Object.entries(source) : [];
  const primary = item.primaryMetric;
  const metrics = raw.length || !primary ? raw : [[primary.key, primary.value]] as const;
  return metrics.flatMap(([key, value]) => {
    if (key === 'reward' && item.score !== null) return [];
    const definition = item.metricDefinitions?.[key];
    const label = definition?.label || key;
    if (definition?.format === 'boolean' && value === definition.trueValue) return [{ key, label, text: definition.trueLabel || booleanLabels.pass }];
    if (definition?.format === 'boolean' && value === definition.falseValue) return [{ key, label, text: definition.falseLabel || booleanLabels.fail }];
    if (typeof value === 'boolean') return [{ key, label, text: value ? booleanLabels.pass : booleanLabels.fail }];
    if (typeof value === 'string') return [{ key, label, text: value }];
    if (typeof value !== 'number' || !Number.isFinite(value)) return [];
    const precision = definition?.precision;
    const maximumFractionDigits = typeof precision === 'number' && Number.isInteger(precision) && precision >= 0 && precision <= 20
      ? precision : 15;
    const scaled = value * (typeof definition?.scale === 'number' && Number.isFinite(definition.scale) ? definition.scale : 1);
    const formatted = scaled.toLocaleString(locale, {
      maximumFractionDigits, ...(definition?.format === 'percentage' && { style: 'percent' as const }),
    });
    return [{ key, label, text: formatted + (definition?.unit ? ' ' + definition.unit : '') }];
  });
}

export function harborVerifierArchive(item: BenchmarkCaseResult) {
  if (!item.evaluation?.evaluationId) return undefined;
  return item.evidenceArtifacts.find(artifact => artifact.name === 'verifier.zip') ??
    item.evidenceArtifacts.find(artifact => artifact.kind === 'verifier' && artifact.mediaType === 'application/zip');
}
