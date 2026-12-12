import type { ModelConnection, ModelRequestForwarder, ModelTextForwarder } from '../model-configuration-service';

export function bindModelTextForwarder(forwarder: ModelRequestForwarder,
  config: Pick<ModelConnection, 'protocol' | 'model' | 'maxOutputTokens'> & { readonly id: string }): ModelTextForwarder {
  const forward: ModelTextForwarder = async (context, request) => {
    const anthropic = config.protocol === 'anthropic';
    const useDefault = !anthropic && request.useProviderDefaultOutputLimit;
    const maxTokens = useDefault ? undefined : request.maxOutputTokens;
    const messages = [{ role: 'user', content: request.user }];
    const mimo = request.preferNonReasoning && /^mimo-v2\.5(?:-pro)?$/i.test(config.model.trim());
    const payload = anthropic
      ? { system: request.system, messages, temperature: request.temperature, max_tokens: maxTokens }
      : { messages: [{ role: 'system', content: request.system }, ...messages], temperature: request.temperature,
        ...(maxTokens !== undefined && { max_tokens: maxTokens }), ...(request.includeStreamFlag && { stream: false }),
        seed: request.seed, ...(mimo ? { thinking: { type: 'disabled' } } : { top_p: request.topP }) };

    let text = '';
    let finishReason: string | undefined;
    const reply = await forwarder.forwardRequest(context, config.id,
      anthropic ? 'v1/messages' : 'v1/chat/completions', {
        payload, inputTokens: Math.ceil((request.system.length + 2 + request.user.length) / 4), maxTokens,
        stream: false, includeUsage: false,
      }, async summary => { text = summary.text; finishReason = summary.finishReason; },
      { operation: request.operation, taskId: request.taskId, attempt: request.attempt, onUsage: request.onUsage,
        ...(useDefault ? { useProviderDefaultOutputLimit: true } : { maxOutputTokens: maxTokens }) });
    return { text: reply.kind === 'json' ? text : '', finishReason };
  };
  return Object.assign(forward, { maxOutputTokens: config.maxOutputTokens });
}
