import { ApplicationError } from '../common/errors/runtime';
import type { ErrorCategory } from '../common/errors/error-code';
import type { ModelConnection, ModelForwardRequest, ModelPrice, ModelSettingsChange } from './model-configuration-service';

export const defaultModelRequestBytes = 256 * 1024;
export const diagnosticModelRequestBytes = 2 * 1024 * 1024;

/** Diagnosis and experiment judging carry accumulated evidence, so they keep the documented larger bound. */
export function modelRequestByteLimit(operation?: string) {
  return operation === 'diagnosis' || operation === 'experiment-judge'
    ? diagnosticModelRequestBytes : defaultModelRequestBytes;
}

export function modelConfigError(code: string, category: ErrorCategory, safeMessage: string, retryable = false) {
  return new ApplicationError({ code, category, safeMessage, retryable });
}

export function validOutputLimit(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 1 && value <= 32_768;
}

type OutputLimitConfig = Pick<ModelConnection, 'provider' | 'protocol' | 'maxTokens'>;
export function modelOutputLimit(config: OutputLimitConfig, requested: number): number;
export function modelOutputLimit(config: OutputLimitConfig, requested?: number): number | undefined;
export function modelOutputLimit(config: OutputLimitConfig, requested?: number) {
  const ceiling = config.provider === 'custom' ? config.maxTokens : undefined;
  if ((requested !== undefined && !validOutputLimit(requested)) || (ceiling !== undefined && !validOutputLimit(ceiling))) {
    throw modelConfigError('MODEL_COMPLETION_OPTIONS_INVALID', 'invalid-input', 'Invalid model generation limits.');
  }
  if (ceiling !== undefined) return requested === undefined ? ceiling : Math.min(ceiling, requested);
  return requested ?? (config.protocol === 'anthropic' ? 16_384 : undefined);
}

export function checkModelFinish(reason: unknown, limit: number | undefined, retryable = false) {
  if (reason === 'length' || reason === 'max_tokens') {
    throw modelConfigError('MODEL_COMPLETION_TRUNCATED', 'upstream-failure',
      limit === undefined ? 'The model response reached the provider output limit before completion.' :
        `The model stopped before completing its response. The requested output limit was ${limit} tokens.`, retryable);
  }
}

function invalid(): never {
  throw modelConfigError('MODEL_CONFIGURATION_INVALID', 'invalid-input', 'Invalid model configuration input.');
}

function record(input: unknown, keys?: readonly string[]): Record<string, unknown> {
  if (!input || typeof input !== 'object' || Array.isArray(input)) invalid();
  if (keys && Object.keys(input).some(key => !keys.includes(key))) invalid();
  return input as Record<string, unknown>;
}

function text(input: unknown, max: number) {
  if (typeof input !== 'string' || !input.trim() || input.length > max || /[\x00-\x1f\x7f]/.test(input)) invalid();
  return input.trim();
}

function optionalKey(value: unknown) {
  return value === null || value === undefined ? value : text(value, 16_384);
}

function modelConnection(input: unknown, allowName: boolean): ModelConnection {
  // Older clients still send maxOutputTokens on connection tests and saves. Discard it during parsing.
  const fields = ['baseUrl', 'provider', 'model', 'protocol', 'testTimeoutMs', 'maxTokens', 'maxOutputTokens', 'apiKey', 'headers'];
  const data = record(input, allowName ? [...fields, 'name'] : fields);
  const { protocol, testTimeoutMs } = data;
  if (protocol !== 'openai-compatible' && protocol !== 'anthropic') invalid();
  if (typeof testTimeoutMs !== 'number' || !Number.isInteger(testTimeoutMs) || testTimeoutMs < 10_000 || testTimeoutMs > 300_000) invalid();
  const config: ModelConnection = { provider: text(data.provider, 120), model: text(data.model, 200), protocol, testTimeoutMs };
  if (data.maxTokens !== undefined) {
    if (config.provider !== 'custom' || !validOutputLimit(data.maxTokens)) invalid();
    config.maxTokens = data.maxTokens;
  }
  if (data.baseUrl !== undefined) {
    const inputUrl = text(data.baseUrl, 2000);
    if (!URL.canParse(inputUrl)) invalid();
    const url = new URL(inputUrl);
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.hash) invalid();
    config.baseUrl = url.toString();
  }
  if (data.apiKey !== undefined) config.apiKey = optionalKey(data.apiKey);
  if (data.headers !== undefined) {
    if (data.headers === null) config.headers = null;
    else {
      const names = new Set<string>();
      config.headers = Object.fromEntries(Object.entries(record(data.headers)).map(([key, value]) => {
        const normalized = key.toLowerCase();
        if (!/^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/.test(key) || names.has(normalized) ||
            ['__proto__', 'constructor', 'prototype', 'host', 'content-length', 'connection', 'transfer-encoding'].includes(normalized)) invalid();
        names.add(normalized);
        return [key, text(value, 16_384)];
      }));
    }
  }
  return config;
}

export function parseModelSettingsChange(input: unknown): ModelSettingsChange {
  const { action } = record(input);
  if (action === 'saveModel') {
    const { config, configId } = record(input, ['action', 'config', 'configId']);
    return {
      action, configId: configId === undefined ? undefined : text(configId, 200),
      config: { ...modelConnection(config, true), name: text(record(config).name, 120) },
    };
  }
  if (action === 'deleteModel' || action === 'activateModel') {
    return { action, configId: text(record(input, ['action', 'configId']).configId, 200) };
  }
  if (action === 'setSearch') {
    const { provider, apiKey } = record(input, ['action', 'provider', 'apiKey']);
    if (provider !== 'tavily' && provider !== 'none') invalid();
    return { action, provider, apiKey: optionalKey(apiKey) };
  }
  return invalid();
}

export function parseConnectionTest(input: unknown) {
  const { configId, config } = record(input, ['configId', 'config']);
  if (configId === undefined && config === undefined) invalid();
  return {
    configId: configId === undefined ? undefined : text(configId, 200),
    config: config === undefined ? undefined : modelConnection(config, false),
  };
}

function nonNegative(value: unknown) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) invalid();
  return value;
}

export function parseModelPrices(input: unknown): ModelPrice[] {
  const custom = record(record(input, ['custom']).custom);
  const usedKeys = new Set<string>();
  return Object.entries(custom).map(([name, raw]) => {
    const key = text(name, 200);
    if (usedKeys.has(key.toLowerCase())) invalid();
    usedKeys.add(key.toLowerCase());
    const { inputTokenPrice, outputTokenPrice, cacheReadInputTokenPrice = null,
      cacheCreationInputTokenPrice = null, contextWindow = null } = record(raw,
      ['inputTokenPrice', 'outputTokenPrice', 'cacheReadInputTokenPrice', 'cacheCreationInputTokenPrice', 'contextWindow']);
    if (contextWindow !== null && (!Number.isSafeInteger(contextWindow) || nonNegative(contextWindow) < 1)) invalid();
    return {
      key, inputTokenPrice: nonNegative(inputTokenPrice), outputTokenPrice: nonNegative(outputTokenPrice),
      cacheReadInputTokenPrice: cacheReadInputTokenPrice === null ? null : nonNegative(cacheReadInputTokenPrice),
      cacheCreationInputTokenPrice: cacheCreationInputTokenPrice === null ? null : nonNegative(cacheCreationInputTokenPrice),
      contextWindow: contextWindow === null ? null : Number(contextWindow),
    };
  });
}

export function registryBaseUrl(value?: string): string | undefined {
  if (!value || !URL.canParse(value)) return undefined;
  const url = new URL(value);
  if ((url.protocol === 'http:' || url.protocol === 'https:') && !url.username && !url.password && !url.search && !url.hash) {
    return url.toString();
  }
  return undefined;
}

function invalidModelRequest() {
  return modelConfigError('MODEL_PROXY_REQUEST_INVALID', 'invalid-input', 'Provide a valid model request.');
}

function modelRequestObject(input: unknown): Record<string, unknown> {
  if (typeof input !== 'object' || input === null || Array.isArray(input)) throw invalidModelRequest();
  return input as Record<string, unknown>;
}

export function parseModelForwardRequest(input: unknown): ModelForwardRequest {
  const payload = modelRequestObject(input);
  const { messages, model, stream, max_tokens, temperature, top_p, tools, stream_options } = payload;
  if (!Array.isArray(messages) ||
      (model !== undefined && (typeof model !== 'string' || !model.trim())) ||
      (stream !== undefined && typeof stream !== 'boolean') ||
      (max_tokens !== undefined && (typeof max_tokens !== 'number' || !Number.isSafeInteger(max_tokens) || max_tokens < 1)) ||
      [temperature, top_p].some(value => value !== undefined && (typeof value !== 'number' || !Number.isFinite(value))) ||
      (tools !== undefined && !Array.isArray(tools))) throw invalidModelRequest();
  for (const message of messages) {
    const { role } = modelRequestObject(message);
    if (typeof role !== 'string' || !role.trim()) throw invalidModelRequest();
  }
  for (const tool of tools ?? []) modelRequestObject(tool);
  let messageBytes: number;
  try { messageBytes = Buffer.byteLength(JSON.stringify(messages)); } catch { throw invalidModelRequest(); }
  const includeUsage = stream_options === undefined ? false : modelRequestObject(stream_options).include_usage === true;
  return { payload, model, stream: stream === true, includeUsage, maxTokens: max_tokens, inputTokens: Math.ceil(messageBytes / 4) };
}
