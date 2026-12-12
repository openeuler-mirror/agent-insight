import { ApplicationError } from '../../foundation/common/errors/runtime';
import type { BuiltinEvaluatorJudge } from '../interfaces/evaluator-judge';
import type { EvaluatorJudgeDependencies } from '../interfaces/internal/evaluator-judge';

const defaultOutputTokens = 4096;

export function createEvaluatorJudge({ resolveModel, runAgent, runWorkspace }: EvaluatorJudgeDependencies): BuiltinEvaluatorJudge {
  return async (context, request) => {
    const timeout = request.timeoutMs && AbortSignal.timeout(request.timeoutMs);
    const signal = timeout && context.signal ? AbortSignal.any([context.signal, timeout]) : timeout || context.signal;
    const scoped = { ...context, signal };
    const model = await resolveModel(scoped);
    if (request.evidenceFiles && runWorkspace) {
      return runWorkspace(scoped, { prompt: request.system + '\n\n' + request.user,
        files: request.evidenceFiles, timeoutMs: request.timeoutMs });
    }
    const user = request.evidenceFiles ? request.user + '\n' + JSON.stringify(request.evidenceFiles) : request.user;
    if (model) {
      const temperature = typeof request.modelOptions?.temperature === 'number' ? request.modelOptions.temperature : 0;
      const explicitLimit = request.modelOptions?.maxTokens;
      const validLimit = typeof explicitLimit === 'number' && Number.isSafeInteger(explicitLimit) && explicitLimit > 0
        ? explicitLimit : undefined;
      const preserveLimit = request.outputLimit === 'platform-default';
      const limit = model.maxOutputTokens ?? defaultOutputTokens;
      const requested = validLimit ?? limit;
      const maxOutputTokens = preserveLimit || model.maxOutputTokens !== undefined ? Math.min(requested, limit) : requested;
      const reply = await model(scoped, { system: request.system, user, temperature, maxOutputTokens,
        operation: 'experiment-judge', taskId: scoped.requestId,
        useProviderDefaultOutputLimit: !preserveLimit && explicitLimit === undefined && model.maxOutputTokens === undefined,
        seed: 42, topP: 1, preferNonReasoning: request.samplingProfile === 'canonical-trajectory',
        includeStreamFlag: request.samplingProfile === 'trajectory-quality' });
      if (!preserveLimit && (reply.finishReason === 'length' || reply.finishReason === 'max_tokens')) {
        throw new ApplicationError({ code: 'EXPERIMENT_JUDGE_OUTPUT_TRUNCATED', category: 'upstream-failure',
          safeMessage: 'The evaluator model reached its output limit before completing the response.', retryable: true });
      }
      if (reply.text.trim()) return reply.text;
      throw new ApplicationError({ code: 'EXPERIMENT_JUDGE_RESPONSE_INVALID', category: 'upstream-failure',
        safeMessage: 'The configured evaluator model did not return text.', retryable: true });
    }
    if (runAgent && !request.directOnly) return runAgent(scoped, request.system + '\n\n' + user, request.timeoutMs ?? 120_000);
    throw new ApplicationError({ code: 'EXPERIMENT_JUDGE_MODEL_UNAVAILABLE', category: 'unavailable',
      safeMessage: 'Configure a model before running this evaluator.', retryable: false });
  };
}
