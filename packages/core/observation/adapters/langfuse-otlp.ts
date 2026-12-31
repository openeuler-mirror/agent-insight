import type { ObservationSpan, ObservationValue } from '../interfaces/trace-service';

type Fields = Readonly<Record<string, ObservationValue>>;

function decode(value: ObservationValue | undefined): ObservationValue | undefined {
  if (typeof value !== 'string' || value.length > 2_000_000) return value;
  try { return JSON.parse(value) as ObservationValue; } catch { return value; }
}

function record(value: ObservationValue | undefined): Fields {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Fields : {};
}

function count(...values: (ObservationValue | undefined)[]) {
  for (const value of values) {
    const number = typeof value === 'number' || typeof value === 'string' && value.trim() ? Number(value) : NaN;
    if (Number.isSafeInteger(number) && number >= 0) return number;
  }
}

function sumCounts(a: number | undefined, b: number | undefined) {
  return a === undefined && b === undefined ? undefined : (a ?? 0) + (b ?? 0);
}

function messageRole(fields: Fields) {
  const role = fields.role ?? fields.type;
  if (typeof role !== 'string') return;
  const normalized = role.toLowerCase();
  // A Generation can report a message envelope without specifying its speaker.
  if (fields.role == null && normalized === 'message') return;
  return normalized === 'human' ? 'user' : normalized === 'ai' ? 'assistant' : normalized;
}

function message(value: ObservationValue): ObservationValue {
  const fields = record(value);
  const role = messageRole(fields);
  if (!role) return value;
  const calls = fields.tool_calls ?? record(fields.additional_kwargs).tool_calls;
  return { ...fields, role,
    ...(calls != null && { tool_calls: calls }) };
}

function messages(value: ObservationValue | undefined) {
  const items = Array.isArray(value) ? value : record(value).messages;
  if (!Array.isArray(items)) return;
  return items.map(message).filter(item => {
    const fields = record(item);
    const content = record(decode(fields.content));
    if (fields.role === 'tool' && !fields.tool_call_id && content.type === 'function' && record(content.function).name) return false;
    const hasContent = typeof fields.content === 'string' ? Boolean(fields.content.trim()) :
      fields.content != null && (!Array.isArray(fields.content) || fields.content.length > 0);
    return hasContent || Boolean(fields.tool_call_id) || Array.isArray(fields.tool_calls) && fields.tool_calls.length > 0;
  });
}

function text(value: ObservationValue | undefined) {
  return typeof value === 'string' && value.trim() ? value : undefined;
}

// Keep an empty user message distinct from a missing one (for example, an image-only turn).
function messageText(content: ObservationValue | undefined): string {
  if (!Array.isArray(content)) return text(content) ?? '';
  return content.map(item => {
    const block = record(item);
    return text(item) ?? (['text', 'input_text', 'output_text'].includes(String(block.type)) ? text(block.text) : undefined);
  }).filter(Boolean).join('\n');
}

function nestedMessage(value: ObservationValue | undefined, search: 'user' | 'pending' | 'history' | 'assistant', depth = 0): string | undefined {
  if (value == null || depth > 8) return;
  const role = search === 'assistant' ? 'assistant' : 'user';
  if (Array.isArray(value)) {
    for (let i = value.length - 1; i >= 0; i--) {
      // A reply from before the last user turn cannot answer the current question.
      const item = record(value[i]);
      const sender = messageRole(item);
      if (role === 'assistant' && sender === 'user') return;
      // Answered context must not override explicit metadata for the current turn.
      if ((search === 'pending' || search === 'history') && sender === 'assistant' && messageText(item.content)) return;
      const hit = nestedMessage(value[i], search, depth + 1);
      if (hit !== undefined) return hit;
    }
    return;
  }
  const fields = record(value);
  const sender = messageRole(fields);
  if (sender === role) {
    const content = messageText(fields.content);
    return role === 'assistant' ? text(content) : content;
  }
  if (fields.role != null || sender === 'tool' || sender === 'system') return;
  const current = nestedMessage(fields.messages, search, depth + 1);
  if (current !== undefined || role === 'assistant') return current;
  for (const [key, child] of Object.entries(fields)) {
    if (key === 'history' || key === 'messages') continue;
    const hit = nestedMessage(child, search, depth + 1);
    if (hit !== undefined) return hit;
  }
  if (search === 'history') return nestedMessage(fields.history, search, depth + 1);
}

function agentQuestion(input: ObservationValue | undefined, fields: Fields, source: 'root' | 'child' | 'generation') {
  const metadata = text(fields['langfuse.observation.metadata.input']) ??
    (source === 'child' ? undefined : text(fields['langfuse.trace.metadata.input']));
  const direct = text(input) ?? text(record(input).query) ?? text(record(input).input);
  // A model's raw prompt can be templated. Only the Agent's own explicit input takes precedence.
  if (source !== 'generation' && direct) return direct;
  return nestedMessage(input, metadata ? 'pending' : 'user') ?? metadata ?? direct ?? nestedMessage(input, 'history');
}

function rootAnswer(output: ObservationValue | undefined) {
  return text(output) ?? text(record(output).final_output) ?? nestedMessage(output, 'assistant');
}

const agentOperations = new Set(['invoke_agent', 'create_agent', 'execute_agent']);

export function normalizeLangfuseSpan(span: ObservationSpan): ObservationSpan {
  const source = span.attributes;
  const type = typeof source['langfuse.observation.type'] === 'string' ? source['langfuse.observation.type'].toLowerCase() : undefined;
  const appRoot = source['langfuse.internal.is_app_root'] === true || source['langfuse.internal.is_app_root'] === 'true';
  if (!type && !appRoot) return span;

  const attributes = { ...source };
  const set = (key: string, value: ObservationValue | undefined) => {
    if (value != null && attributes[key] == null) attributes[key] = value;
  };
  const classify = (kind: string, operation: string) => {
    if (source['gen_ai.operation.name'] == null || source['gen_ai.operation.name'] === operation) set('kind', kind);
    if (source.kind == null || source.kind === kind) set('gen_ai.operation.name', operation);
  };
  const input = decode(source['langfuse.observation.input']);
  const output = decode(source['langfuse.observation.output']);
  const integration = source['langfuse.observation.metadata.ls_integration'] ?? source['langfuse.trace.metadata.ls_integration'];
  if (!source['agent_insight.framework'] && !source['agent.framework'] && !source['agent.insight.framework'] && !source.framework) {
    set('agent_insight.framework', integration === 'langgraph' || source['service.name'] === 'langgraph' ? 'langfuse-langgraph' : 'langfuse');
  }
  set('input', input);
  set('output', output);
  set('gen_ai.conversation.id', source['langfuse.observation.metadata.session_id'] ?? source['langfuse.trace.metadata.session_id'] ??
    source['langfuse.session.id'] ?? source['langfuse.internal.session_id']);

  if (type === 'generation' || type === 'embedding') {
    classify('llm', type === 'embedding' ? 'embeddings' : 'chat');
    set('gen_ai.request.model', source['langfuse.observation.model.name'] ?? source['langfuse.observation.metadata.ls_model_name']);
    set('gen_ai.provider.name', source['langfuse.observation.metadata.ls_provider']);
    set('gen_ai.input.messages', messages(input));
    set('gen_ai.output.messages', Array.isArray(output) ? output.map(message) : output == null ? undefined : message(output));
    const parameters = record(decode(source['langfuse.observation.model.parameters']));
    for (const key of ['temperature', 'max_tokens', 'top_p', 'frequency_penalty', 'presence_penalty']) {
      set(`gen_ai.request.${key}`, parameters[key]);
    }
    set('gen_ai.request.max_tokens', parameters.max_completion_tokens ?? source['langfuse.observation.metadata.ls_max_tokens']);
    set('gen_ai.request.temperature', source['langfuse.observation.metadata.ls_temperature']);
    set('gen_ai.response.finish_reason', record(output).finish_reason ?? record(record(output).response_metadata).finish_reason);
    const usage = record(decode(source['langfuse.observation.usage_details']));
    const cacheRead = count(usage.input_cache_read, usage.cache_read_input_tokens);
    const cacheWrite = count(usage.input_cache_creation, usage.input_cache_write, usage.cache_creation_input_tokens);
    const reasoning = count(usage.output_reasoning, usage.reasoning, usage.reasoning_tokens);
    const reportedTotal = count(source['gen_ai.usage.total_tokens'], usage.total, usage.total_tokens);
    // Standard counts include their breakdown. Langfuse's split counters can omit a zero base.
    const inputTotal = count(source['gen_ai.usage.input_tokens'], usage.input_tokens, usage.prompt_tokens);
    const outputTotal = count(source['gen_ai.usage.output_tokens'], usage.output_tokens, usage.completion_tokens);
    const inputBase = count(usage.input);
    const outputBase = count(usage.output);
    const splitInput = sumCounts(inputBase, sumCounts(cacheRead, cacheWrite));
    const splitOutput = sumCounts(outputBase, reasoning);
    const additive = reportedTotal === undefined || reportedTotal === sumCounts(inputTotal ?? splitInput, outputTotal ?? splitOutput);
    set('gen_ai.usage.input_tokens', inputTotal ?? (additive ? splitInput : inputBase));
    set('gen_ai.usage.output_tokens', outputTotal ?? (additive ? splitOutput : outputBase));
    set('gen_ai.usage.cache_read.input_tokens', cacheRead);
    set('gen_ai.usage.cache_creation.input_tokens', cacheWrite);
    set('gen_ai.usage.reasoning.output_tokens', reasoning);
    set('gen_ai.usage.reasoning_tokens', reasoning);
    const actualInput = count(attributes['gen_ai.usage.input_tokens']);
    const actualOutput = count(attributes['gen_ai.usage.output_tokens']);
    set('gen_ai.usage.total_tokens', reportedTotal ?? sumCounts(actualInput, actualOutput));
  } else if (type === 'tool') {
    classify('tool', 'execute_tool');
    set('gen_ai.tool.name', span.name);
    set('gen_ai.tool.call.arguments', input);
    set('gen_ai.tool.call.result', output);
    set('gen_ai.tool.call.id', source['langfuse.observation.metadata.tool_call_id'] ?? record(input).tool_call_id ?? record(output).tool_call_id);
  } else if (type === 'agent' || appRoot || type === 'chain' && !span.parentSpanId) {
    const operation = text(source['gen_ai.operation.name']);
    classify('agent', operation && agentOperations.has(operation) ? operation : 'invoke_agent');
    set('agent.name', span.name);
    set('query', text(agentQuestion(input, source, span.parentSpanId ? 'child' : 'root')));
    set('finalResult', text(rootAnswer(output)));
  } else if (type === 'chain' || type === 'span') {
    set('kind', type);
  }

  const level = source['langfuse.observation.level'];
  if (typeof level === 'string' && level.toLowerCase() === 'error') {
    set('otel.status_code', 'ERROR');
    set('error.message', source['langfuse.observation.status_message']);
    set('exception.message', source['langfuse.observation.status_message']);
  }
  return { ...span, attributes };
}

export function isLangfuseSpan(span: ObservationSpan) {
  const fields = span.attributes;
  return typeof fields['langfuse.observation.type'] === 'string' ||
    fields['langfuse.internal.is_app_root'] === true || fields['langfuse.internal.is_app_root'] === 'true';
}

type SpanLink = Pick<ObservationSpan, 'spanId' | 'parentSpanId' | 'attributes'>;

// A delegated Agent owns both its own model calls and its user messages.
function* ownedSpans<T extends SpanLink>(spans: readonly T[], rootId: string) {
  const children = new Map<string, T[]>();
  for (const span of spans) {
    if (!span.parentSpanId || span.attributes.kind === 'agent' || typeof span.attributes.executionId === 'string' ||
      agentOperations.has(String(span.attributes['gen_ai.operation.name'])) ||
      text(span.attributes['langfuse.observation.type'])?.toLowerCase() === 'agent') continue;
    const group = children.get(span.parentSpanId) ?? [];
    group.push(span);
    children.set(span.parentSpanId, group);
  }
  const pending = [rootId];
  while (pending.length) {
    const id = pending.pop()!;
    for (const span of children.get(id) ?? []) {
      pending.push(span.spanId);
      yield span;
    }
    children.delete(id);
  }
}

export function hasLangfuseRootUser(spans: readonly SpanLink[], rootId: string) {
  for (const { attributes } of ownedSpans(spans, rootId)) {
    if (attributes.role === 'user' || attributes.trace_kind === 'user') return true;
  }
  return false;
}

function ownedGenerations(spans: readonly ObservationSpan[], root: ObservationSpan) {
  const generations: ObservationSpan[] = [];
  for (const span of ownedSpans(spans, root.spanId)) {
    if (text(span.attributes['langfuse.observation.type'])?.toLowerCase() === 'generation') generations.push(span);
  }
  return generations.sort((a, b) => {
    const change = BigInt(a.startTimeUnixNano) - BigInt(b.startTimeUnixNano);
    return change === 0n ? a.spanId.localeCompare(b.spanId) : change < 0n ? -1 : 1;
  });
}

export function projectLangfuseTrace(spans: readonly ObservationSpan[], indexed?: { input: string | null; output: string | null }) {
  const root = spans.find(span => !span.parentSpanId && isLangfuseSpan(span) && span.attributes.kind === 'agent');
  if (!root) return spans;
  const fields = root.attributes;
  let query = text(fields.query) ?? agentQuestion(decode(fields['langfuse.observation.input']), fields, 'root');
  let answer = text(fields.finalResult) ?? rootAnswer(decode(fields['langfuse.observation.output']));
  if (indexed) {
    // A page may contain only a subset of the model calls. Use the complete projection for fallback.
    query ??= text(indexed.input);
    answer ??= text(indexed.output);
  } else if (query === undefined || answer === undefined) {
    const generations = ownedGenerations(spans, root);
    for (const { attributes } of generations) {
      if (query !== undefined) break;
      query = agentQuestion(decode(attributes['langfuse.observation.input']), attributes, 'generation');
    }
    const last = decode(generations.at(-1)?.attributes['langfuse.observation.output']);
    answer ??= rootAnswer(last) ?? (messageRole(record(last)) ? undefined : text(record(last).content));
  }
  return spans.map(span => span === root ? { ...span, attributes: { ...fields,
    ...(query && { query }), ...(answer && { finalResult: answer }) } } : span);
}
