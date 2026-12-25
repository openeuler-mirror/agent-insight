import { ApplicationError } from '../../foundation/common/errors/runtime';
import { redactStaticCredentials } from './workbench-static-check';
import type { BuiltinEvaluatorJudge, BuiltinJudgeCall } from '../interfaces/evaluator-judge';
import type { EvaluatorJudgeDependencies } from '../interfaces/internal/evaluator-judge';

const rasOutputLimit = 4096;

function traceText(text: string, limit: number) {
  if (typeof text !== 'string') return '';
  const safe = redactStaticCredentials(text.slice(0, limit + 256))
    .replace(/\bBearer\s+[\w.+/=-]+/gi, 'Bearer [REDACTED_CREDENTIAL]')
    .replace(/(\b(?:api[_-]?key|password|access[_-]?token|secret[_-]?key|auth[_-]?token)\b["']?\s*[:=]\s*["']?)[^\s"',}]+/gi, '$1[REDACTED_CREDENTIAL]');
  return safe.length > limit || text.length > limit + 256 ? safe.slice(0, limit) + '…' : safe;
}

export function createEvaluatorJudge({ resolveModel, runAgent, runWorkspace }: EvaluatorJudgeDependencies): BuiltinEvaluatorJudge {
  return async (context, request, onCall) => {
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
      const maxOutputTokens = preserveLimit ? Math.min(validLimit ?? rasOutputLimit, rasOutputLimit) : validLimit;
      let usage: BuiltinJudgeCall['usage'];
      let reply: Awaited<ReturnType<typeof model>> | undefined;
      try {
        reply = await model(scoped, { system: request.system, user, temperature, maxOutputTokens,
          operation: 'experiment-judge', taskId: scoped.requestId,
          seed: 42, topP: 1, preferNonReasoning: request.samplingProfile === 'canonical-trajectory',
          includeStreamFlag: request.samplingProfile === 'trajectory-quality',
          onUsage: value => { usage = value; } });
      } finally {
        if (onCall) {
          const title = request.sessionTitle;
          const stage = typeof title === 'string' && /^[a-z0-9_-]{1,100}$/i.test(title) ? title.replace(/^exp-judge-/, '') : undefined;
          // Keep the request text only. Never persist attached files, model credentials or upstream errors.
          onCall({ stage, system: traceText(request.system, 4000), user: traceText(request.user, 8000),
            output: reply?.text && traceText(reply.text, 8000), usage });
        }
      }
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
