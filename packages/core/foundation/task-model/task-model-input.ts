import { ApplicationError } from '../common/errors/runtime';
import type { ErrorCategory } from '../common/errors/error-code';
import type { ModelProtocolPath, TaskModelRequest, TaskModelStart } from './task-model-service';

export function taskModelError(code: string, category: ErrorCategory, safeMessage: string) {
  return new ApplicationError({ code, category, safeMessage, retryable: false });
}

export function invalidTaskModelInput() {
  return taskModelError('TASK_MODEL_INVALID_INPUT', 'invalid-input', 'Provide a valid task model request.');
}

export function modelRequestObject(input: unknown): Record<string, unknown> {
  if (typeof input !== 'object' || input === null || Array.isArray(input)) throw invalidTaskModelInput();
  return input as Record<string, unknown>;
}

export function parseTaskModelStart(input: unknown): TaskModelStart {
  const data = modelRequestObject(input);
  const { query, label, model } = data;
  if (Object.keys(data).some(field => field !== 'query' && field !== 'label' && field !== 'model') ||
      (query !== undefined && (typeof query !== 'string' || query.length > 8192)) ||
      (label !== undefined && (typeof label !== 'string' || label.length > 256)) ||
      (model !== undefined && (typeof model !== 'string' || !model.trim() || model.length > 256))) throw invalidTaskModelInput();
  return { query, label, model };
}

export function modelProtocolPath(path: string): ModelProtocolPath | undefined {
  return path === 'v1/chat/completions' || path === 'v1/messages' ? path : undefined;
}

export function parseOfflineModelRequest(input: unknown): TaskModelRequest {
  const payload = modelRequestObject(input);
  const { messages, model, stream, max_tokens, temperature, top_p, tools, stream_options } = payload;
  if (!Array.isArray(messages) ||
      (model !== undefined && (typeof model !== 'string' || !model.trim())) ||
      (stream !== undefined && typeof stream !== 'boolean') ||
      (max_tokens !== undefined && (typeof max_tokens !== 'number' || !Number.isSafeInteger(max_tokens) || max_tokens < 1)) ||
      [temperature, top_p].some(value => value !== undefined && (typeof value !== 'number' || !Number.isFinite(value))) ||
      (tools !== undefined && !Array.isArray(tools))) throw invalidTaskModelInput();
  for (const message of messages) {
    const { role } = modelRequestObject(message);
    if (typeof role !== 'string' || !role.trim()) throw invalidTaskModelInput();
  }
  for (const tool of tools ?? []) modelRequestObject(tool);
  let messageBytes: number;
  try { messageBytes = Buffer.byteLength(JSON.stringify(messages)); } catch { throw invalidTaskModelInput(); }
  const includeUsage = stream_options === undefined ? false : modelRequestObject(stream_options).include_usage === true;
  return { payload, model, stream: stream === true, includeUsage, maxTokens: max_tokens, inputTokens: Math.ceil(messageBytes / 4) };
}
