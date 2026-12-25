import { setTimeout as delay } from 'node:timers/promises';
import { ApplicationError } from '../../foundation/common/errors/runtime';
import type { WorkspaceContext } from '../../foundation/common/context/call-context';
import type { Evaluator, EvaluatorInput, EvaluatorRunSettings, EvaluationEvidenceReader } from '../interfaces/evaluation-service';
import type { ExperimentPlan } from '../interfaces/experiment-service';

function evaluatorFailure(error: unknown, timedOut: boolean, invalidJson: boolean) {
  if (timedOut) return { code: 'EXPERIMENT_EVALUATOR_TIMEOUT', message: 'The evaluator exceeded its time limit.' };
  if (error instanceof ApplicationError) return { code: error.definition.code, message: error.definition.safeMessage };
  if (invalidJson) return { code: 'EXPERIMENT_JUDGE_OUTPUT_INVALID_JSON', message: 'The evaluator model returned invalid JSON or an unexpected structure.' };
  return { code: 'EXPERIMENT_EVALUATOR_FAILED', message: 'The evaluator could not finish scoring.' };
}

export async function evaluateWithSettings(context: WorkspaceContext, evaluator: Evaluator, input: EvaluatorInput,
  reader: EvaluationEvidenceReader, settings?: EvaluatorRunSettings, defaults?: ExperimentPlan['evaluatorDefaults']) {
  const ordinary = input.source === 'ordinary_experiment';
  const modelEvaluator = evaluator.usesModel || evaluator.source === 'custom';
  const matching = settings?.matching;
  const attemptSettings = {
    ...(ordinary && modelEvaluator && { timeoutSeconds: 300, maxRetries: 2 }),
    ...(modelEvaluator && defaults),
    ...settings,
  };
  const useAttemptPolicy = !(ordinary && evaluator.usesModel === false) &&
    (attemptSettings.timeoutSeconds !== undefined || attemptSettings.maxRetries !== undefined ||
      Boolean(settings && !matching));
  if (!ordinary && !useAttemptPolicy) {
    return evaluator.evaluate(context, matching ? { ...input, matching } : input, reader);
  }
  const maxRetries = useAttemptPolicy ? attemptSettings.maxRetries ?? 0 : 0;
  let repairPrompt: string | undefined;
  for (let attempt = 0; ; attempt++) {
    context.signal?.throwIfAborted();
    const deadline = new AbortController();
    const timer = useAttemptPolicy ? setTimeout(() => deadline.abort(), (attemptSettings.timeoutSeconds ?? 120) * 1_000) : undefined;
    const scoringComplete = () => clearTimeout(timer);
    const timeout = deadline.signal;
    const signal = context.signal ? AbortSignal.any([context.signal, timeout]) : timeout;
    let rejectAbort: (reason: unknown) => void;
    const aborted = new Promise<never>((_, reject) => { rejectAbort = reject; });
    const onAbort = () => rejectAbort(signal.reason);
    signal.addEventListener('abort', onAbort, { once: true });
    try {
      const result = await Promise.race([aborted,
        useAttemptPolicy
          ? evaluator.evaluate({ ...context, signal }, { ...input, scoringComplete, retry: { repairPrompt }, matching }, reader)
          : evaluator.evaluate(context, matching ? { ...input, matching } : input, reader)]);
      signal.throwIfAborted();
      return useAttemptPolicy ? { ...result, evidence: { ...result.evidence, attempts: attempt + 1 } } : result;
    } catch (error) {
      context.signal?.throwIfAborted();
      const parseError = error instanceof Error && error.name === 'JudgeOutputParseError';
      if (parseError && 'repairPrompt' in error && typeof error.repairPrompt === 'string') repairPrompt = error.repairPrompt;
      const retryable = timeout.aborted || parseError || (error instanceof ApplicationError && error.definition.retryable);
      if (attempt >= maxRetries || !retryable) {
        const failure = evaluatorFailure(error, timeout.aborted, ordinary && parseError);
        return { caseId: input.caseId, evaluator: { key: evaluator.key, version: evaluator.version }, status: 'unscored' as const,
          reason: failure.message, failureCode: failure.code,
          evidence: { attempts: attempt + 1, ...(evaluator.source === 'custom' && { evaluatorName: evaluator.name }) } };
      }
      await delay(250 * 2 ** attempt, undefined, { signal: context.signal });
    } finally {
      clearTimeout(timer);
      signal.removeEventListener('abort', onAbort);
    }
  }
}
