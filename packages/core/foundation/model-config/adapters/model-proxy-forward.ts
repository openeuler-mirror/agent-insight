import { modelConfigError, modelOutputLimit, modelRequestByteLimit, validOutputLimit } from '../model-configuration-input';
import type {
  ModelConnection, ModelForwardOptions, ModelForwardRequest, ModelProtocolPath, ModelProxyReply, ModelProxySummary,
} from '../model-configuration-service';

type ObjectValue = Record<string, unknown>;
const object = (value: unknown): ObjectValue | undefined =>
  value && typeof value === 'object' && !Array.isArray(value) ? value as ObjectValue : undefined;
const maxResponseBytes = 4 * 1024 * 1024;
const failure = () => modelConfigError('MODEL_PROXY_UPSTREAM_FAILED', 'upstream-failure', 'The configured provider returned an invalid response.');
const invalid = () => modelConfigError('MODEL_PROXY_REQUEST_INVALID', 'invalid-input', 'The model request exceeds its permitted bounds.');

export function upstreamHttpError(status: number) {
  return modelConfigError('MODEL_UPSTREAM_HTTP_ERROR', 'upstream-failure', 'The model service returned HTTP ' + status + '.',
    status === 408 || status === 429 || status >= 500);
}

function payloadFor(config: ModelConnection, input: ModelForwardRequest, options: ModelForwardOptions = {}) {
  const { model: _model, max_tokens, max_completion_tokens, n, ...rest } = input.payload;
  const budget = options.maxOutputTokens;
  const requested = max_tokens !== undefined ? max_tokens : max_completion_tokens;
  if (n !== undefined && n !== 1 ||
      max_completion_tokens !== undefined && (max_tokens !== undefined || config.protocol === 'anthropic') ||
      requested !== undefined && (!validOutputLimit(requested) || budget !== undefined && requested > budget)) throw invalid();
  const chosenLimit = modelOutputLimit(config, requested ?? budget);
  const completionLimit = chosenLimit === undefined ? {} :
    max_completion_tokens === undefined ? { max_tokens: chosenLimit } : { max_completion_tokens: chosenLimit };
  const body = JSON.stringify({ ...rest, ...completionLimit, model: config.model });
  const limit = modelRequestByteLimit(options.operation);
  const bytes = Buffer.byteLength(body);
  if (bytes > limit) {
    throw modelConfigError('MODEL_PROXY_REQUEST_INVALID', 'invalid-input',
      `The model forwarding step rejected a ${bytes}-byte request because it exceeds the ${limit}-byte limit. Reduce the request size and retry.`);
  }
  return { body, maxOutputTokens: chosenLimit };
}

// Keep missing fields unknown. In particular, reasoning can be a subset of output.
export function reportedTokens(value: unknown) {
  const usage = object(value);
  const count = (n: unknown) => typeof n === 'number' && Number.isSafeInteger(n) && n >= 0 ? n : undefined;
  return {
    inputTokens: count(usage?.prompt_tokens ?? usage?.input_tokens),
    outputTokens: count(usage?.completion_tokens ?? usage?.output_tokens),
    reasoningTokens: count(object(usage?.completion_tokens_details)?.reasoning_tokens ?? usage?.reasoning_tokens),
    totalTokens: count(usage?.total_tokens),
  };
}

function counts(value: unknown, current: ModelProxySummary) {
  const usage = object(value);
  const number = (input: unknown, fallback: number) =>
    typeof input === 'number' && Number.isSafeInteger(input) && input >= 0 ? input : fallback;
  if (!usage) return;
  const { reasoningTokens } = reportedTokens(value);
  if (reasoningTokens !== undefined) current.reasoningTokens = reasoningTokens;
  current.inputTokens = number(usage.prompt_tokens ?? usage.input_tokens, current.inputTokens);
  current.outputTokens = number(usage.completion_tokens ?? usage.output_tokens, current.outputTokens);
  current.totalTokens = number(usage.total_tokens, current.inputTokens + current.outputTokens);
}

type Reported = ReturnType<typeof reportedTokens>;
function outputs(value: ObjectValue, summary: ModelProxySummary, reported: Partial<Reported>) {
  for (const usage of [value.usage, object(value.message)?.usage]) {
    if (!usage) continue;
    for (const [key, n] of Object.entries(reportedTokens(usage))) {
      if (n !== undefined) reported[key as keyof Reported] = n;
    }
  }
  counts(value.usage, summary);
  counts(object(value.message)?.usage, summary);
  const choices = Array.isArray(value.choices) ? value.choices : [];
  const choice = object(choices[0]);
  const finish = choice?.finish_reason ?? object(value.delta)?.stop_reason ?? value.stop_reason;
  if (typeof finish === 'string') summary.finishReason = finish;
  const message = object(choice?.message) ?? object(choice?.delta);
  const anthropic = Array.isArray(value.content) ? value.content.map(part => object(part)?.text)
    : [object(value.delta)?.text];
  const text = [message?.content, ...anthropic].filter((item): item is string => typeof item === 'string').join('');
  summary.text = (summary.text + text).slice(0, 65_536);
}

async function* chunks(body: ReadableStream<Uint8Array>) {
  const reader = body.getReader();
  let received = 0;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) return;
      received += value.byteLength;
      if (received > maxResponseBytes) throw failure();
      yield value;
    }
  } catch {
    throw failure();
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

function collectEvents(summary: ModelProxySummary, reported: Partial<Reported>) {
  const decoder = new TextDecoder();
  let pending = '';
  let ended = false;
  return {
    consume(chunk?: Uint8Array) {
      pending += decoder.decode(chunk, { stream: chunk !== undefined });
      const lines = pending.split(/\r?\n/);
      pending = lines.pop() ?? '';
      if (chunk === undefined && pending) lines.push(pending);
      for (const line of lines) {
        if (!line.startsWith('data:')) continue;
        const text = line.slice(5).trim();
        if (text === '[DONE]') {
          ended = true;
          continue;
        }
        let event: ObjectValue | undefined;
        try { event = object(JSON.parse(text)); } catch { throw failure(); }
        if (!event) throw failure();
        if (event.type === 'error' || event.error !== undefined) throw failure();
        ended ||= event.type === 'message_stop';
        outputs(event, summary, reported);
      }
    },
    finished: () => ended,
  };
}

export async function forwardModelRequest(config: ModelConnection, path: ModelProtocolPath, input: ModelForwardRequest,
  request: (body: string) => Promise<Response>, onComplete?: (summary: ModelProxySummary) => Promise<void>, options?: ModelForwardOptions): Promise<ModelProxyReply> {
  const nativePath = config.protocol === 'anthropic' ? 'v1/messages' : 'v1/chat/completions';
  if (path !== nativePath) throw modelConfigError('MODEL_PROXY_PROTOCOL_MISMATCH', 'invalid-input', 'The requested protocol does not match the configured provider.');
  const started = performance.now();
  const { body, maxOutputTokens } = payloadFor(config, input, options);
  let response: Response;
  try { response = await request(body); }
  catch {
    if (options?.reportHttpErrors) throw modelConfigError('MODEL_PROXY_UPSTREAM_FAILED', 'upstream-failure',
      'The configured provider could not be reached.', true);
    throw failure();
  }
  const mediaType = response.headers.get('content-type')?.split(';', 1)[0].toLowerCase();
  if (!response.ok && options?.reportHttpErrors) {
    await response.body?.cancel();
    throw upstreamHttpError(response.status);
  }
  if (!response.ok || !response.body || mediaType !== (input.stream ? 'text/event-stream' : 'application/json')) {
    await response.body?.cancel();
    throw failure();
  }
  const summary: ModelProxySummary = { text: '', inputTokens: 0, outputTokens: 0, totalTokens: 0 };
  const reported: Partial<Reported> = {};
  const done = async () => {
    const reason = summary.finishReason;
    options?.onUsage?.({ ...reported, model: config.model, durationMs: Math.round(performance.now() - started),
      maxOutputTokens,
      finishReason: reason && /^[a-zA-Z0-9_.-]{1,64}$/.test(reason) ? reason : undefined,
      result: reason === 'length' || reason === 'max_tokens' ? 'truncated' : 'completed' });
    await onComplete?.(summary);
  };
  if (input.stream) {
    const upstream = response.body;
    return { kind: 'stream', chunks: (async function* () {
      const events = collectEvents(summary, reported);
      for await (const chunk of chunks(upstream)) {
        events.consume(chunk);
        yield chunk;
      }
      events.consume();
      if (!events.finished()) throw failure();
      await done();
    })() };
  }
  const raw: Uint8Array[] = [];
  for await (const chunk of chunks(response.body)) raw.push(chunk);
  let json: ObjectValue | undefined;
  try { json = object(JSON.parse(Buffer.concat(raw).toString('utf8'))); } catch { throw failure(); }
  if (!json || json.error !== undefined || !(path === 'v1/messages' ? Array.isArray(json.content) : Array.isArray(json.choices))) throw failure();
  outputs(json, summary, reported);
  await done();
  return { kind: 'json', body: json, totalTokens: summary.totalTokens };
}
