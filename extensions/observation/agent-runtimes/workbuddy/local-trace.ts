import { createHash } from 'node:crypto';
import { open } from 'node:fs/promises';

type Data = Record<string, unknown>;
type Attribute = string | number | undefined;
type Options = { sessionId?: string; includeContent?: boolean };

const maxBytes = 16 * 1024 * 1024;
const maxText = 8_000;
const internalAgents = new Set(['terminalTitleGenerator', 'contentAnalyzer']);
const secretKey = /^(?:authorization|password|credentials?|token|secret|api_?key|.*[_-]key|.*[_-]token|.*secret|accessToken)$/i;

function object(value: unknown): Data {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Data : {};
}

function text(value: unknown) {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined;
}

function count(value: unknown) {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : undefined;
}

function parsePayload(value: unknown): unknown {
  if (typeof value !== 'string') return value;
  try { return JSON.parse(value); } catch { return value; }
}

function content(value: unknown) {
  if (typeof value === 'string') return text(value)?.slice(0, maxText);
  if (value && typeof value === 'object') {
    return JSON.stringify(value, (key, item) => secretKey.test(key) ? '[redacted]' : item).slice(0, maxText);
  }
}

function userPrompt(raw: unknown) {
  const messages = parsePayload(raw);
  if (!Array.isArray(messages)) return undefined;
  const user = messages.map(object).filter(message => message.role === 'user').at(-1);
  const blocks = user?.content;
  const prompt = typeof blocks === 'string' ? blocks :
    Array.isArray(blocks) ? blocks.map(object).filter(block => block.type === 'text').map(block => text(block.text)).join('\n') : undefined;
  if (!prompt) return undefined;
  const labeled = [...prompt.matchAll(/<user_query>([\s\S]*?)<\/user_query>/g)].at(-1)?.[1];
  return content(labeled ?? prompt.replace(/<system-reminder\b[\s\S]*?<\/system-reminder>/g, ''));
}

function identifier(...parts: string[]) {
  return createHash('sha256').update(JSON.stringify(parts)).digest('hex');
}

function time(value: unknown) {
  const ms = typeof value === 'string' ? Date.parse(value) : value;
  if (typeof ms !== 'number' || !Number.isSafeInteger(ms) || ms <= 0) throw new Error('WORKBUDDY_TRACE_TIME_INVALID');
  return ms;
}

function attributes(entries: Record<string, Attribute>) {
  return Object.entries(entries).flatMap(([key, value]) => value === undefined ? [] : [{
    key, value: typeof value === 'number' ? { intValue: String(value) } : { stringValue: value },
  }]);
}

function modelResponse(value: unknown) {
  const parsed = parsePayload(value);
  return object(Array.isArray(parsed) ? parsed.find(item => Object.keys(object(item)).length > 0) : parsed);
}

function modelOutput(response: Data) {
  const choice = Array.isArray(response.choices) ? object(response.choices[0]) : {};
  return content(object(choice.message).content ?? response.output_text);
}

export function parseWorkBuddyLocalTrace(jsonl: string, { sessionId, includeContent = false }: Options = {}) {
  if (Buffer.byteLength(jsonl) > maxBytes) throw new Error('WORKBUDDY_TRACE_TOO_LARGE');
  let trace: Data | undefined;
  const byId = new Map<string, Data>();
  for (const line of jsonl.split('\n')) {
    if (!line.trim()) continue;
    const entry = object(JSON.parse(line));
    if (entry.type === 'span_end') {
      const span = object(entry.span);
      const id = text(span.spanId);
      if (id) byId.set(id, span);
    } else if (entry.type === 'trace_end') {
      trace = object(entry.trace);
    }
  }

  const nativeId = text(trace?.traceId);
  if (!trace || !nativeId || !trace.endedAt || trace.status === 'running') throw new Error('WORKBUDDY_TRACE_INCOMPLETE');
  if ([...byId.values()].some(span => span.traceId !== nativeId)) throw new Error('WORKBUDDY_TRACE_ID_MISMATCH');
  const keep = [...byId.entries()].filter(([, span]) => !(span.type === 'custom' && span.name === 'mcp_tools'));
  const root = keep.find(([, span]) => span.type === 'agent' && !span.parentId &&
    !internalAgents.has(text(span.agentName ?? span.name) ?? ''));
  if (!root) throw new Error('WORKBUDDY_TRACE_NOT_USER_TASK');
  const [rootId] = root;
  const traceId = identifier('workbuddy', nativeId).slice(0, 32);
  const spanId = (nativeSpanId: string) => identifier('workbuddy', nativeId, nativeSpanId).slice(0, 16);
  const exported = new Set(keep.map(([id]) => id));
  const generations = keep.filter(([, span]) => span.type === 'generation').map(([, span]) => span)
    .sort((left, right) => time(left.startedAt) - time(right.startedAt));
  const models = new Set(generations.flatMap(span => text(modelResponse(span.toolOutput).model) ?? []));
  const prompt = includeContent ? generations.map(span => userPrompt(span.toolInput)).find(Boolean) : undefined;
  const finalOutput = includeContent ? generations.map(span => modelOutput(modelResponse(span.toolOutput))).filter(Boolean).at(-1) : undefined;

  const spans = keep.map(([id, span]) => {
    const isRoot = id === rootId;
    const parentId = text(span.parentId);
    const [started, ended] = isRoot ? [time(trace.startedAt), time(trace.endedAt)] : [time(span.startedAt), time(span.endedAt)];
    if (ended < started) throw new Error('WORKBUDDY_TRACE_TIME_INVALID');
    const values: Record<string, Attribute> = {
      'gen_ai.conversation.id': sessionId ?? nativeId,
      'workbuddy.trace.id': nativeId, 'workbuddy.span.id': id,
    };
    let name = text(span.name) ?? 'WorkBuddy';
    if (span.type === 'agent') {
      name = text(span.agentName) ?? name;
      if (name === 'cli') name = 'WorkBuddy';
      values['gen_ai.operation.name'] = 'invoke_agent';
      values['agent.name'] = name;
    }
    if (isRoot) {
      values.input = prompt;
      values.output = finalOutput;
      if (models.size === 1) values['gen_ai.request.model'] = [...models][0];
    }
    if (span.type === 'generation') {
      const response = modelResponse(span.toolOutput);
      const usage = object(response.usage);
      values['gen_ai.operation.name'] = 'chat';
      values['gen_ai.response.model'] = text(response.model);
      values['gen_ai.usage.input_tokens'] = count(usage.prompt_tokens ?? usage.input_tokens);
      values['gen_ai.usage.output_tokens'] = count(usage.completion_tokens ?? usage.output_tokens);
      values['gen_ai.usage.total_tokens'] = count(usage.total_tokens);
      if (includeContent) {
        values.input = userPrompt(span.toolInput);
        values.output = modelOutput(response);
      }
    }
    if (span.type === 'function') {
      name = text(span.toolName) ?? name;
      values['gen_ai.operation.name'] = 'execute_tool';
      values['gen_ai.tool.name'] = name;
      if (includeContent) {
        values.input = content(parsePayload(span.toolInput));
        const output = parsePayload(span.toolOutput);
        values.output = content(object(output).content ?? output);
      }
    }
    const nativeStatus = isRoot ? trace.status : span.status;
    const code = span.error || ['error', 'failed', 'cancelled', 'interrupted'].includes(String(nativeStatus)) ? 2
      : nativeStatus === 'ok' || nativeStatus === 'success' ? 1 : 0;
    return {
      traceId, spanId: spanId(id), name,
      ...(isRoot ? {} : { parentSpanId: spanId(parentId && parentId !== id && exported.has(parentId) ? parentId : rootId) }),
      startTimeUnixNano: String(BigInt(started) * 1_000_000n),
      endTimeUnixNano: String(BigInt(ended) * 1_000_000n),
      attributes: attributes(values), status: { code },
    };
  });
  return { traceId, payload: { resourceSpans: [{
    resource: { attributes: attributes({ 'service.name': 'workbuddy' }) },
    scopeSpans: [{ scope: { name: 'agent-insight.workbuddy' }, spans }],
  }] } };
}

export async function readWorkBuddyLocalTrace(path: string, options?: Options) {
  const file = await open(path);
  try {
    const before = await file.stat();
    if (!before.isFile() || before.size > maxBytes) throw new Error('WORKBUDDY_TRACE_TOO_LARGE');
    const buffer = Buffer.alloc(before.size);
    let offset = 0;
    while (offset < buffer.length) {
      const { bytesRead } = await file.read(buffer, offset, buffer.length - offset, offset);
      if (bytesRead === 0) throw new Error('WORKBUDDY_TRACE_CHANGED');
      offset += bytesRead;
    }
    const after = await file.stat();
    if (after.size !== before.size || after.mtimeMs !== before.mtimeMs) throw new Error('WORKBUDDY_TRACE_CHANGED');
    return parseWorkBuddyLocalTrace(buffer.toString('utf8'), options);
  } finally {
    await file.close();
  }
}
