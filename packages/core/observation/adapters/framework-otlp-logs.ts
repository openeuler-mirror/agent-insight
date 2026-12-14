import { normalizeTokenUsage } from './collector-otlp-attributes';
import { logTimingPolicy, logTraceSource } from '../application/log-trace-timing';
import { createHash } from 'node:crypto';
import type { WorkspaceContext } from '../../foundation/common/context/call-context';
import type { ObservedLog } from '../interfaces/observation-telemetry-service';
import type { ObservationSpan, ObservationValue } from '../interfaces/trace-service';
import { canonicalObservationJson, decodeOtlpAttributes, decodeOtlpValue } from '../application/trace-input';

type Attributes = Readonly<Record<string, ObservationValue>>;
const frameworkOf = new Map([
  ['claude-code', 'claudecode'],
  ['claudecode', 'claudecode'],
  ['codeagentoc', 'codeagent'],
  ['codeagent', 'codeagent'],
  ['deepseek-harness', 'deepseek-harness'],
]);
const labelOf = new Map([['claudecode', 'Claude Code'], ['codeagent', 'CodeAgent'], ['deepseek-harness', 'DeepSeek Harness']]);
const maxUnixNanos = 18446744073709551615n;
const digest = (value: unknown) => createHash('sha256').update(canonicalObservationJson(value)).digest('hex');

function text(...values: unknown[]) {
  return values.find((value): value is string => typeof value === 'string' && value.trim().length > 0);
}

function object(value: unknown): Attributes {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Attributes : {};
}

function bodyFields(value: ObservationValue | undefined): Attributes {
  if (typeof value !== 'string' || !value.trimStart().startsWith('{')) return object(value);
  try { return object(JSON.parse(value)); } catch { return {}; }
}

function timestamp(payload: Attributes, attributes: Attributes): string | undefined {
  for (const raw of [payload.timeUnixNano, payload.observedTimeUnixNano]) {
    const value = typeof raw === 'number' && Number.isSafeInteger(raw) ? String(raw) : raw;
    if (typeof value === 'string' && /^\d{1,20}$/.test(value)) {
      const nanos = BigInt(value);
      if (nanos > 0n && nanos <= maxUnixNanos) return nanos.toString();
    }
  }
  const raw = attributes['event.timestamp'];
  const date = typeof raw === 'number' ? String(raw) : text(raw)?.trim();
  if (date && /^\d+$/.test(date)) {
    const scale = date.length === 10 ? 9 : date.length === 13 ? 6 : date.length === 16 ? 3 : 0;
    if (scale === 0 && (date.length < 18 || date.length > 20)) return;
    const nanos = BigInt(date) * 10n ** BigInt(scale);
    return nanos > 0n && nanos <= maxUnixNanos ? nanos.toString() : undefined;
  }
  const ms = date === undefined ? NaN : Date.parse(date);
  if (!Number.isSafeInteger(ms) || ms < 0) return;
  const nanos = BigInt(ms) * 1_000_000n;
  return nanos <= maxUnixNanos ? nanos.toString() : undefined;
}

function copy(target: Record<string, ObservationValue>, key: string, value: ObservationValue | undefined) {
  if (target[key] == null && value != null) target[key] = value;
}

function failed(value: ObservationValue | undefined) {
  return value === false || value === 'false' || value === 'error' || value === 'failed' || value === 'failure';
}

function setOutput(values: Record<string, ObservationValue>, output: string | undefined) {
  copy(values, 'output', output);
  copy(values, 'agent_insight.framework.output', output);
}

function codeAgentDelegatedRun(value: ObservationValue | undefined) {
  const ids = new Set<string>();
  function collect(item: ObservationValue | undefined, depth: number) {
    if (depth > 4 || ids.size > 1 || item == null) return;
    if (typeof item === 'string') {
      if (item.length > 65_536 || !/^[\s]*[\[{]/.test(item)) return;
      try { collect(JSON.parse(item), depth + 1); } catch { /* Tool text has no structured identity. */ }
    } else if (Array.isArray(item)) {
      for (const nested of item) collect(nested, depth + 1);
    } else if (typeof item === 'object') {
      const record = object(item);
      for (const key of ['agentId', 'agent_id', 'subagent_session_id', 'session_id']) {
        const id = text(record[key]);
        if (id) ids.add(id.trim());
      }
      for (const nested of Object.values(record)) collect(nested, depth + 1);
    }
  }
  collect(value, 0);
  if (ids.size === 1) return [...ids][0];
}

function applyConversationEvent(framework: string, name: string, values: Record<string, ObservationValue>, body: Attributes) {
  const codeAgent = framework === 'codeagent';
  if (!codeAgent && (name === 'tool_result' || name === 'tool_decision')) {
    const parameters = bodyFields(values.tool_parameters ?? values.tool_input ?? body.tool_parameters ?? body.tool_input);
    copy(values, 'agent_insight.claude.subagent_type', text(parameters.subagent_type, parameters.subagentType));
  }
  if (name === 'user_prompt') {
    values.role = 'user';
    copy(values, 'input', text(values.prompt, body.prompt));
  } else if (name === (codeAgent ? 'api_response' : 'api_request') || name === 'api_error') {
    values['gen_ai.operation.name'] ??= 'chat';
    copy(values, 'gen_ai.request.model', text(values.model, values.model_id, values.model_version));
    normalizeTokenUsage(values);
    setOutput(values, text(values.response_text, values.response, body.response));
    if (name === 'api_error') values['otel.status_code'] = 'ERROR';
  } else if (name === 'assistant_response') {
    values.role = 'assistant';
    setOutput(values, text(values.response, values.response_text, values.content, body.response, body.content));
  } else if (codeAgent && name === 'tool_request') {
    copy(values, 'gen_ai.tool.name', text(values.function_name));
    copy(values, 'gen_ai.tool.call.id', text(values.tool_call_id));
    copy(values, 'gen_ai.tool.call.arguments', values.function_args);
  } else if (name === (codeAgent ? 'tool_response' : 'tool_result')) {
    values['gen_ai.operation.name'] ??= 'execute_tool';
    copy(values, 'gen_ai.tool.name', text(values.tool_name, values.function_name, body.tool_name));
    copy(values, 'gen_ai.tool.call.id', text(values.tool_use_id, values.tool_call_id, values.call_id, body.callId));
    copy(values, 'gen_ai.tool.call.arguments', values.tool_input ?? values.function_args);
    const result = values.result ?? values.output ?? values.response_body ?? values.response_text ?? values.tool_result ?? body.result;
    copy(values, 'gen_ai.tool.call.result', result);
    const tool = text(values['gen_ai.tool.name'])?.toLowerCase();
    if (codeAgent && (!tool || ['agent', 'task', 'subagent'].includes(tool))) {
      copy(values, 'agent_insight.codeagent.child_run_id', codeAgentDelegatedRun(values.response_body ?? result));
    }
    if (failed(values.success ?? values.result_status ?? values.status ?? body.status)) values['otel.status_code'] = 'ERROR';
  }
}

function messageText(value: ObservationValue | undefined) {
  if (typeof value === 'string') return text(value);
  if (!Array.isArray(value)) return;
  const blocks = value.map(object).filter(block => block.type === 'text').map(block => text(block.text, block.content)).filter(Boolean);
  return text(blocks.join('\n'));
}

function applyHarnessEvent(name: string, values: Record<string, ObservationValue>, body: Attributes) {
  const message = object(body.message);
  const source = object(message.source);
  const usage = object(body.usage);
  copy(values, 'agent_insight.dsh.turn', body.turn);
  copy(values, 'agent_insight.dsh.step', body.step);
  if (name === 'user/message' && object(body.source).kind === 'user') {
    values.role = 'user';
    copy(values, 'input', messageText(body.content));
  } else if (name === 'assistant/message') {
    values['gen_ai.operation.name'] ??= 'chat';
    copy(values, 'gen_ai.request.model', text(source.model, values.model));
    copy(values, 'gen_ai.usage.input_tokens', usage.inputTokens);
    copy(values, 'gen_ai.usage.output_tokens', usage.outputTokens);
    copy(values, 'gen_ai.usage.cache_read.input_tokens', usage.cacheReadTokens);
    setOutput(values, messageText(message.content));
  } else if (name === 'tool/call') {
    values['gen_ai.operation.name'] ??= 'execute_tool';
    copy(values, 'gen_ai.tool.name', text(body.name));
    copy(values, 'gen_ai.tool.call.id', text(body.callId));
    copy(values, 'gen_ai.tool.call.arguments', body.arguments);
  } else if (name === 'tool/result') {
    const blocks = Array.isArray(message.content) ? message.content.map(object) : [];
    copy(values, 'gen_ai.tool.call.id', text(source.callId, body.callId, message.toolCallId, blocks[0]?.toolCallId));
    copy(values, 'gen_ai.tool.call.result', blocks[0]?.content ?? body.result);
    if (blocks.some(block => block.isError === true)) values['otel.status_code'] = 'ERROR';
  } else if (name === 'turn/end' && object(body.reason).kind === 'error') values['otel.status_code'] = 'ERROR';
}

export function frameworkLogTraceId(context: WorkspaceContext, framework: string, sessionId: string) {
  return digest([context.projectId, context.workspaceId, context.principalId, framework, sessionId]).slice(0, 32);
}

export function deepSeekHarnessSession(spans: readonly ObservationSpan[]) {
  const sessions = new Set<string>(), parents = new Set<string>();
  for (const { attributes } of spans) {
    if (attributes['agent_insight.framework'] !== 'deepseek-harness' || attributes['agent_insight.source'] !== 'otlp-log') continue;
    const session = text(attributes['task.id']);
    const parent = text(attributes['session.parent_id']);
    if (session) sessions.add(session);
    if (parent) parents.add(parent);
  }
  const [sessionId] = sessions;
  const [parentId] = parents;
  if (sessions.size === 1 && parents.size <= 1) return { sessionId, parentId: parentId === sessionId ? undefined : parentId };
}

function spanFor(context: WorkspaceContext, log: ObservedLog): ObservationSpan | undefined {
  const framework = frameworkOf.get(log.framework.toLowerCase());
  if (!framework || !log.sessionId) return;
  let reported: Attributes;
  let body: ObservationValue | undefined;
  try {
    reported = decodeOtlpAttributes(log.payload.attributes);
    body = log.payload.body == null ? undefined : decodeOtlpValue(log.payload.body);
  } catch {
    return;
  }
  const rawEvent = text(reported['event.type'], reported['telemetry.op'], reported['event.name'], log.payload.eventName,
    typeof body === 'string' && /^[\w./-]+$/.test(body) ? body : undefined);
  const at = timestamp(log.payload, reported);
  if (!rawEvent || !at) return;
  const name = rawEvent.replace(/^claude_code\./, '');
  // Internal requests remain in raw Logs, outside the user-facing Trace and its totals.
  if (framework === 'claudecode' && (name === 'api_request' || name === 'api_error') &&
    logTimingPolicy(framework, logTraceSource)?.ignoredSources?.includes(String(reported.query_source))) return;
  const traceId = frameworkLogTraceId(context, framework, log.sessionId);
  const spanId = digest([traceId, name, at, reported, body]).slice(0, 16);
  const values: Record<string, ObservationValue> = { ...reported, 'agent_insight.framework': framework,
    'agent_insight.source': 'otlp-log', 'agent.name': text(reported['agent.name']) ?? labelOf.get(framework) ?? framework,
    'task.id': log.sessionId, 'event.name': name };
  copy(values, 'otel.log.trace_id', log.payload.traceId);
  copy(values, 'otel.log.span_id', log.payload.spanId);
  if (framework === 'deepseek-harness') applyHarnessEvent(name, values, bodyFields(body));
  else applyConversationEvent(framework, name, values, bodyFields(body));
  return { traceId, spanId, name, startTimeUnixNano: at, endTimeUnixNano: at, attributes: values };
}

export function projectFrameworkLogSpans(context: WorkspaceContext, logs: readonly ObservedLog[]): ObservationSpan[] {
  const spans = logs.flatMap(log => spanFor(context, log) ?? []);
  return [...new Map(spans.map(span => [span.traceId + span.spanId, span])).values()];
}


function claudeInvocation(attributes: Attributes) {
  return text(attributes['agent.id'], attributes.agent_id, attributes.subagent_id);
}

function claudePromptAgent(prompt: unknown, agent: unknown) {
  return typeof prompt === 'string' && prompt && typeof agent === 'string' && agent ? JSON.stringify([prompt, agent]) : undefined;
}

function registerClaudeAnchor(anchors: Map<string, string | null>, key: string | undefined, id: string) {
  if (key) anchors.set(key, anchors.has(key) ? null : id);
}

export function structureClaudeSubagents(spans: readonly ObservationSpan[], rootSpanId: string | undefined): readonly ObservationSpan[] {
  if (!rootSpanId) return spans;
  const agents = new Map<string, ObservationSpan>();
  const invocation = new Map<string, string | null>();
  const promptAgent = new Map<string, string | null>();
  const dispatches = new Map<string, Set<string>>();
  for (const span of spans) {
    const { attributes } = span;
    if (attributes['agent_insight.framework'] !== 'claudecode') continue;
    const tool = text(attributes['gen_ai.tool.name'], attributes.tool_name)?.toLowerCase();
    const dispatch = span.name === 'tool_result' || (span.name === 'tool_decision' && attributes.decision === 'accept');
    if (dispatch && (tool === 'agent' || tool === 'task')) {
      const kind = text(attributes['agent_insight.claude.subagent_type'],
        bodyFields(attributes.tool_parameters ?? attributes.tool_input).subagent_type);
      const key = claudePromptAgent(attributes['prompt.id'], kind);
      if (key) {
        const ids = dispatches.get(key) ?? new Set<string>();
        ids.add(text(attributes.tool_use_id, attributes['gen_ai.tool.call.id']) ?? span.spanId);
        dispatches.set(key, ids);
      }
    }
    if (span.name !== 'subagent_completed' || span.spanId === rootSpanId) continue;
    agents.set(span.spanId, { ...span, parentSpanId: span.parentSpanId ?? rootSpanId, endTimeUnixNano: span.endTimeUnixNano ?? span.startTimeUnixNano,
      attributes: { ...attributes, 'gen_ai.operation.name': 'invoke_agent', 'gen_ai.agent.name': text(attributes.agent_type) ?? span.name } });
    registerClaudeAnchor(invocation, claudeInvocation(attributes), span.spanId);
    registerClaudeAnchor(promptAgent, claudePromptAgent(attributes['prompt.id'], attributes.agent_type), span.spanId);
  }
  if (!agents.size) return spans;

  const resolved = spans.map(span => {
    if (span.spanId === rootSpanId || span.parentSpanId || agents.has(span.spanId) ||
        span.attributes['agent_insight.framework'] !== 'claudecode') return span;
    const { attributes } = span;
    const id = claudeInvocation(attributes);
    const source = text(attributes.query_source);
    const kind = source?.match(/^agent:[^:]+:(.+)$/)?.[1];
    const key = claudePromptAgent(attributes['prompt.id'], kind);
    const anchorId = id ? invocation.get(id) : key && (dispatches.get(key)?.size ?? 0) <= 1 ? promptAgent.get(key) : undefined;
    if (!anchorId) return span;
    const anchor = agents.get(anchorId)!;
    if (BigInt(span.startTimeUnixNano) < BigInt(anchor.startTimeUnixNano)) {
      agents.set(anchorId, { ...anchor, startTimeUnixNano: span.startTimeUnixNano });
    }
    return { ...span, parentSpanId: anchorId };
  });
  return resolved.map(span => agents.get(span.spanId) ?? span);
}
