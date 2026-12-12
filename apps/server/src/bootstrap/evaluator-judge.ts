import type { BuiltinJudgeRequest } from '../../../../extensions/evaluation/evaluators/judge';
import type { CallContext } from '../../../../packages/core/foundation/common/context/call-context';
import { ApplicationError } from '../../../../packages/core/foundation/common/errors/runtime';
import type { ModelConnection, ModelRequestForwarder } from '../../../../packages/core/foundation/model-config/model-configuration-service';

const defaultOutputTokens = 4096;

export async function forwardEvaluatorJudge(forwarder: ModelRequestForwarder, context: CallContext,
  config: Pick<ModelConnection, 'protocol' | 'model'> & { readonly id: string }, request: BuiltinJudgeRequest, user: string) {
  const anthropic = config.protocol === 'anthropic';
  const traceQuality = !anthropic && request.samplingProfile === 'trajectory-quality';
  const mimo = request.samplingProfile === 'canonical-trajectory' && /^mimo-v2\.5(?:-pro)?$/i.test(config.model.trim());
  const temperature = typeof request.modelOptions?.temperature === 'number' ? request.modelOptions.temperature : 0;
  const explicitLimit = request.modelOptions?.maxTokens;
  const validLimit = typeof explicitLimit === 'number' && Number.isSafeInteger(explicitLimit) && explicitLimit > 0
    ? explicitLimit : undefined;
  const preserveLimit = request.outputLimit === 'platform-default';
  const providerDefault = config.protocol === 'openai-compatible' && !preserveLimit && explicitLimit === undefined;
  const maxTokens = providerDefault ? undefined : preserveLimit
    ? Math.min(validLimit ?? defaultOutputTokens, defaultOutputTokens) : validLimit ?? defaultOutputTokens;
  const messages = [{ role: 'user', content: user }];
  const payload = anthropic
    ? { system: request.system, messages, temperature, max_tokens: maxTokens }
    : { messages: [{ role: 'system', content: request.system }, ...messages], temperature,
      ...(maxTokens !== undefined && { max_tokens: maxTokens }), ...(traceQuality && { stream: false }),
      seed: 42, ...(mimo ? { thinking: { type: 'disabled' } } : { top_p: 1 }) };

  let text = '';
  let finishReason: string | undefined;
  const reply = await forwarder.forwardRequest(context, config.id,
    anthropic ? 'v1/messages' : 'v1/chat/completions', {
      payload, inputTokens: Math.ceil((request.system.length + 2 + user.length) / 4), maxTokens,
      stream: false, includeUsage: false,
    }, async summary => { text = summary.text; finishReason = summary.finishReason; },
    providerDefault ? { useProviderDefaultOutputLimit: true } : { maxOutputTokens: maxTokens });

  if (!preserveLimit && (finishReason === 'length' || finishReason === 'max_tokens')) {
    throw new ApplicationError({ code: 'EXPERIMENT_JUDGE_OUTPUT_TRUNCATED', category: 'upstream-failure',
      safeMessage: 'The evaluator model reached its output limit before completing the response.', retryable: true });
  }
  if (reply.kind === 'json' && text.trim()) return text;
  throw new ApplicationError({ code: 'EXPERIMENT_JUDGE_RESPONSE_INVALID', category: 'upstream-failure',
    safeMessage: 'The configured evaluator model did not return text.', retryable: true });
}
