import { createHash } from 'node:crypto';
import { structureClaudeSubagents } from '../adapters/framework-otlp-logs';
import type { ObservationSpan, ObservationValue } from '../interfaces/trace-service';
import { logTimingPolicy, logTraceSource } from './log-trace-timing';

const sourceKey = 'agent_insight.source';
const frameworkKey = 'agent_insight.framework';
const rootKey = 'agent_insight.conversation.root';
const toolKey = 'gen_ai.tool.name';
const callKey = 'gen_ai.tool.call.id';
const inputKey = 'gen_ai.tool.call.arguments';
const operationKey = 'gen_ai.operation.name';
const runKey = 'execution.agent_run_id';
const parentRunKey = 'execution.parent_agent_run_id';
const childRunKey = 'agent_insight.codeagent.child_run_id';
const claudeSubagentType = 'agent_insight.claude.subagent_type';
const delegateTools = new Set(['agent', 'task', 'subagent']);

export const conversationStructureEvents = [
  'user_prompt', 'assistant_response', 'api_request', 'api_response', 'api_error', 'tool_request', 'tool_response',
  'tool_result', 'tool_decision', 'subagent_completed', 'agent.start', 'agent.end', 'agent.stop',
] as const;

export const conversationStructureAttributes = [
  sourceKey, frameworkKey, rootKey, 'task.id', 'traceUser', 'agent.name', operationKey, 'kind', 'role',
  'duration_ms', 'query_source', 'prompt.id', 'request_id', 'inference_id', 'otel.log.trace_id', 'otel.log.span_id',
  'agent.id', 'agent_id', 'subagent_id', 'agent_type', 'agent.source', 'event.sequence', 'decision',
  toolKey, callKey, 'tool_name', 'function_name', 'tool_use_id', 'tool_call_id', claudeSubagentType,
  runKey, parentRunKey, childRunKey, 'execution.agent_id', 'agent_name', 'otel.status_code', 'success', 'result_status',
] as const;

type Fields = ObservationSpan['attributes'];
type Framework = 'claudecode' | 'codeagent';

export function isConversationLog({ attributes }: ObservationSpan) {
  return attributes[sourceKey] === logTraceSource &&
    (attributes[frameworkKey] === 'claudecode' || attributes[frameworkKey] === 'codeagent');
}

function text(...values: unknown[]) {
  return values.find((value): value is string => typeof value === 'string' && value.trim().length > 0);
}

function eventOrder(a: ObservationSpan, b: ObservationSpan) {
  const time = BigInt(a.startTimeUnixNano) - BigInt(b.startTimeUnixNano);
  return time < 0n ? -1 : time > 0n ? 1 : a.spanId.localeCompare(b.spanId);
}

function stableId(traceId: string, framework: Framework, key: string) {
  return createHash('sha256').update(JSON.stringify([traceId, framework, key])).digest('hex').slice(0, 16);
}

function fields(value: unknown): Record<string, unknown> {
  if (typeof value === 'string') {
    if (value.length > 4096 || !value.trimStart().startsWith('{')) return {};
    try { value = JSON.parse(value); } catch { return {}; }
  }
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

function invocation(attributes: Fields) {
  return text(attributes['agent.id'], attributes.agent_id, attributes.subagent_id);
}

function toolName(attributes: Fields) {
  return text(attributes[toolKey], attributes.tool_name, attributes.function_name);
}

function toolId(attributes: Fields) {
  return text(attributes[callKey], attributes.tool_use_id, attributes.tool_call_id);
}

function scope(prompt: string, key: string) {
  return JSON.stringify([prompt, key]);
}

function nativeSpanKey(attributes: Fields) {
  const span = text(attributes['otel.log.span_id']);
  return span ? scope(text(attributes['otel.log.trace_id']) ?? 'span', span) : undefined;
}

function rememberUnique<T>(map: Map<string, T | null>, key: string | undefined, value: T) {
  if (key) map.set(key, map.has(key) && map.get(key) !== value ? null : value);
}

function nativeDuration(attributes: Fields) {
  const value = attributes.duration_ms;
  const ms = typeof value === 'string' && /^\d+(?:\.\d+)?$/.test(value) ? Number(value) : value;
  const ns = typeof ms === 'number' ? Math.round(ms * 1_000_000) : NaN;
  return Number.isSafeInteger(ns) && ns >= 0 ? BigInt(ns) : undefined;
}

function measuredCompletion(event: ObservationSpan): ObservationSpan {
  if (event.endTimeUnixNano && event.startTimeUnixNano !== event.endTimeUnixNano) return event;
  const finish = BigInt(event.startTimeUnixNano);
  const duration = nativeDuration(event.attributes);
  if (duration === undefined || duration > finish) return { ...event, endTimeUnixNano: undefined };
  return { ...event, startTimeUnixNano: String(finish - duration), endTimeUnixNano: event.startTimeUnixNano };
}

function contains(interval: ObservationSpan, event: ObservationSpan) {
  return interval.endTimeUnixNano !== undefined &&
    BigInt(event.startTimeUnixNano) >= BigInt(interval.startTimeUnixNano) &&
    BigInt(event.endTimeUnixNano ?? event.startTimeUnixNano) <= BigInt(interval.endTimeUnixNano);
}

function claudeProjection(events: readonly ObservationSpan[], rootSpanId: string) {
  const timed = events.map(event => ['api_request', 'api_error', 'tool_result', 'subagent_completed'].includes(event.name)
    ? measuredCompletion(event) : event);
  const delegationById = new Map<string, ObservationSpan | null>();
  const delegationByType = new Map<string, ObservationSpan | null>();
  const dispatchByPrompt = new Map<string, string | null>();
  for (const event of timed) {
    const decision = event.name === 'tool_decision' && event.attributes.decision === 'accept';
    if ((!decision && event.name !== 'tool_result') || !delegateTools.has(toolName(event.attributes)?.toLowerCase() ?? '') ||
        event.attributes['otel.status_code'] === 'ERROR') continue;
    const prompt = text(event.attributes['prompt.id']);
    const id = toolId(event.attributes);
    rememberUnique(dispatchByPrompt, prompt, id ?? event.spanId);
    if (decision) continue;
    const type = text(event.attributes[claudeSubagentType], fields(event.attributes.tool_parameters).subagent_type,
      fields(event.attributes.tool_input).subagent_type);
    if (id) rememberUnique(delegationById, id, event);
    if (prompt && type) rememberUnique(delegationByType, scope(prompt, type), event);
  }
  const shaped = structureClaudeSubagents(timed, rootSpanId);
  const childByPrompt = new Map<string, ObservationSpan[]>();
  const owned = shaped.map(event => {
    if (event.name !== 'subagent_completed') return event;
    const prompt = text(event.attributes['prompt.id']);
    const type = text(event.attributes.agent_type);
    const id = toolId(event.attributes);
    const delegation = id ? delegationById.get(id) : prompt && type ? delegationByType.get(scope(prompt, type)) : undefined;
    const childInvocation = invocation(event.attributes);
    if (!delegation || (prompt && text(delegation.attributes['prompt.id']) !== prompt) ||
        (childInvocation && invocation(delegation.attributes) === childInvocation) ||
        (!id && !contains(delegation, event))) return event;
    const child = { ...event, parentSpanId: delegation.spanId };
    const origin = text(event.attributes['agent.source']);
    if (prompt && origin && !['built-in', 'builtin'].includes(origin)) {
      const children = childByPrompt.get(prompt) ?? [];
      children.push(child);
      childByPrompt.set(prompt, children);
    }
    return child;
  });
  const requests = new Map<string, string | null>();
  const withChildModels = owned.map(event => {
    if (!['api_request', 'api_error', 'assistant_response'].includes(event.name)) return event;
    const prompt = text(event.attributes['prompt.id']);
    const children = prompt && dispatchByPrompt.get(prompt) && event.attributes.query_source === 'agent:custom' && !invocation(event.attributes)
      ? (childByPrompt.get(prompt) ?? []).filter(child => contains(child, event)) : [];
    const parentSpanId = event.parentSpanId ?? (children.length === 1 ? children[0].spanId : undefined);
    const request = text(event.attributes.request_id);
    if (prompt && request) rememberUnique(requests, scope(prompt, request), parentSpanId ?? rootSpanId);
    return { ...event, parentSpanId };
  });
  return withChildModels.map(event => {
    if (event.parentSpanId || event.name !== 'tool_result' || delegateTools.has(toolName(event.attributes)?.toLowerCase() ?? '')) return event;
    const prompt = text(event.attributes['prompt.id']);
    const request = text(event.attributes.request_id);
    const parentSpanId = prompt && request ? requests.get(scope(prompt, request)) : undefined;
    return parentSpanId ? { ...event, parentSpanId } : event;
  });
}

type EventPair = { start?: ObservationSpan | null; finish?: ObservationSpan | null };

function addPair(pairs: Map<string, EventPair>, key: string | undefined, phase: keyof EventPair, event: ObservationSpan) {
  if (!key) return;
  const pair = pairs.get(key) ?? {};
  pair[phase] = pair[phase] === undefined ? event : null;
  pairs.set(key, pair);
}

function codeAgentProjection(events: readonly ObservationSpan[], rootSpanId: string) {
  const session = text(events.find(event => text(event.attributes['task.id']))?.attributes['task.id']) ?? events[0].traceId;
  const mainRunCandidates = new Set(events.flatMap(({ attributes }) => {
    const run = text(attributes[runKey]);
    return run && !text(attributes[parentRunKey]) && text(attributes['execution.agent_id'], attributes.agent_id) === 'main' ? [run] : [];
  }));
  const mainRun = mainRunCandidates.size === 1 ? mainRunCandidates.values().next().value : undefined;
  const canonicalRun = (id?: string) => id && id === mainRun ? session : id;
  const runOf = ({ attributes }: ObservationSpan) =>
    canonicalRun(text(attributes[runKey], text(attributes[parentRunKey]) ? attributes.agent_id : undefined)) ?? session;
  const ignoredSources = logTimingPolicy('codeagent', logTraceSource)?.ignoredSources ?? [];
  const backgroundRuns = new Set(events.filter(event => event.name === 'api_request' &&
    runOf(event) !== session && canonicalRun(text(event.attributes[parentRunKey])) === session &&
    ignoredSources.includes(String(event.attributes.query_source))).map(runOf));
  const modelPairs = new Map<string, EventPair>();
  const toolPairs = new Map<string, EventPair>();
  const byRun = new Map<string, ObservationSpan[]>();
  const parentRuns = new Map<string, string | null>();
  const childrenByTool = new Map<string, ObservationSpan | null>();
  function recordDelegation(event: ObservationSpan, request?: ObservationSpan) {
    const child = text(event.attributes[childRunKey]);
    const name = toolName(event.attributes) ?? (request && toolName(request.attributes));
    if (child && delegateTools.has(name?.toLowerCase() ?? '') && event.attributes['otel.status_code'] !== 'ERROR') {
      rememberUnique(childrenByTool, scope(runOf(event), child), event);
    }
  }
  for (const event of events) {
    const run = runOf(event);
    const parent = canonicalRun(text(event.attributes[parentRunKey]));
    if (run !== session && !backgroundRuns.has(run)) {
      const entries = byRun.get(run) ?? [];
      entries.push(event);
      byRun.set(run, entries);
      if (parent) rememberUnique(parentRuns, run, parent);
    }
    if (event.name === 'api_request' || event.name === 'api_response' || event.name === 'api_error') {
      const inference = text(event.attributes.inference_id);
      const correlation = inference ? scope('inference', inference) : nativeSpanKey(event.attributes);
      addPair(modelPairs, correlation ? scope(run, correlation) : undefined, event.name === 'api_request' ? 'start' : 'finish', event);
    }
    if (event.name === 'tool_request' || event.name === 'tool_response') {
      const tool = toolId(event.attributes);
      const correlation = tool ? scope('call', tool) : nativeSpanKey(event.attributes);
      addPair(toolPairs, correlation ? scope(run, correlation) : undefined, event.name === 'tool_request' ? 'start' : 'finish', event);
      if (event.name === 'tool_response') recordDelegation(event);
    }
  }
  for (const { start, finish } of toolPairs.values()) {
    if (start && finish && BigInt(start.startTimeUnixNano) <= BigInt(finish.startTimeUnixNano)) recordDelegation(finish, start);
  }

  const projected = new Map<string, ObservationSpan>();
  const synthetic: ObservationSpan[] = [];
  const confirmedRuns = new Map([[session, rootSpanId]]);
  const pending = new Set(byRun.keys());
  let progressed = true;
  while (progressed) {
    progressed = false;
    for (const id of pending) {
      const parent = parentRuns.get(id);
      const caller = parent ? confirmedRuns.get(parent) : undefined;
      if (!parent || !caller) continue;
      const run = byRun.get(id)!;
      const start = run.find(event => event.name === 'agent.start');
      let complete: ObservationSpan | undefined;
      for (const event of run) {
        if (event.name === 'agent.end' || event.name === 'agent.stop') complete = event;
      }
      const delegation = childrenByTool.get(scope(parent, id));
      const named = run.find(event => text(event.attributes.agent_name, event.attributes['execution.agent_id']));
      const name = text(named?.attributes.agent_name, named?.attributes['execution.agent_id']) ?? 'Subagent';
      const beginning = start ?? run[0];
      const finish = complete && BigInt(complete.startTimeUnixNano) >= BigInt(beginning.startTimeUnixNano)
        ? complete.startTimeUnixNano : undefined;
      const spanId = start?.spanId ?? stableId(run[0].traceId, 'codeagent', id);
      const agent: ObservationSpan = {
        ...beginning, spanId, name, parentSpanId: delegation?.spanId ?? caller, endTimeUnixNano: finish,
        attributes: { ...(start?.attributes ?? run[0].attributes), kind: 'agent', [operationKey]: 'invoke_agent',
          'gen_ai.agent.name': name, 'agent.name': name },
      };
      if (!start) {
        synthetic.push(agent);
      } else {
        projected.set(spanId, agent);
      }
      confirmedRuns.set(id, spanId);
      pending.delete(id);
      progressed = true;
    }
  }

  for (const pairs of [modelPairs, toolPairs]) {
    for (const { start, finish } of pairs.values()) {
      if (!start || !finish || BigInt(start.startTimeUnixNano) > BigInt(finish.startTimeUnixNano)) continue;
      if (finish.startTimeUnixNano !== finish.endTimeUnixNano && finish.endTimeUnixNano !== undefined) continue;
      const attributes = { ...finish.attributes };
      if (pairs === toolPairs) {
        for (const key of [toolKey, callKey, inputKey]) attributes[key] ??= start.attributes[key];
        attributes[operationKey] ??= 'execute_tool';
      }
      projected.set(finish.spanId, { ...finish, startTimeUnixNano: start.startTimeUnixNano,
        endTimeUnixNano: finish.startTimeUnixNano, attributes });
      projected.set(start.spanId, { ...start, parentSpanId: finish.spanId });
    }
  }
  return { synthetic, backgroundRuns, spans: events.map(event => {
    const known = projected.get(event.spanId);
    const fallsUnder = confirmedRuns.get(runOf(event));
    if (known) return { ...known, parentSpanId: known.parentSpanId ?? event.parentSpanId ?? fallsUnder };
    const parentSpanId = event.parentSpanId ?? fallsUnder;
    const unknown = ['api_response', 'api_error', 'tool_response'].includes(event.name) && event.endTimeUnixNano === event.startTimeUnixNano;
    return { ...event, parentSpanId, ...(unknown && { endTimeUnixNano: undefined }) };
  }) };
}

export function presentConversationLogTrace(rows: readonly ObservationSpan[], structure?: readonly ObservationSpan[], focus?: string) {
  const events = [...new Map([...(structure ?? []), ...rows].filter(isConversationLog).map(span => [span.spanId, span])).values()]
    .sort(eventOrder);
  if (!events.length) return;
  const priorRoot = events.find(span => span.attributes[rootKey] === true);
  if (priorRoot) {
    const visible = rows.some(span => span.spanId === priorRoot.spanId);
    return { rootSpanId: priorRoot.spanId, spans: visible ? rows : [priorRoot, ...rows], added: 0 };
  }
  const first = events[0];
  const framework = first.attributes[frameworkKey] as Framework;
  const name = framework === 'claudecode' ? 'Claude Code' : 'CodeAgent';
  const rootSpanId = stableId(first.traceId, framework, 'root');
  const { spans: shaped, synthetic, backgroundRuns } = framework === 'claudecode'
    ? { spans: claudeProjection(events, rootSpanId), synthetic: [], backgroundRuns: new Set<string>() }
    : codeAgentProjection(events, rootSpanId);
  const normalized = shaped.map(event => ({ ...event, parentSpanId: event.parentSpanId ?? rootSpanId }));
  const byId = new Map([...normalized, ...synthetic].map(span => [span.spanId, span]));
  const ignored = logTimingPolicy(framework, logTraceSource)?.ignoredSources ?? [];
  const input = normalized.find(event => event.parentSpanId === rootSpanId && event.attributes.role === 'user')?.attributes.input;
  let output: ObservationValue | undefined;
  for (const event of normalized) {
    if (event.parentSpanId === rootSpanId && text(event.attributes.output) &&
        !ignored.includes(String(event.attributes.query_source)) &&
        !backgroundRuns.has(String(event.attributes[runKey]))) output = event.attributes.output;
  }
  const earliest = normalized.reduce((at, event) => BigInt(event.startTimeUnixNano) < BigInt(at) ? event.startTimeUnixNano : at,
    first.startTimeUnixNano);
  const latest = normalized.reduce((at, event) => {
    const last = event.endTimeUnixNano ?? event.startTimeUnixNano;
    return BigInt(last) > BigInt(at) ? last : at;
  }, events.at(-1)!.startTimeUnixNano);
  const attributes: Record<string, ObservationValue> = {
    [rootKey]: true, [sourceKey]: logTraceSource, [frameworkKey]: framework,
    kind: 'agent', [operationKey]: 'invoke_agent', 'agent.name': name, 'gen_ai.agent.name': name,
  };
  for (const key of ['task.id', 'traceUser']) {
    const value = first.attributes[key];
    if (value !== undefined) attributes[key] = value;
  }
  if (input !== undefined) attributes.input = input;
  if (output !== undefined) attributes.output = output;
  const root: ObservationSpan = { traceId: first.traceId, spanId: rootSpanId, name,
    startTimeUnixNano: earliest, endTimeUnixNano: latest, attributes };
  const visible = new Map(rows.map(span => [span.spanId, byId.get(span.spanId) ?? span]));
  const focusedAgent = synthetic.find(span => span.spanId === focus);
  if (focusedAgent) visible.set(focusedAgent.spanId, focusedAgent);
  for (const event of visible.values()) {
    const parent = event.parentSpanId && byId.get(event.parentSpanId);
    if (parent && !visible.has(parent.spanId)) visible.set(parent.spanId, parent);
  }
  return { rootSpanId, spans: [root, ...visible.values()], added: synthetic.length + 1 };
}
