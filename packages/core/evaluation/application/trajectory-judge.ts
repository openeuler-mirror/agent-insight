import { ApplicationError } from '../../foundation/common/errors/runtime';
import type { WorkspaceContext } from '../../foundation/common/context/call-context';
import type { TrajectoryResult } from '../interfaces/trajectory-evaluation-service';
import { trajectoryError } from '../validation/trajectory-evaluation-input';
import type { JudgeScores } from '../interfaces/internal/trajectory-judge';
import type { EvaluatorInput, EvaluatorRegistry, EvaluatorResult, EvaluationValue } from '../interfaces/evaluation-service';
import type { ObservationSpan } from '../../observation/interfaces/trace-service';

export const trajectoryQuality = 'preset-agent-trace-quality';
export const taskCompletion = 'preset-agent-task-completion';

type JudgeOutcome = JudgeScores & {
  invalidPart?: { dimension: 'result' | 'trajectory'; error: ApplicationError };
};

export function customExecutionFailed(item: NonNullable<TrajectoryResult['customEvaluations']>[number]) {
  return item.executionFailed ?? (item.score === null && Boolean(item.errorCode) &&
    !['EXPERIMENT_CUSTOM_DATASET_INPUT_MISMATCH', 'TRAJECTORY_REFERENCE_NOT_FOUND'].includes(item.errorCode!));
}

export function canRetryTrajectoryCase(evaluators: readonly string[], row: TrajectoryResult) {
  return row.status === 'failed' || row.status === 'cancelled' || (
    row.status === 'done' && (row.customEvaluations?.some(customExecutionFailed) ||
      (evaluators.includes(taskCompletion) && evaluators.includes(trajectoryQuality) &&
       (row.resultEvaluationScore == null) !== (row.trajectoryScore == null)))
  );
}

export async function evaluateCapturedPreset(context: WorkspaceContext, registry: EvaluatorRegistry, key: string,
  input: EvaluatorInput, spans: readonly ObservationSpan[]): Promise<EvaluatorResult> {
  const evaluator = registry.get({ key, version: '1.0.0' });
  if (!evaluator) throw trajectoryError('TRAJECTORY_MODEL_REQUIRED', 'unavailable', '未配置预置评估器。');
  return evaluator.evaluate(context, input, { async read() {
    return { items: spans as unknown as readonly EvaluationValue[] };
  } });
}

export async function evaluateNativeTrajectory(context: WorkspaceContext, keys: readonly string[], input: EvaluatorInput,
  spans: readonly ObservationSpan[], registry: EvaluatorRegistry, retainPartial: boolean, prepared?: readonly EvaluatorResult[]): Promise<JudgeOutcome> {
  const result: JudgeOutcome = {};
  const byEvaluator: Record<string, unknown> = {};
  let resultEvaluation: EvaluatorResult['rawAnalysis'];
  const summaries: string[] = [];
  let completed = 0;
  for (const key of keys) {
    try {
      const row = prepared ? prepared.find(entry => entry.evaluator.key === key) : await evaluateCapturedPreset(context, registry, key, input, spans);
      if (!row || row.status === 'unscored' && row.failureCode) throw new Error('Invalid verifier result');
      if (row.status !== 'scored') throw trajectoryError('TRAJECTORY_EVIDENCE_REQUIRED', 'invalid-content', row.reason);
      const evidence = row.evidence ?? {};
      byEvaluator[key] = evidence;
      if (typeof evidence.summary === 'string') summaries.push(evidence.summary);
      if (key === taskCompletion) {
        resultEvaluation = row.rawAnalysis;
        Object.assign(result, { resultEvaluationScore: row.score / 100 });
      } else {
        const dims = evidence.dimensionScores as Record<string, number | null> | undefined;
        Object.assign(result, { trajectoryScore: row.score / 100,
          dimensionScores: Object.fromEntries(Object.entries(dims ?? {}).filter(([,v]) => typeof v === 'number')),
          deviationSteps: evidence.deviationSteps, rootCauseStep: evidence.rootCauseStep });
      }
      completed++;
    } catch (error) {
      context.signal?.throwIfAborted();
      const failure = error instanceof ApplicationError ? error :
        trajectoryError('TRAJECTORY_INVALID_JUDGE_RESULT', 'upstream-failure', '预置评估器未返回有效结果。');
      if (!retainPartial || keys.length === 1 || result.invalidPart) throw failure;
      result.invalidPart = { dimension: key === taskCompletion ? 'result' : 'trajectory', error: failure };
    }
  }
  if (!completed && result.invalidPart) throw result.invalidPart.error;
  return { ...result, reasonText: summaries.join('\n'), rawAnalysis: { evaluators: byEvaluator, ...(resultEvaluation && { resultEvaluation }) } };
}
