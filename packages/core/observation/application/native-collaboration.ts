import { isJiuwenInternalAgentSpan } from '../adapters/jiuwen-otlp';
import type { CollaborationEvent, CollaborationNode, CollaborationPage } from '../interfaces/observation-relationships-service';
import type { ObservationSpan, ObservationTraceDetail } from '../interfaces/trace-service';
import type { RelatedLogTrace } from '../interfaces/internal/native-collaboration';

type Data = Record<string, unknown>;
type NativeCall = { name: string; targets: Set<string>; jiuwenSpawn: boolean; failed: boolean; span: ObservationSpan; index: number };
const agentOperations = new Set(['invoke_agent', 'create_agent', 'execute_agent']);
const nativeTools = new Set(['agent', 'task', 'spawn_agent', 'subagent', 'subagent_fork', 'sessions_spawn', 'delegate_task']);
const failedStates = new Set(['error', 'failed', 'cancelled']);

function record(value: unknown): Data {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Data : {};
}

function decoded(value: unknown): unknown {
  if (typeof value !== 'string') return value;
  try { return JSON.parse(value); } catch { return undefined; }
}

function text(...values: unknown[]): string | undefined {
  return values.find((value): value is string => typeof value === 'string' && Boolean(value.trim()));
}

function targetIds(input: unknown, depth = 0): string[] {
  if (depth > 3) return [];
  const value = decoded(input);
  if (Array.isArray(value)) return value.flatMap(item => targetIds(item, depth + 1));
  const item = record(value);
  const keys = ['session_id', 'sessionId', 'subagent_session_id', 'subagentSessionId'];
  return [
    ...keys.flatMap(key => text(item[key]) ?? []),
    ...['data', 'result', 'output'].flatMap(key => targetIds(item[key], depth + 1)),
  ];
}

function openCodeTargets(output: unknown): string[] {
  if (typeof output !== 'string') return [];
  const header = output.match(/^\s*task_id:[\t ]*(ses_[A-Za-z0-9_-]+)(?=[\t ]*(?:\(|\r?\n|$))/);
  const envelope = output.match(/^\s*<task id="(ses_[A-Za-z0-9_-]+)" state="(?:running|completed|error)">[\s\S]*<\/task>\s*$/);
  if (envelope) return [envelope[1]];
  const tail = /<task_result\b/i.test(output) ? null : output.match(/(?:^|\n)<task_metadata>\s*\n[\t ]*session_id:[\t ]*(ses_[A-Za-z0-9_-]+)[\t ]*\r?\n<\/task_metadata>\s*$/i);
  return [header?.[1], tail?.[1]].flatMap(id => id ?? []);
}

function llamaInstance(span: ObservationSpan) {
  const { attributes } = span;
  if (text(attributes['agent_insight.framework'], attributes['agent.insight.framework']) === 'llamaindex') {
    return text(attributes['agent.instance.id']);
  }
}

function readCalls(span: ObservationSpan, openCode: boolean): NativeCall[] {
  const interaction = record(span.attributes.interaction);
  const tools = Array.isArray(interaction.tool_calls) ? interaction.tool_calls : [];
  const parts = Array.isArray(interaction.parts) ? interaction.parts.filter(part => record(part).type === 'tool') : [];
  const spanTool = span.attributes['gen_ai.operation.name'] === 'execute_tool' ? [{
    name: span.attributes['gen_ai.tool.name'],
    id: span.attributes['gen_ai.tool.call.id'],
    arguments: span.attributes['gen_ai.tool.call.arguments'],
    result: span.attributes['gen_ai.tool.call.result'],
    state: span.attributes['otel.status_code'] === 'ERROR' ? 'error' : undefined,
  }] : [];
  const calls = new Map<string, NativeCall>();
  for (const [index, value] of [...tools, ...parts, ...spanTool].entries()) {
    const item = record(value);
    const fn = record(item.function);
    const state = record(item.state);
    const name = text(item.tool, fn.name, item.name);
    if (!name) continue;
    const jiuwenSpawn = name === 'subagent_spawn' && Boolean(text(span.attributes['openjiuwen.execution.subject.id']));
    if (!jiuwenSpawn && !nativeTools.has(name.toLowerCase())) continue;
    const result = state.output ?? item.output ?? item.result;
    const confirmation = jiuwenSpawn ? record(decoded(result)) : undefined;
    if (confirmation && confirmation.success !== true) continue;
    const child = record(confirmation?.data);
    const targets = jiuwenSpawn ? [text(child.subagent_id, child.sub_session_id)].flatMap(id => id ?? []) : [
      ...targetIds(result), ...targetIds(state.input ?? fn.arguments ?? item.arguments), ...targetIds(state.metadata),
      ...(openCode ? openCodeTargets(result) : []),
    ];
    const key = text(item.id, item.callID) ?? String(index);
    const call = calls.get(key) ?? { name, targets: new Set<string>(), jiuwenSpawn, failed: false, span, index };
    for (const target of targets) call.targets.add(target);
    call.failed ||= failedStates.has(text(state.status, item.state) ?? '');
    calls.set(key, call);
  }
  return [...calls.values()];
}

export function buildNativeCollaboration(trace: ObservationTraceDetail, offset: number, limit: number,
  related: readonly RelatedLogTrace[] = []): CollaborationPage {
  const spans = new Map(trace.spans.map(span => [span.spanId, span]));
  const root = spans.get(trace.rootSpanId ?? '') ?? trace.spans.find(span => !span.parentSpanId);
  const agents = new Map(trace.spans.filter(span =>
    span === root || (!isJiuwenInternalAgentSpan(span) && (typeof span.attributes.executionId === 'string' ||
      agentOperations.has(text(span.attributes['gen_ai.operation.name']) ?? '') ||
      text(span.attributes['openinference.span.kind'])?.toUpperCase() === 'AGENT')),
  ).map(span => [span.spanId, span]));
  const llamaInstances = new Map<string, ObservationSpan>();
  for (const span of agents.values()) {
    if (span === root) continue;
    const instance = llamaInstance(span);
    if (!instance) continue;
    const selected = llamaInstances.get(instance);
    if (!selected || BigInt(span.startTimeUnixNano) < BigInt(selected.startTimeUnixNano) ||
        (span.startTimeUnixNano === selected.startTimeUnixNano && span.spanId < selected.spanId)) llamaInstances.set(instance, span);
  }
  function agentNode(span: ObservationSpan) {
    const id = span === root ? undefined : llamaInstance(span);
    return id ? llamaInstances.get(id) ?? span : span;
  }

  const nodes = new Map<string, CollaborationNode>();
  const aliases = new Map<string, string | null>();
  for (const span of agents.values()) {
    const { spanId, attributes } = agentNode(span);
    nodes.set(spanId, { sessionId: spanId, name: text(attributes.subagentName, span === root ? undefined : attributes['openjiuwen.execution.subject.display_name'], attributes.agentName, attributes['gen_ai.agent.name'],
      attributes['pi.subagent.name'], attributes['hermes.agent.name'], attributes['agent.name']) ?? span.name,
      traceResolution: 'resolved', traceId: trace.traceId, spanId });
    for (const alias of [attributes['hermes.session_id'], attributes.taskId, attributes.agentSessionId, attributes.executionId, attributes.subagentSessionId, attributes['gen_ai.conversation.id'],
      attributes['openjiuwen.execution.subject.session_id']]) {
      if (typeof alias !== 'string' || !alias) continue;
      aliases.set(alias, !aliases.has(alias) || aliases.get(alias) === spanId ? spanId : null);
    }
  }

  const nearestAgent = new Map<string, string | undefined>();
  function owner(spanId: string | undefined): string | undefined {
    const visited = new Set<string>();
    let id = spanId;
    while (id && !agents.has(id) && !nearestAgent.has(id) && !visited.has(id)) {
      visited.add(id);
      id = spans.get(id)?.parentSpanId;
    }
    const agent = id ? agents.get(id) : undefined;
    const match = agent ? agentNode(agent).spanId : id ? nearestAgent.get(id) : undefined;
    for (const key of visited) nearestAgent.set(key, match);
    return match;
  }

  const events: CollaborationEvent[] = [];
  const toolEdges = new Map<string, Set<string>>();
  for (const span of trace.spans) {
    const from = owner(span.spanId);
    if (!from) continue;
    const attributes = agents.get(from)?.attributes;
    const framework = text(attributes?.framework, attributes?.['agent_insight.framework']);
    const openCode = framework === 'opencode';
    if (framework === 'llamaindex' && span.name === 'AgentWorkflow.call_tool' &&
        text(span.attributes['gen_ai.tool.name'], span.attributes['tool.name']) === 'handoff' &&
        span.attributes['otel.status_code'] !== 'ERROR') {
      const args = record(decoded(span.attributes['gen_ai.tool.call.arguments'] ?? span.attributes['tool.arguments']));
      const targetName = text(args.to_agent);
      const candidates = targetName ? [...llamaInstances.values()].filter(candidate =>
        candidate.parentSpanId === span.parentSpanId && candidate.attributes['agent.name'] === targetName) : [];
      const to = candidates.length === 1 ? candidates[0].spanId : undefined;
      if (to && from !== to && !toolEdges.get(from)?.has(to)) {
        toolEdges.set(from, (toolEdges.get(from) ?? new Set()).add(to));
        events.push({ eventId: span.spanId + ':handoff', fromSessionId: from, toSessionId: to, description: 'handoff',
          sources: ['trace'], fromAnchor: { status: 'confirmed', spanId: span.spanId } });
      }
    }
    for (const item of readCalls(span, openCode)) {
      const [target] = item.targets;
      if (item.failed || item.targets.size !== 1 || !target) continue;
      const resolved = aliases.get(target);
      if (item.jiuwenSpawn) {
        const child = resolved ? agents.get(resolved)?.attributes : undefined;
        const caller = attributes?.['openjiuwen.execution.subject.id'];
        if (!caller || child?.['openjiuwen.execution.subject.kind'] !== 'subagent' ||
            child['openjiuwen.execution.subject.parent_id'] !== caller) continue;
      }
      const to = resolved ?? 'session:' + target;
      if (from === to || toolEdges.get(from)?.has(to)) continue;
      if (!nodes.has(to)) nodes.set(to, { sessionId: to, name: target, traceResolution: 'unresolved' });
      toolEdges.set(from, (toolEdges.get(from) ?? new Set()).add(to));
      events.push({ eventId: span.spanId + ':tool:' + item.index, fromSessionId: from, toSessionId: to,
        description: item.name, sources: ['trace'], fromAnchor: { status: 'confirmed', spanId: item.span.spanId } });
    }
  }
  for (const span of agents.values()) {
    if (agentNode(span) !== span) continue;
    const from = owner(span.parentSpanId);
    if (!from || from === span.spanId || toolEdges.get(from)?.has(span.spanId)) continue;
    const parent = spans.get(span.parentSpanId ?? '');
    const toolName = text(parent?.attributes['gen_ai.tool.name'], parent?.attributes['tool.name']);
    const delegation = parent && toolName && (parent.attributes.kind === 'task' || nativeTools.has(toolName.toLowerCase()));
    events.push({ eventId: span.spanId + ':agent', fromSessionId: from, toSessionId: span.spanId,
      description: delegation ? toolName : span.name, sources: ['trace'],
      fromAnchor: { status: 'confirmed', spanId: delegation ? parent.spanId : span.spanId } });
  }

  if (root) {
    for (const item of related) {
      const other = item.trace;
      if (!other.rootSpanId) continue;
      const remote = 'trace:' + other.traceId;
      const ancestor = item.direction === 'parent';
      const fromSessionId = ancestor ? remote : root.spanId;
      const toSessionId = ancestor ? root.spanId : remote;
      const attributes = other.spans.find(span => span.spanId === other.rootSpanId)?.attributes;
      nodes.set(remote, { sessionId: remote, name: text(attributes?.['gen_ai.agent.name'], attributes?.['task.id']) ?? other.name,
        traceResolution: 'resolved', traceId: other.traceId, spanId: other.rootSpanId });
      events.push({ eventId: fromSessionId + ':session-parent:' + toSessionId, fromSessionId, toSessionId,
        description: 'subagent', sources: ['trace'], fromAnchor: { status: 'confirmed', spanId: ancestor ? other.rootSpanId : root.spanId } });
    }
  }

  const automaticEvents = events.slice(offset, offset + limit);
  const display = new Set(root ? [root.spanId] : []);
  for (const event of automaticEvents) { display.add(event.fromSessionId); display.add(event.toSessionId); }
  if (!events.length) for (const id of [...nodes.keys()].slice(0, limit)) display.add(id);
  const pageNodes = [...nodes.values()].filter(node => display.has(node.sessionId));
  return {
    collaborationId: trace.traceId,
    nodes: pageNodes,
    events: [], automaticEvents, total: events.length,
    nextOffset: offset + limit < events.length ? offset + limit : null,
    resolutionComplete: pageNodes.every(node => node.traceResolution === 'resolved'),
  };
}
