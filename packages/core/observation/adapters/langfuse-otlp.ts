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

function message(value: ObservationValue): ObservationValue {
  const fields = record(value);
  const role = fields.role ?? fields.type;
  if (typeof role !== 'string') return value;
  const normalized = role.toLowerCase();
  const calls = fields.tool_calls ?? record(fields.additional_kwargs).tool_calls;
  return { ...fields, role: normalized === 'human' ? 'user' : normalized === 'ai' ? 'assistant' : normalized,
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

// An empty string means the selected message exists but has no displayable text.
// Only an absent message permits falling back to an earlier conversation.
function messageText(content: ObservationValue | undefined): string {
  if (!Array.isArray(content)) return text(content) ?? '';
  return content.map(item => {
    const block = record(item);
    return text(item) ?? (['text', 'input_text', 'output_text'].includes(String(block.type)) ? text(block.text) : undefined);
  }).filter(Boolean).join('\n');
}

function nestedMessage(value: ObservationValue | undefined, role: 'user' | 'assistant', includeHistory = false, depth = 0): string | undefined {
  if (value == null || depth > 8) return;
  if (Array.isArray(value)) {
    for (let i = value.length - 1; i >= 0; i--) {
      // A reply from before the last user turn cannot answer the current question.
      const item = record(value[i]);
      const sender = text(item.role ?? item.type)?.toLowerCase();
      if (role === 'assistant' && (sender === 'user' || sender === 'human')) return;
      const hit = nestedMessage(value[i], role, includeHistory, depth + 1);
      if (hit !== undefined) return hit;
    }
    return;
  }
  const fields = record(value);
  const sender = text(fields.role ?? fields.type)?.toLowerCase();
  if (sender === role || sender === (role === 'user' ? 'human' : 'ai')) return messageText(fields.content);
  if (fields.role != null || sender === 'tool' || sender === 'system') return;
  const current = nestedMessage(fields.messages, role, includeHistory, depth + 1);
  if (current !== undefined || role === 'assistant') return current;
  for (const [key, child] of Object.entries(fields)) {
    if (key === 'history' || key === 'messages') continue;
    const hit = nestedMessage(child, role, includeHistory, depth + 1);
    if (hit !== undefined) return hit;
  }
  if (includeHistory) return nestedMessage(fields.history, role, true, depth + 1);
}

function rootQuestion(input: ObservationValue | undefined, fields: Fields) {
  return text(input) ?? text(record(input).query) ?? text(record(input).input) ?? nestedMessage(input, 'user') ??
    text(fields['langfuse.observation.metadata.input']) ?? text(fields['langfuse.trace.metadata.input']) ??
    nestedMessage(input, 'user', true);
}

function rootAnswer(output: ObservationValue | undefined) {
  return text(output) ?? text(record(output).final_output) ?? nestedMessage(output, 'assistant');
}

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
    const inputCount = count(usage.input_tokens, usage.prompt_tokens, usage.input);
    const outputCount = count(usage.output_tokens, usage.completion_tokens, usage.output);
    // Langfuse may split usage into disjoint categories or report the cache/ reasoning components inside the totals.
    const breakdown = (cacheRead ?? 0) + (cacheWrite ?? 0) + (reasoning ?? 0);
    const additive = reportedTotal === undefined || reportedTotal === (inputCount ?? 0) + (outputCount ?? 0) + breakdown;
    const inputTokens = inputCount === undefined ? undefined : inputCount + (additive && usage.input_tokens == null && usage.prompt_tokens == null
      ? (cacheRead ?? 0) + (cacheWrite ?? 0) : 0);
    const outputTokens = outputCount === undefined ? undefined : outputCount + (additive && usage.output_tokens == null && usage.completion_tokens == null
      ? reasoning ?? 0 : 0);
    set('gen_ai.usage.input_tokens', inputTokens);
    set('gen_ai.usage.output_tokens', outputTokens);
    set('gen_ai.usage.cache_read.input_tokens', cacheRead);
    set('gen_ai.usage.cache_creation.input_tokens', cacheWrite);
    set('gen_ai.usage.reasoning.output_tokens', reasoning);
    set('gen_ai.usage.reasoning_tokens', reasoning);
    const actualInput = count(attributes['gen_ai.usage.input_tokens']);
    const actualOutput = count(attributes['gen_ai.usage.output_tokens']);
    set('gen_ai.usage.total_tokens', reportedTotal ?? (actualInput !== undefined || actualOutput !== undefined
      ? (actualInput ?? 0) + (actualOutput ?? 0) : undefined));
  } else if (type === 'tool') {
    classify('tool', 'execute_tool');
    set('gen_ai.tool.name', span.name);
    set('gen_ai.tool.call.arguments', input);
    set('gen_ai.tool.call.result', output);
    set('gen_ai.tool.call.id', source['langfuse.observation.metadata.tool_call_id'] ?? record(input).tool_call_id ?? record(output).tool_call_id);
  } else if (type === 'agent' || appRoot || type === 'chain' && !span.parentSpanId) {
    classify('agent', 'invoke_agent');
    set('agent.name', span.name);
    set('query', text(rootQuestion(input, source)));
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

// Walk only this Agent's subtree. A delegated Agent owns its own model calls.
function ownedGenerations(spans: readonly ObservationSpan[], root: ObservationSpan) {
  const children = new Map<string, ObservationSpan[]>();
  for (const span of spans) {
    if (!span.parentSpanId || span.attributes.kind === 'agent' || typeof span.attributes.executionId === 'string' ||
      ['invoke_agent', 'create_agent', 'execute_agent'].includes(String(span.attributes['gen_ai.operation.name'])) ||
      text(span.attributes['langfuse.observation.type'])?.toLowerCase() === 'agent') continue;
    const group = children.get(span.parentSpanId) ?? [];
    group.push(span);
    children.set(span.parentSpanId, group);
  }
  const generations: ObservationSpan[] = [];
  const pending = [root.spanId];
  while (pending.length) {
    const id = pending.pop()!;
    for (const span of children.get(id) ?? []) {
      pending.push(span.spanId);
      if (text(span.attributes['langfuse.observation.type'])?.toLowerCase() === 'generation') generations.push(span);
    }
    children.delete(id);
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
  let query = text(fields.query) ?? rootQuestion(decode(fields['langfuse.observation.input']), fields);
  let answer = text(fields.finalResult) ?? rootAnswer(decode(fields['langfuse.observation.output']));
  if (indexed) {
    // A page may contain only a subset of the model calls. Use the complete projection for fallback.
    query ??= text(indexed.input);
    answer ??= text(indexed.output);
  } else if (query === undefined || answer === undefined) {
    const generations = ownedGenerations(spans, root);
    const first = generations[0]?.attributes;
    if (first) query ??= rootQuestion(decode(first['langfuse.observation.input']), first);
    const last = decode(generations.at(-1)?.attributes['langfuse.observation.output']);
    answer ??= rootAnswer(last) ?? text(record(last).content);
  }
  return spans.map(span => span === root ? { ...span, attributes: { ...fields,
    ...(query && { query }), ...(answer && { finalResult: answer }) } } : span);
}
