import type { BenchmarkCaseResult, BenchmarkCaseState } from './api/benchmark';
import type { EvaluatorDescriptor, ExperimentResult } from './api/evaluation';
import { experimentScoreValues } from './experiment-score';

const progressStage: Record<BenchmarkCaseState, number | null> = {
  pending: 0, dispatching: 0, dispatch_unknown: 0, dispatch_failed: 0, blocked: 1,
  running_agent: 2, execution_failed: 2, collecting: 3, uploading: 3, cleaning: 4,
  submitted: 5, submission_invalid: 5, evaluation_failed: 5, evaluated: 6, cancelled: null,
};
const progressStages = ['schedule', 'prepare', 'trial', 'upload', 'receive', 'verify', 'summarize'] as const;

export function harborCaseWaitingForStart(status: BenchmarkCaseState, trialStarted?: boolean) {
  return status === 'running_agent' && trialStarted !== true;
}

export function harborCaseProgressLabel(item: Pick<BenchmarkCaseResult, 'runStatus' | 'trialStarted' | 'scoringStartedAt' | 'execution'>) {
  if (item.runStatus !== 'running_agent') return;
  if (item.execution.submissionSource !== 'imported' && item.scoringStartedAt !== undefined) return 'evaluation.harborReport.scoring';
  return item.trialStarted === true ? 'evaluation.harborReport.trialRunning' : 'evaluation.harborReport.trialWaiting';
}

export function harborProgressSteps(status: BenchmarkCaseState, imported: boolean, cancelledFrom?: BenchmarkCaseState) {
  const current = progressStage[status === 'cancelled' ? cancelledFrom ?? 'pending' : status] ?? 0;
  return Array.from({ length: 7 }, (_, index) => {
    if (imported && index < 4) return 'skipped';
    if (index === current && status === 'cancelled') return 'cancelled';
    if (index > current && (status === 'cancelled' || harborCaseFailed(status))) return 'unreached';
    if (status === 'evaluated' || index < current) return 'completed';
    if (index === current && harborCaseFailed(status)) return 'failed';
    if (index === current) return 'running';
    return 'pending';
  });
}

type CaseProgressStep = {
  stage: typeof progressStages[number] | 'score';
  state: ReturnType<typeof harborProgressSteps>[number];
};

export function harborCaseProgress(item: Pick<BenchmarkCaseResult, 'runStatus' | 'trialStarted' | 'scoringStartedAt' | 'cancelledFrom' | 'execution' | 'evaluation'>) {
  const imported = item.execution.submissionSource === 'imported';
  const trackedScoring = !imported && item.scoringStartedAt !== undefined;
  const label = harborCaseProgressLabel(item);
  const scoring = label === 'evaluation.harborReport.scoring';
  const waiting = label === 'evaluation.harborReport.trialWaiting';
  const cancelledFrom = !trackedScoring && item.cancelledFrom && harborCaseWaitingForStart(item.cancelledFrom, item.trialStarted) ? 'pending' :
    item.cancelledFrom ?? (item.evaluation ? 'submitted' : item.trialStarted || trackedScoring ? 'running_agent' : 'pending');
  const steps = harborProgressSteps(waiting ? 'pending' : item.runStatus, imported, cancelledFrom).flatMap<CaseProgressStep>((state, index) => {
    const stage = progressStages[index];
    return stage === 'trial' && trackedScoring
      ? [{ stage, state: 'completed' }, { stage: 'score', state }]
      : [{ stage, state }];
  });
  return { label, waiting, scoring, trackedScoring, steps };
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

export function harborMetrics(item: BenchmarkCaseResult, locale: string, booleanLabels: { pass: string; fail: string; yes: string; no: string }) {
  const source = item.nativeMetrics;
  const raw = source && typeof source === 'object' && !Array.isArray(source) ? Object.entries(source) : [];
  const primary = item.primaryMetric;
  const metrics = raw.length || !primary ? raw : [[primary.key, primary.value]] as const;
  return metrics.flatMap(([key, value]) => {
    if (key === 'reward' && item.score !== null) return [];
    const definition = item.metricDefinitions?.[key];
    const label = typeof definition?.label === 'string' && definition.label.trim() ? definition.label : key;
    if (definition?.format === 'boolean' && value === definition.trueValue) return [{ key, label, text: definition.trueLabel || booleanLabels.pass }];
    if (definition?.format === 'boolean' && value === definition.falseValue) return [{ key, label, text: definition.falseLabel || booleanLabels.fail }];
    if (value == null || value === '') return [{ key, label, text: '—' }];
    if (typeof value === 'boolean') return [{ key, label, text: value ? booleanLabels.yes : booleanLabels.no }];
    if (typeof value === 'string') return [{ key, label, text: value }];
    if (typeof value !== 'number' || !Number.isFinite(value)) return [];
    const precision = definition?.precision;
    const digits = typeof precision === 'number' && Number.isInteger(precision) && precision >= 0 && precision <= 20
      ? precision : undefined;
    const scaled = value * (typeof definition?.scale === 'number' && Number.isFinite(definition.scale) ? definition.scale : 1);
    const formatted = scaled.toLocaleString(locale, { minimumFractionDigits: digits, maximumFractionDigits: digits ?? 2 });
    const suffix = definition?.format === 'percentage' ? '%' : '';
    return [{ key, label, text: formatted + suffix + (definition?.unit ?? '') }];
  });
}

export function harborVerifierArchive(item: BenchmarkCaseResult) {
  if (!item.evaluation?.evaluationId) return undefined;
  return item.evidenceArtifacts.find(artifact => artifact.name === 'verifier.zip') ??
    item.evidenceArtifacts.find(artifact => artifact.kind === 'verifier' && artifact.mediaType === 'application/zip');
}
