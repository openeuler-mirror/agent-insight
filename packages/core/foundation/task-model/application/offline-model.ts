import { randomUUID } from 'node:crypto';
import type { ModelProtocolPath, OfflineModelReply, OfflineModelRequest } from '../task-model-service';

const fixtureText = 'This is an offline model fixture response.';

function jsonEvent(event: string, data: object) {
  return { event, data: JSON.stringify(data) };
}

function chatCompletions(input: OfflineModelRequest, model: string, text: string, outputTokens: number, now: number): OfflineModelReply {
  const id = 'chatcmpl-mock-' + randomUUID();
  const created = Math.floor(now / 1000);
  const finishReason = text === fixtureText ? 'stop' : 'length';
  const totalTokens = input.inputTokens + outputTokens;
  const usage = { prompt_tokens: input.inputTokens, completion_tokens: outputTokens, total_tokens: totalTokens };
  if (!input.stream) {
    return { kind: 'json', totalTokens, body: {
      id, model, created, object: 'chat.completion',
      choices: [{ index: 0, message: { role: 'assistant', content: text }, finish_reason: finishReason }], usage,
    } };
  }
  const base = { id, model, created, object: 'chat.completion.chunk' };
  const choices = [
    { index: 0, delta: { role: 'assistant', content: '' }, finish_reason: null },
    { index: 0, delta: { content: text }, finish_reason: null },
    { index: 0, delta: {}, finish_reason: finishReason },
  ];
  const events = choices.map(choice => ({ data: JSON.stringify({ ...base, choices: [choice], ...(input.includeUsage && { usage: null }) }) }));
  if (input.includeUsage) events.push({ data: JSON.stringify({ ...base, choices: [], usage }) });
  events.push({ data: '[DONE]' });
  return { kind: 'sse', totalTokens, events };
}

function anthropicMessages(input: OfflineModelRequest, model: string, text: string, outputTokens: number): OfflineModelReply {
  const totalTokens = input.inputTokens + outputTokens;
  const stopReason = text === fixtureText ? 'end_turn' : 'max_tokens';
  const common = { id: 'msg_mock_' + randomUUID(), model, role: 'assistant', type: 'message' };
  const usage = { input_tokens: input.inputTokens, output_tokens: outputTokens };
  if (!input.stream) {
    return { kind: 'json', totalTokens, body: {
      ...common, stop_reason: stopReason, stop_sequence: null, content: [{ type: 'text', text }], usage,
    } };
  }
  return {
    kind: 'sse', totalTokens, events: [
      jsonEvent('message_start', { type: 'message_start', message: {
        ...common, content: [], stop_reason: null, stop_sequence: null, usage: { ...usage, output_tokens: 0 },
      } }),
      jsonEvent('content_block_start', { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } }),
      jsonEvent('content_block_delta', { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text } }),
      jsonEvent('content_block_stop', { type: 'content_block_stop', index: 0 }),
      jsonEvent('message_delta', { type: 'message_delta', delta: { stop_reason: stopReason, stop_sequence: null },
        usage: { output_tokens: outputTokens } }),
      jsonEvent('message_stop', { type: 'message_stop' }),
    ],
  };
}

export function buildOfflineModelReply(
  path: ModelProtocolPath, input: OfflineModelRequest, { now = Date.now(), defaultModel = 'agent-insight-mock' }: {
    now?: number; defaultModel?: string;
  } = {},
): OfflineModelReply {
  const model = input.model ?? defaultModel;
  const text = input.maxTokens === undefined ? fixtureText : fixtureText.slice(0, input.maxTokens * 4);
  const outputTokens = Math.ceil(text.length / 4);
  return path === 'v1/chat/completions' ? chatCompletions(input, model, text, outputTokens, now) :
    anthropicMessages(input, model, text, outputTokens);
}
