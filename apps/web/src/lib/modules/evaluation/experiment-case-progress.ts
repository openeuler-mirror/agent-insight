import type { ExperimentCaseFailure, ExperimentCaseRow, OrdinaryCaseExecution } from '../../api/modules/evaluation/experiment-management';
import type { ExperimentResult } from '../../api/modules/evaluation/evaluation';
import type { Translate } from '../../../i18n/messages';

type Stage = 'schedule' | OrdinaryCaseExecution['phase'];
type StepState = 'completed' | 'running' | 'waiting' | 'pending' | 'failed' | 'cancelled' | 'skipped' | 'unreached' | 'unknown';

export function evaluatorFailureMessage(t: Translate, code?: string, fallback?: string) {
  switch (code ?? (fallback && /^[A-Z][A-Z0-9_]+$/.test(fallback) ? fallback : undefined)) {
    case 'EXPERIMENT_SKILL_DISPATCH_FAILED': return t('evaluation.ordinaryCaseProgress.failure.dispatch');
    case 'DEVICE_SKILL_ISOLATION_UNAVAILABLE': return t('evaluation.ordinaryCaseProgress.failure.isolation');
    case 'EXPERIMENT_TEAM_EVIDENCE_UNAVAILABLE': return t('team.evidenceUnavailable');
    case 'DEVICE_JIUWEN_OUTPUT_TOO_LARGE': return t('evaluation.ordinaryCaseProgress.failure.jiuwenOutputTooLarge');
    case 'DEVICE_SKILL_NOT_VERIFIED': return t('evaluation.ordinaryCaseProgress.failure.skillLoad');
    case 'EXPERIMENT_DEVICE_TIMEOUT': return t('evaluation.ordinaryCaseProgress.failure.deviceTimeout');
    case 'EXPERIMENT_DEVICE_EXECUTION_FAILED': return t('evaluation.ordinaryCaseProgress.failure.deviceExecution');
    case 'EXPERIMENT_DEVICE_TARGET_UNAVAILABLE': return t('evaluation.ordinaryCaseProgress.failure.deviceUnavailable');
    case 'EXPERIMENT_EVALUATOR_TIMEOUT': return t('evaluation.ordinaryCaseProgress.failure.timeout');
    case 'MODEL_COMPLETION_TRUNCATED':
    case 'EXPERIMENT_JUDGE_OUTPUT_TRUNCATED': return t('evaluation.ordinaryCaseProgress.failure.truncated');
    case 'EXPERIMENT_JUDGE_OUTPUT_INVALID_JSON': return t('evaluation.ordinaryCaseProgress.failure.invalidJson');
    case 'EXPERIMENT_JUDGE_RESPONSE_INVALID': return t('evaluation.ordinaryCaseProgress.failure.empty');
    case 'MODEL_COMPLETION_TIMEOUT': return t('evaluation.ordinaryCaseProgress.failure.modelTimeout');
    case 'MODEL_COMPLETION_FAILED':
    case 'MODEL_COMPLETION_INVALID_RESPONSE': return t('evaluation.ordinaryCaseProgress.failure.modelResponse');
    case 'MODEL_COMPLETION_EMPTY_RESPONSE': return t('evaluation.ordinaryCaseProgress.failure.modelEmpty');
    case 'MODEL_COMPLETION_TRANSPORT_ERROR': return t('evaluation.ordinaryCaseProgress.failure.modelTransport');
    case 'EXPERIMENT_EVALUATOR_FAILED': return t('evaluation.ordinaryCaseProgress.failure.generic');
    default: return fallback;
  }
}

export function caseExecutionFailure(row: ExperimentCaseRow | undefined, results: readonly ExperimentResult[]): ExperimentCaseFailure | undefined {
  if (!row || row.state !== 'failed') return;
  const failure = row.failure ?? row.progress?.failure;
  if (failure) return failure;
  const unscored = results.find(result => result.status === 'unscored' && Boolean(result.failureCode))
    ?? results.find(result => result.status === 'unscored' && Boolean(result.reason));
  if (unscored?.status !== 'unscored') return;
  return {
    code: unscored.failureCode ?? (/^[A-Z][A-Z0-9_]+$/.test(unscored.reason) ? unscored.reason : 'EXECUTION_FAILED'),
    message: unscored.reason,
  };
}

export function ordinaryCaseTimeline(row: ExperimentCaseRow, results: readonly ExperimentResult[],
  existing: boolean, device: boolean) {
  const { progress, retry } = row;
  const state = retry && retry.state !== 'completed' ? retry.state : row.state;
  const terminal = state === 'completed' || state === 'cancelled' || state === 'failed';
  let savedResults = results;
  if (retry && retry.state !== 'completed') {
    const replacing = retry.evaluators;
    savedResults = existing && replacing ? results.filter(result =>
      !replacing.some(ref => ref.key === result.evaluator.key && ref.version === result.evaluator.version)) : [];
  }
  const finished = state === 'completed' && (savedResults.length > 0 || progress?.phase === 'result');
  const trace = existing ? row.traceId : progress?.traceId ?? (!retry || retry.state === 'completed' ? row.traceId : undefined);
  const stages: Stage[] = ['schedule', 'agent', ...(existing || device || progress?.phase === 'trace' ? ['trace' as const] : []), 'evaluation', 'result'];
  const current = progress ? stages.indexOf(progress.phase) : -1;
  const publishedFailure = terminal && progress?.phase === 'result' &&
    (progress.evaluators.some(item => item.state === 'failed') || state === 'failed');
  const steps = stages.map((stage, index): { stage: Stage; state: StepState } => {
    if (existing && index < stages.indexOf('evaluation')) return { stage, state: 'skipped' };
    if (publishedFailure && stage === 'evaluation') return { stage, state: 'failed' };
    if (publishedFailure && stage === 'result') return { stage, state: 'completed' };
    if (finished || (current >= 0 && index < current)) return { stage, state: 'completed' };
    if (index === current) {
      if (progress?.failed) return { stage, state: 'failed' };
      // The run can stop because another case failed. Only a recorded failure identifies this stage as failed.
      return { stage, state: terminal ? (state === 'cancelled' ? 'cancelled' : 'unknown') : 'running' };
    }
    if (current >= 0 || row.notStarted || state === 'queued') {
      if (state === 'queued' && stage === (existing ? 'evaluation' : 'schedule')) return { stage, state: 'waiting' };
      return { stage, state: terminal ? 'unreached' : 'pending' };
    }
    return { stage, state: 'unknown' };
  });
  return { state, terminal, steps, trace, savedResults };
}
