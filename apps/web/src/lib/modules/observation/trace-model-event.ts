import type { ObservationSpan } from '../../api/modules/observation/observation';
import { isLangfuseSpan, spanNumber, spanPayloadText, spanText, traceSpanKind, traceSpanName, traceSpanPayload, traceSpanUsage } from './trace-detail';
import { modelInferenceCalls, type TraceInferenceCall } from './trace-inference';

export interface TraceModelToolCall {
  id?: string;
  name: string;
  args?: string;
  output?: string;
}

export interface TraceModelMessage {
  role: string;
  content: string;
  position: number;
  reasoning?: string;
  reasoningTokens?: number;
  reasoningDurationMs?: number;
  toolsFirst?: boolean;
  toolCalls?: TraceModelToolCall[];
  toolCallId?: string;
}

export interface TraceModelEvent {
  model?: string;
  provider?: string;
  temperature?: number;
  maxTokens?: number;
  topP?: number;
  frequencyPenalty?: number;
  presencePenalty?: number;
  finishReason?: string;
  latencyMs?: number;
  usage: { input?: number; output?: number; cacheRead?: number; reasoning?: number; total?: number };
  ordinal: number;
  eventIndex?: number;
  agentName?: string;
  inputSource?: 'messages' | 'text' | 'trace';
  evaluatorTimingOnly?: boolean;
  history: TraceModelMessage[];
  currentInput: TraceModelMessage[];
  output?: TraceModelMessage;
  compacted?: { raw: string; count: number };
  inferenceCalls?: TraceInferenceCall[];
}

function unpack(value: unknown): unknown {
  if (typeof value !== 'string' || value.length > 2_000_000 || !/^[{[]/.test(value.trimStart())) return value;
  try { return JSON.parse(value); } catch { return value; }
}

function object(value: unknown): Record<string, unknown> {
  const parsed = unpack(value);
  return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed as Record<string, unknown> : {};
}

function array(value: unknown): unknown[] {
  const parsed = unpack(value);
  return Array.isArray(parsed) ? parsed : [];
}

function firstNumber(...values: unknown[]) {
  for (const value of values) {
    if (typeof value !== 'number' && !(typeof value === 'string' && value.trim())) continue;
    const parsed = Number(value);
    if (Number.isFinite(parsed)) return parsed;
  }
}

const isReasoning = (part: Record<string, unknown>) => ['reasoning', 'thinking', 'analysis'].some(kind => kind === (part.type ?? part.kind));
const isCall = (part: Record<string, unknown>) => ['tool_call', 'tool-call', 'tool_use', 'function_call'].some(kind => kind === (part.type ?? part.kind));

function partText(value: unknown) {
  const part = object(value);
  return spanPayloadText(part.content ?? part.text ?? part.thinking ?? part.value ?? value);
}

function toolCall(value: unknown): TraceModelToolCall | undefined {
  const raw = object(value);
  const fn = object(raw.function);
  const name = spanText(raw.name, raw.tool_name, raw.toolName, fn.name);
  if (!name) return;
  return {
    name,
    id: spanText(raw.id, raw.tool_call_id, raw.toolCallId),
    args: spanPayloadText(raw.arguments ?? raw.args ?? raw.input ?? fn.arguments),
    output: spanPayloadText(raw.output ?? raw.result),
  };
}

function message(value: unknown, defaultRole?: string, position = 1): TraceModelMessage | undefined {
  const raw = object(value);
  const role = spanText(raw.role, defaultRole)?.toLowerCase();
  if (!role) return;
  const parts = array(raw.parts ?? (Array.isArray(raw.content) ? raw.content : undefined));
  const reasoning = spanText(raw.reasoning_content, raw.reasoning, raw.thinking,
    parts.filter(part => isReasoning(object(part))).map(partText).filter(Boolean).join('\n'));
  const visibleParts = parts.map(part => isReasoning(object(part)) || isCall(object(part)) ? '' : partText(part));
  const visible = parts.length > 0
    ? visibleParts.filter(Boolean).join('\n')
    : spanPayloadText(raw.content ?? raw.text ?? raw.output);
  const calls = [...array(raw.tool_calls ?? raw.toolCalls), ...parts.filter(part => isCall(object(part)))].flatMap(value => toolCall(value) ?? []);
  const uniqueCalls = calls.filter((call, index) => !call.id || calls.findIndex(item => item.id === call.id) === index);
  const firstText = visibleParts.findIndex(text => text.trim());
  const firstTool = parts.findIndex(part => isCall(object(part)));
  const toolCallId = spanText(raw.tool_call_id, raw.toolCallId);
  return { role, content: visible, position, ...(toolCallId && { toolCallId }), ...(reasoning && { reasoning }), ...(uniqueCalls.length > 0 && { toolCalls: uniqueCalls }),
    ...(firstText >= 0 && firstTool >= 0 && { toolsFirst: firstTool < firstText }) };
}

function requestMessages(span: ObservationSpan) {
  const fields = span.attributes;
  const interaction = object(fields.interaction);
  const reported = fields['gen_ai.input.messages'] ?? fields['gen_ai.input.message'] ??
    fields.requestMessages ?? fields.request_messages ?? interaction.requestMessages ?? interaction.request_messages;
  const raw = reported ?? fields.input ?? fields['input.value'] ?? interaction.input;
  const request = object(raw);
  const values = array(request.messages ?? raw);
  const messages = (values.length > 0 ? values : request.role ? [request] : []).flatMap(value => message(value) ?? [])
    .filter(item => !isLangfuseSpan(span) || item.content.trim() || item.toolCalls?.length || item.toolCallId || item.reasoning);
  const structured = messages.length > 0;
  const decoded = unpack(raw);
  if (!structured && !(Array.isArray(decoded) && decoded.length === 0) &&
      !(Array.isArray(unpack(request.messages)) && values.length === 0)) {
    const captured = spanPayloadText(raw);
    if (captured.trim()) messages.push({ role: 'user', content: captured, position: 1 });
  }
  const instructions = fields['gen_ai.system_instructions'] ?? fields.systemPrompt ?? interaction.system;
  const separateSystem = array(instructions);
  if (!messages.some(item => item.role === 'system') && instructions !== undefined) {
    const content = separateSystem.length ? separateSystem.map(partText).filter(Boolean).join('\n') : spanPayloadText(instructions);
    if (content.trim()) messages.unshift({ role: 'system', content, position: 1 });
  }
  return { messages: messages.map((item, index) => ({ ...item, position: index + 1 })),
    structured, hasMessageSnapshot: reported !== undefined || structured || Array.isArray(decoded) || Array.isArray(unpack(request.messages)), request };
}

export function traceModelOutput(span: ObservationSpan) {
  const fields = span.attributes;
  const interaction = object(fields.interaction);
  const payload = traceSpanPayload(span);
  const raw = fields['gen_ai.output.messages'] ?? fields['gen_ai.output.message'] ?? fields.output ?? fields['output.value'] ?? interaction.output;
  const decoded = unpack(raw);
  const choices = array(object(raw).choices);
  const first = array(raw).at(0) ?? object(choices.at(0)).message ?? raw;
  const reported = object(first);
  const explicitlyEmpty = Array.isArray(decoded) && decoded.length === 0;
  const structured = reported.role || reported.parts || reported.content || reported.tool_calls || reported.reasoning_content
    ? message(reported, 'assistant') : undefined;
  const fallback = message({
    content: explicitlyEmpty ? undefined : typeof raw === 'string' && typeof decoded === 'string' ? raw : payload.content ?? raw,
    reasoning: payload.reasoning,
    parts: interaction.parts,
    tool_calls: interaction.tool_calls ?? fields.toolCalls,
  }, 'assistant');
  const data = structured ?? fallback;
  const reason = spanText(fields['gen_ai.response.finish_reason'], array(fields['gen_ai.response.finish_reasons']).at(0),
    fields.finish_reason, fields.stop_reason, reported.finish_reason, reported.finishReason, interaction.finish_reason, interaction.stop_reason,
    object(choices.at(0)).finish_reason);
  return { data, reason };
}

function modelToolName(span: ObservationSpan) {
  const fields = span.attributes;
  const kind = traceSpanKind(span);
  if (kind !== 'tool' && !(fields['gen_ai.operation.name'] === 'execute_tool' && (kind === 'skill' || kind === 'task'))) return;
  return spanText(fields['gen_ai.tool.name'], fields.toolName, traceSpanName(span));
}

function capturedToolCall(span: ObservationSpan): TraceModelToolCall | undefined {
  const name = modelToolName(span);
  if (!name) return;
  const id = spanText(span.attributes['gen_ai.tool.call.id'], span.attributes.toolCallId);
  const { input, output } = traceSpanPayload(span);
  return { id, name, args: spanPayloadText(input), output: spanPayloadText(output) };
}

export function traceModelSummary(
  span: ObservationSpan, children: readonly ObservationSpan[], describeTools: (names: string[]) => string,
) {
  if (traceSpanKind(span) !== 'model') return;
  const stage = spanText(span.attributes['evaluation.judge.stage']);
  if (stage) return stage;
  const { data } = traceModelOutput(span);
  const text = spanText(data?.content, data?.reasoning);
  if (text) return text.trim().split(/\r?\n/, 1)[0].trim().slice(0, 60);
  const names = new Set([
    ...(data?.toolCalls?.map(call => call.name) ?? []),
    ...children.flatMap(child => modelToolName(child) ?? []),
  ]);
  if (names.size) return describeTools([...names]);
}

function sameMessage(left: TraceModelMessage, right: TraceModelMessage) {
  if (left.role !== right.role || left.content !== right.content) return false;
  const calls = (item: TraceModelMessage) => item.toolCalls?.map(({ name, args }) => [name, args]) ?? [];
  return JSON.stringify(calls(left)) === JSON.stringify(calls(right));
}

function langfuseHistoryCount(current: TraceModelMessage[], previous: TraceModelMessage[], reply?: TraceModelMessage) {
  const completed = [...previous];
  if (reply && (reply.content.trim() || reply.toolCalls?.length)) completed.push(reply);
  const comparable = (item: TraceModelMessage) => JSON.stringify([item.role, item.content.trim(), item.toolCallId ?? '',
    item.toolCalls?.map(({ name, args }) => [name, unpack(args)]) ?? []]);
  let prefix = 0;
  while (prefix < completed.length && prefix < current.length && comparable(completed[prefix]) === comparable(current[prefix])) prefix++;
  if (prefix) return prefix;
  let start = current.length - 1;
  while (start >= 0 && current[start].role === 'system') start--;
  if (start < 0) return current.length;
  if (current[start].role === 'tool') while (start > 0 && current[start - 1].role === 'tool') start--;
  return start;
}

export function traceModelEvent(span: ObservationSpan, available: readonly ObservationSpan[] = [span]): TraceModelEvent {
  const spans = available.filter(item => item.traceId === span.traceId);
  const byId = new Map(spans.map(item => [item.spanId, item]));
  function owner(item: ObservationSpan) {
    const seen = new Set<string>();
    let id = item.parentSpanId;
    while (id && !seen.has(id)) {
      seen.add(id);
      const parent = byId.get(id);
      if (!parent || traceSpanKind(parent) === 'agent') return id;
      id = parent.parentSpanId;
    }
    return item.parentSpanId;
  }
  const agentId = owner(span);
  const started = BigInt(span.startTimeUnixNano);
  const previous = spans.filter(item => {
    if (traceSpanKind(item) !== 'model' || owner(item) !== agentId) return false;
    const time = BigInt(item.startTimeUnixNano);
    return time < started || (time === started && item.spanId < span.spanId);
  }).sort((a, b) => {
    const change = BigInt(a.startTimeUnixNano) - BigInt(b.startTimeUnixNano);
    return change === 0n ? a.spanId.localeCompare(b.spanId) : change < 0n ? -1 : 1;
  });
  const prior = previous.at(-1);
  const input = requestMessages(span);
  const old = prior ? requestMessages(prior) : undefined;
  let prefix = 0;
  const langfuse = isLangfuseSpan(span);
  if (langfuse) {
    prefix = langfuseHistoryCount(input.messages, old?.messages ?? [], prior ? traceModelOutput(prior).data : undefined);
  } else if (input.structured && old?.structured && prior) {
    const earlier = old.messages.filter(item => item.role !== 'system');
    const reply = traceModelOutput(prior).data;
    if (reply?.content && !reply.toolCalls?.length) earlier.push(reply);
    const current = input.messages.filter(item => item.role !== 'system');
    while (prefix < earlier.length && prefix < current.length && sameMessage(earlier[prefix], current[prefix])) prefix++;
  }
  const history: TraceModelMessage[] = [];
  const currentInput: TraceModelMessage[] = [];
  for (const item of input.messages) {
    if (langfuse) {
      if (prefix > 0) { history.push(item); prefix--; }
      else currentInput.push(item);
    } else if (item.role === 'system') history.push(item);
    else if (prefix > 0) { history.push({ ...item, reasoning: undefined, reasoningTokens: undefined }); prefix--; }
    else currentInput.push(item);
  }
  const fields = span.attributes;
  const model = spanText(fields['gen_ai.response.model'], fields['gen_ai.request.model'], fields.model);
  const provider = spanText(fields['gen_ai.provider.name'], fields['gen_ai.system'], fields.provider);
  let reconstructed = false;
  if (fields['agent.framework'] === 'opencode' && fields['gen_ai.operation.name'] === 'chat' &&
      !input.hasMessageSnapshot && agentId && traceSpanKind(byId.get(agentId) ?? span) === 'agent') {
    if (!history.some(item => item.role === 'system')) {
      const prompts = new Set<string>();
      for (const item of spans) {
        if (item.name !== 'system.prompt' || item.attributes.role !== 'system' || owner(item) !== agentId) continue;
        const promptModel = item.attributes.system_prompt_modelID;
        const promptProvider = item.attributes.system_prompt_providerID;
        if ((promptModel && model && promptModel !== model) || (promptProvider && provider && promptProvider !== provider)) continue;
        const time = BigInt(item.startTimeUnixNano);
        const content = spanText(traceSpanPayload(item).content);
        if (content && time <= started) prompts.add(content);
      }
      const system = prompts.size === 1 ? prompts.values().next().value : undefined;
      if (system) {
        history.push({ role: 'system', content: system, position: 1 });
        reconstructed = true;
      }
    }
    const question = currentInput[0];
    if (question?.role === 'user' && prior?.endTimeUnixNano && BigInt(prior.endTimeUnixNano) <= started &&
        old?.messages.find(item => item.role === 'user')?.content === question.content) {
      const tools = spans.flatMap(item => item.parentSpanId === prior.spanId && item.endTimeUnixNano !== undefined &&
        BigInt(item.endTimeUnixNano) <= started ? capturedToolCall(item) ?? [] : []);
      if (tools.length) {
        const reply = traceModelOutput(prior).data;
        history.push(question);
        currentInput[0] = { role: 'assistant', content: reply?.content ?? '', position: 1, toolCalls: tools };
        reconstructed = true;
      }
    }
    if (reconstructed) {
      history.forEach((item, index) => { item.position = index + 1; });
      currentInput.forEach((item, index) => { item.position = history.length + index + 1; });
    }
  }
  const interaction = object(fields.interaction);
  const request = input.request;
  const { data, reason: finishReason } = traceModelOutput(span);
  const calls = data?.toolCalls ? [...data.toolCalls] : [];
  const ended = span.endTimeUnixNano === undefined ? undefined : BigInt(span.endTimeUnixNano);
  let toolsPrecedeReply = false;
  for (const child of spans) {
    const id = spanText(child.attributes['gen_ai.tool.call.id'], child.attributes.toolCallId);
    const named = id ? calls.findIndex(item => item.id === id) : -1;
    if (child.parentSpanId !== span.spanId && (named < 0 || owner(child) !== agentId)) continue;
    const call = capturedToolCall(child);
    if (!call) continue;
    if (ended !== undefined && BigInt(child.startTimeUnixNano) < ended) toolsPrecedeReply = true;
    if (named >= 0) {
      const oldCall = calls[named];
      calls[named] = { ...oldCall, args: call.args || oldCall.args, output: call.output || oldCall.output };
    } else calls.push(call);
  }
  const { input: inputUsage, output: outputUsage, cacheRead, total } = traceSpanUsage(span);
  const reasoning = spanNumber(fields['gen_ai.usage.reasoning.output_tokens'], fields.reasoningTokens, interaction.reasoning_tokens);
  const reasoningDurationMs = spanNumber(fields['agent_insight.reasoning_duration_ms']);
  const scope = agentId ? byId.get(agentId) : undefined;
  const latency = ended === undefined ? undefined : Number(ended - started) / 1_000_000;
  const compact = object(fields.compactedHistory ?? interaction.compactedHistory);
  const count = spanNumber(compact.count);
  const compactedRaw = spanText(compact.raw);
  const inferenceCalls = modelInferenceCalls(span);
  return {
    model: model ?? spanText(interaction.model, request.model),
    provider: provider ?? spanText(interaction.provider, interaction.providerID),
    temperature: firstNumber(fields['gen_ai.request.temperature'], fields.temperature, request.temperature, interaction.temperature),
    maxTokens: spanNumber(fields['gen_ai.request.max_tokens'], fields.max_tokens, request.max_tokens, interaction.maxTokens, interaction.max_tokens),
    topP: firstNumber(fields['gen_ai.request.top_p'], fields.top_p, request.top_p, interaction.top_p),
    frequencyPenalty: firstNumber(fields['gen_ai.request.frequency_penalty'], fields.frequency_penalty, request.frequency_penalty, interaction.frequency_penalty),
    presencePenalty: firstNumber(fields['gen_ai.request.presence_penalty'], fields.presence_penalty, request.presence_penalty, interaction.presence_penalty),
    finishReason,
    latencyMs: spanNumber(fields['gen_ai.request.latency_ms'], fields.latencyMs, latency),
    usage: { input: inputUsage, output: outputUsage, cacheRead, reasoning, total },
    ordinal: previous.length + 1,
    eventIndex: spanNumber(fields.interactionIndex, interaction.interactionIndex),
    agentName: scope && traceSpanName(scope),
    ...(scope?.attributes['agent.framework'] === 'evaluator' && !history.length && !currentInput.length &&
      !data?.content && !data?.reasoning && !calls.length &&
      { evaluatorTimingOnly: true }),
    inputSource: reconstructed ? 'trace' : input.structured ? 'messages' : currentInput.length > 0 ? 'text' : undefined,
    history,
    currentInput,
    output: data && (data.content.trim() || data.reasoning || calls.length)
      ? { ...data, reasoningTokens: reasoning, reasoningDurationMs, toolCalls: calls,
        toolsFirst: data.toolsFirst ?? (toolsPrecedeReply ? true : undefined) } : undefined,
    ...(compactedRaw && count ? { compacted: { raw: compactedRaw, count } } : {}),
    ...(inferenceCalls.length > 0 && { inferenceCalls }),
  };
}
