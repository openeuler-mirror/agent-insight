import { ApplicationError } from '../../common/errors/runtime';
import { checkModelFinish, modelConfigError, modelOutputLimit } from '../model-configuration-input';
import type {
  ModelCompletionOptions, ModelConnection, ModelForwardOptions, ModelForwardRequest, ModelProtocolPath, ModelProxySummary,
} from '../model-configuration-service';
import { forwardModelRequest, reportedTokens, upstreamHttpError } from './model-proxy-forward';
import { createPinnedModelTransport, type ModelTransport } from './model-outbound-transport';
import type { ModelTarget } from '../model-outbound-policy';

const builtInUrls: Record<string, string> = {
  openai: 'https://api.openai.com/v1',
  anthropic: 'https://api.anthropic.com/v1',
  'deepseek-official': 'https://api.deepseek.com',
  siliconflow: 'https://api.siliconflow.cn/v1',
};

function modelDeadline(timeoutMs: number, caller?: AbortSignal) {
  const deadline = new AbortController();
  // Keep the timeout's controller alive while a composed request is pending.
  const timeout = new DOMException('Model request timed out.', 'TimeoutError');
  const timer = setTimeout(() => deadline.abort(timeout), timeoutMs);
  timer.unref();
  const signal = caller ? AbortSignal.any([caller, deadline.signal]) : deadline.signal;
  return {
    signal,
    timedOut: () => signal.reason === timeout,
    clear: () => clearTimeout(timer),
  };
}

export function createModelConnectionProbe(transport: ModelTransport = createPinnedModelTransport()) {
  function target(config: ModelConnection) {
    const fallback = Object.hasOwn(builtInUrls, config.provider) ? builtInUrls[config.provider] : undefined;
    const base = config.baseUrl ?? fallback;
    if (!base || !URL.canParse(base)) throw modelConfigError('MODEL_CONFIGURATION_TARGET_REQUIRED', 'invalid-input', 'A model service URL is required.');
    const url = new URL(base);
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) {
      throw modelConfigError('MODEL_CONFIGURATION_INVALID', 'invalid-input',
        'Enter an HTTP or HTTPS model service URL without credentials, query parameters or a fragment.');
    }
    const endpoint = config.protocol === 'anthropic' ? '/messages' : '/chat/completions';
    const prefix = url.pathname.replace(/\/+$/, '');
    url.pathname = prefix.endsWith(endpoint) ? prefix : prefix + endpoint;
    return url;
  }

  function request(config: ModelConnection, target: ModelTarget, body: string, signal: AbortSignal) {
    const anthropic = config.protocol === 'anthropic';
    const headers = new Headers({ 'Content-Type': 'application/json' });
    if (anthropic) headers.set('anthropic-version', '2023-06-01');
    if (config.apiKey) headers.set(anthropic ? 'x-api-key' : 'authorization', anthropic ? config.apiKey : 'Bearer ' + config.apiKey);
    for (const [header, value] of Object.entries(config.headers ?? {})) headers.set(header, value);
    return transport(target.url, { method: 'POST', headers, redirect: 'error', signal, body }, target);
  }

  async function invoke(config: ModelConnection, authorized: ModelTarget, payload: Record<string, unknown>, signal?: AbortSignal) {
    const deadline = modelDeadline(config.testTimeoutMs, signal);
    try {
      const response = await request(config, authorized, JSON.stringify({ model: config.model, ...payload }), deadline.signal);
      if (!response.ok || !response.body) {
        await response.body?.cancel();
        throw upstreamHttpError(response.status);
      }
      const reader = response.body.getReader();
      const chunks: Uint8Array[] = [];
      let total = 0;
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        total += value.byteLength;
        if (total > 512 * 1024) {
          await reader.cancel();
          throw modelConfigError('MODEL_COMPLETION_INVALID_RESPONSE', 'upstream-failure', 'The model response exceeded the allowed response size.');
        }
        chunks.push(value);
      }
      return JSON.parse(Buffer.concat(chunks).toString('utf8'));
    } catch (failure) {
      if (deadline.timedOut()) throw deadline.signal.reason;
      throw failure;
    } finally {
      deadline.clear();
    }
  }

  return {
    target,
    async forward(config: ModelConnection, path: ModelProtocolPath, input: ModelForwardRequest, signal?: AbortSignal,
      onComplete?: (summary: ModelProxySummary) => Promise<void>, options?: ModelForwardOptions, authorized?: ModelTarget) {
      const url = authorized?.url ?? target(config);
      const requestTarget = authorized ?? { url, addresses: [] };
      const timeoutMs = options?.timeoutMs ?? 120_000;
      if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 300_000) throw modelConfigError(
        'MODEL_COMPLETION_OPTIONS_INVALID', 'invalid-input', 'Invalid model generation limits.');
      const deadline = modelDeadline(timeoutMs, signal);
      const forwardFailure = (error: unknown): never => {
        if (!signal?.aborted && deadline.timedOut()) throw modelConfigError(
          'MODEL_COMPLETION_TIMEOUT', 'upstream-failure', 'The model exceeded the task generation timeout.');
        throw error;
      };
      let stream = false;
      try {
        const reply = await forwardModelRequest(config, path, input, body => request(config, requestTarget, body, deadline.signal), onComplete, options);
        if (reply.kind !== 'stream') return reply;
        stream = true;
        return { ...reply, chunks: (async function* () {
          try {
            yield* reply.chunks;
          } catch (error) {
            forwardFailure(error);
          } finally {
            deadline.clear();
          }
        })() };
      } catch (error) {
        return forwardFailure(error);
      } finally {
        if (!stream) deadline.clear();
      }
    },
    async test(config: ModelConnection, signal?: AbortSignal, authorized?: ModelTarget) {
      const requestTarget = authorized ?? { url: target(config), addresses: [] };
      const begin = performance.now();
      try {
        const data = await invoke(config, requestTarget, { messages: [{ role: 'user', content: 'Reply OK.' }], max_tokens: modelOutputLimit(config, 24) }, signal);
        if (config.protocol === 'anthropic' ? !Array.isArray(data?.content) || !data.content.length : !data?.choices?.[0]?.message) {
          throw new Error('Unrecognized model reply');
        }
      } catch (failure) {
        if (!signal?.aborted && failure instanceof DOMException && failure.name === 'TimeoutError') {
          throw modelConfigError('MODEL_CONNECTION_TIMEOUT', 'upstream-failure', 'The configured model exceeded the connection test timeout.');
        }
        throw modelConfigError('MODEL_CONNECTION_FAILED', 'upstream-failure', 'The configured model did not return a valid response.');
      }
      return { success: true as const, elapsedMs: Math.round(performance.now() - begin), timeoutMs: config.testTimeoutMs };
    },
    async complete(config: ModelConnection, prompt: string, signal?: AbortSignal, options: ModelCompletionOptions = {},
      authorized?: ModelTarget) {
      const url = authorized?.url ?? target(config);
      const requestTarget = authorized ?? { url, addresses: [] };
      const direct = options.preferDirectResponse && config.protocol === 'openai-compatible' &&
        config.provider === 'deepseek-official' && url.origin === builtInUrls['deepseek-official'] &&
        /^deepseek-(?:v4-(?:flash|pro)|flash)$/.test(config.model);
      const started = performance.now();
      const maxTokens = modelOutputLimit(config, options.maxOutputTokens);
      let reason: unknown;
      let usage: unknown;
      const report = (valid: boolean, failureCode?: string, transportCode?: string) => {
        const finishReason = typeof reason === 'string' && /^[a-zA-Z0-9_.-]{1,64}$/.test(reason) ? reason : undefined;
        options.onUsage?.({ model: config.model, maxOutputTokens: maxTokens, durationMs: Math.round(performance.now() - started),
          finishReason, ...(failureCode && { failureCode }), ...(transportCode && { transportCode }),
          ...reportedTokens(usage), result: finishReason === 'length' || finishReason === 'max_tokens'
            ? 'truncated' : valid ? 'completed' : 'failed' });
      };
      try {
        const timeoutMs = options.timeoutMs ?? 120_000;
        if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 300_000)
          throw modelConfigError('MODEL_COMPLETION_OPTIONS_INVALID', 'invalid-input', 'Invalid model generation limits.');
        const data = await invoke({ ...config, testTimeoutMs: timeoutMs }, requestTarget,
          { messages: [...(options.system && config.protocol !== 'anthropic' ? [{ role: 'system', content: options.system }] : []),
              { role: 'user', content: prompt }], max_tokens: maxTokens,
            ...(options.system && config.protocol === 'anthropic' && { system: options.system }),
            ...(direct && { thinking: { type: 'disabled' } }),
            ...(options.json && config.protocol === 'openai-compatible' && { response_format: { type: 'json_object' } }) }, signal);
        reason = data?.stop_reason ?? data?.choices?.[0]?.finish_reason;
        usage = data?.usage;
        checkModelFinish(reason, maxTokens, options.retryOnTruncation);
        if (config.protocol === 'anthropic') {
          if (data?.stop_reason !== 'end_turn' || !Array.isArray(data.content)) {
            throw modelConfigError('MODEL_COMPLETION_INVALID_RESPONSE', 'upstream-failure', 'The model did not return a complete message.');
          }
          const text = data.content.filter((item: { type?: string }) => item?.type === 'text')
            .map((item: { text?: string }) => item.text).join('');
          if (!text.trim()) throw modelConfigError('MODEL_COMPLETION_EMPTY_RESPONSE', 'upstream-failure', 'The model returned no text.');
          report(true);
          return text;
        }
        const choice = data?.choices?.[0];
        const content: unknown = choice?.message?.content;
        if (choice?.finish_reason !== 'stop' || typeof content !== 'string') {
          throw modelConfigError('MODEL_COMPLETION_INVALID_RESPONSE', 'upstream-failure', 'The model did not return a complete message.');
        }
        if (!content.trim()) throw modelConfigError('MODEL_COMPLETION_EMPTY_RESPONSE', 'upstream-failure', 'The model returned no text.');
        report(true);
        return content;
      } catch (error) {
        if (signal?.aborted) { report(false); throw error; }
        const transportCause = error instanceof TypeError && error.cause && typeof error.cause === 'object' && 'code' in error.cause
          ? error.cause.code : undefined;
        const transportCode = typeof transportCause === 'string' && /^[A-Z0-9_]{1,64}$/.test(transportCause) ? transportCause : undefined;
        const failure = error instanceof ApplicationError ? error :
          error instanceof DOMException && error.name === 'TimeoutError'
            ? modelConfigError('MODEL_COMPLETION_TIMEOUT', 'upstream-failure', 'The model exceeded the task generation timeout.', true)
            : error instanceof SyntaxError
              ? modelConfigError('MODEL_COMPLETION_INVALID_RESPONSE', 'upstream-failure', 'The model service returned invalid JSON.')
              : error instanceof TypeError
                ? modelConfigError('MODEL_COMPLETION_TRANSPORT_ERROR', 'upstream-failure', 'The connection to the model service failed.', true)
                : modelConfigError('MODEL_COMPLETION_FAILED', 'upstream-failure', 'The configured model did not return a complete text response.');
        report(false, failure.definition.code, transportCode);
        throw failure;
      }
    },
  };
}
