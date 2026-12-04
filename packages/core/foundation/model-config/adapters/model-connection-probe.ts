import { modelConfigError } from '../model-configuration-input';
import type { ModelConnection } from '../model-configuration-service';
import type { ModelProtocolPath, ModelProxySummary, TaskModelRequest } from '../../task-model/task-model-service';
import { forwardModelRequest } from './model-proxy-forward';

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

export function createModelConnectionProbe(allowedOrigins: readonly string[] = [], transport: typeof fetch = fetch) {
  const allowed = new Set([...Object.values(builtInUrls).map(value => new URL(value).origin), ...allowedOrigins.map(value => {
    const url = new URL(value);
    if (url.origin !== value || !['http:', 'https:'].includes(url.protocol)) throw new Error('Invalid PLATFORM_MODEL_ALLOWED_ORIGINS');
    return url.origin;
  })]);
  function target(config: ModelConnection) {
    const fallback = Object.hasOwn(builtInUrls, config.provider) ? builtInUrls[config.provider] : undefined;
    const base = config.baseUrl ?? fallback;
    if (!base || !URL.canParse(base)) throw modelConfigError('MODEL_CONFIGURATION_TARGET_REQUIRED', 'invalid-input', 'A model service URL is required.');
    const url = new URL(base);
    if (!allowed.has(url.origin) || url.username || url.password || url.search || url.hash) {
      throw modelConfigError('MODEL_CONNECTION_ORIGIN_DENIED', 'forbidden', 'This model service address is outside the configured origins.');
    }
    const endpoint = config.protocol === 'anthropic' ? '/messages' : '/chat/completions';
    const prefix = url.pathname.replace(/\/+$/, '');
    url.pathname = prefix.endsWith(endpoint) ? prefix : prefix + endpoint;
    return url;
  }

  function request(config: ModelConnection, url: URL, body: string, signal: AbortSignal) {
    const anthropic = config.protocol === 'anthropic';
    const headers = new Headers({ 'Content-Type': 'application/json' });
    if (anthropic) headers.set('anthropic-version', '2023-06-01');
    if (config.apiKey) headers.set(anthropic ? 'x-api-key' : 'authorization', anthropic ? config.apiKey : 'Bearer ' + config.apiKey);
    for (const [header, value] of Object.entries(config.headers ?? {})) headers.set(header, value);
    return transport(url, { method: 'POST', headers, redirect: 'error', signal, body });
  }

  async function invoke(config: ModelConnection, payload: Record<string, unknown>, signal?: AbortSignal) {
    const deadline = modelDeadline(config.testTimeoutMs, signal);
    try {
      const response = await request(config, target(config), JSON.stringify({ model: config.model, ...payload }), deadline.signal);
      if (!response.ok || !response.body) {
        await response.body?.cancel();
        throw new Error('Non-successful model reply');
      }
      const reader = response.body.getReader();
      const chunks: Uint8Array[] = [];
      let total = 0;
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        total += value.byteLength;
        if (total > 512 * 1024) { await reader.cancel(); throw new Error('Model response too large'); }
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
    async forward(config: ModelConnection, path: ModelProtocolPath, input: TaskModelRequest, signal?: AbortSignal,
      onComplete?: (summary: ModelProxySummary) => Promise<void>) {
      const url = target(config);
      const deadline = modelDeadline(Math.min(config.testTimeoutMs, 120_000), signal);
      let stream = false;
      try {
        const reply = await forwardModelRequest(config, path, input, body => request(config, url, body, deadline.signal), onComplete);
        if (reply.kind !== 'stream') return reply;
        stream = true;
        return { ...reply, chunks: (async function* () {
          try {
            yield* reply.chunks;
          } finally {
            deadline.clear();
          }
        })() };
      } finally {
        if (!stream) deadline.clear();
      }
    },
    async test(config: ModelConnection, signal?: AbortSignal) {
      target(config);
      const begin = performance.now();
      try {
        const data = await invoke(config, { messages: [{ role: 'user', content: 'Reply OK.' }], max_tokens: 24 }, signal);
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
    async complete(config: ModelConnection, prompt: string, signal?: AbortSignal) {
      target(config);
      try {
        const data = await invoke({ ...config, testTimeoutMs: Math.min(config.testTimeoutMs, 120_000) },
          { messages: [{ role: 'user', content: prompt }], max_tokens: 4_096 }, signal);
        if (config.protocol === 'anthropic') {
          if (data?.stop_reason !== 'end_turn' || !Array.isArray(data.content)) throw new Error('Incomplete model content');
          const text = data.content.filter((item: { type?: string }) => item?.type === 'text')
            .map((item: { text?: string }) => item.text).join('');
          if (!text.trim()) throw new Error('Empty model content');
          return text;
        }
        const choice = data?.choices?.[0];
        const content: unknown = choice?.message?.content;
        if (choice?.finish_reason !== 'stop' || typeof content !== 'string' || !content.trim()) throw new Error('Incomplete model content');
        return content;
      } catch (error) {
        if (signal?.aborted) throw error;
        throw modelConfigError('MODEL_COMPLETION_FAILED', 'upstream-failure', 'The configured model did not return a complete text response.');
      }
    },
  };
}
