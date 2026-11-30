import type { CollaborationEvent, CollaborationNode, CollaborationPage } from '../observation-relationships-service';
import type { ObservationSpan, ObservationTraceDetail } from '../trace-service';

type Data = Record<string, unknown>;
type NativeCall = { name: string; targets: Set<string>; failed: boolean; span: ObservationSpan; index: number };
const agentOperations = new Set(['invoke_agent', 'create_agent', 'execute_agent']);
const nativeTools = new Set(['task', 'spawn_agent', 'subagent']);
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
    if (!name || !nativeTools.has(name)) continue;
    const result = state.output ?? item.output ?? item.result;
    const targets = [
      ...targetIds(result), ...targetIds(state.input ?? fn.arguments ?? item.arguments), ...targetIds(state.metadata),
      ...(openCode ? openCodeTargets(result) : []),
    ];
    const key = text(item.id, item.callID) ?? String(index);
    const call = calls.get(key) ?? { name, targets: new Set<string>(), failed: false, span, index };
    for (const target of targets) call.targets.add(target);
    call.failed ||= failedStates.has(text(state.status, item.state) ?? '');
    calls.set(key, call);
  }
  return [...calls.values()];
}

export function buildNativeCollaboration(trace: ObservationTraceDetail, offset: number, limit: number): CollaborationPage {
  const spans = new Map(trace.spans.map(span => [span.spanId, span]));
  const root = spans.get(trace.rootSpanId ?? '') ?? trace.spans.find(span => !span.parentSpanId);
  const agents = new Map(trace.spans.filter(span =>
    span === root || typeof span.attributes.executionId === 'string' ||
    agentOperations.has(text(span.attributes['gen_ai.operation.name']) ?? ''),
  ).map(span => [span.spanId, span]));
  const nodes = new Map<string, CollaborationNode>();
  const aliases = new Map<string, string | null>();
  for (const span of agents.values()) {
    const { spanId, attributes } = span;
    nodes.set(spanId, { sessionId: spanId, name: text(attributes.subagentName, attributes.agentName, attributes['gen_ai.agent.name']) ?? span.name,
      traceResolution: 'resolved', traceId: trace.traceId, spanId });
    for (const alias of [attributes.taskId, attributes.agentSessionId, attributes.executionId, attributes.subagentSessionId, attributes['gen_ai.conversation.id']]) {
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
    const match = id && agents.has(id) ? id : id ? nearestAgent.get(id) : undefined;
    for (const key of visited) nearestAgent.set(key, match);
    return match;
  }

  const events: CollaborationEvent[] = [];
  const toolEdges = new Map<string, Set<string>>();
  for (const span of trace.spans) {
    const from = owner(span.spanId);
    if (!from) continue;
    const openCode = agents.get(from)?.attributes.framework === 'opencode';
    for (const item of readCalls(span, openCode)) {
      const [target] = item.targets;
      if (item.failed || item.targets.size !== 1 || !target) continue;
      const to = aliases.get(target) ?? 'session:' + target;
      if (from === to) continue;
      if (!nodes.has(to)) nodes.set(to, { sessionId: to, name: target, traceResolution: 'unresolved' });
      toolEdges.set(from, (toolEdges.get(from) ?? new Set()).add(to));
      events.push({ eventId: span.spanId + ':tool:' + item.index, fromSessionId: from, toSessionId: to,
        description: item.name, sources: ['trace'], fromAnchor: { status: 'confirmed', spanId: item.span.spanId } });
    }
  }
  for (const span of agents.values()) {
    const from = owner(span.parentSpanId);
    if (!from || from === span.spanId || toolEdges.get(from)?.has(span.spanId)) continue;
    events.push({ eventId: span.spanId + ':agent', fromSessionId: from, toSessionId: span.spanId,
      description: span.name, sources: ['trace'], fromAnchor: { status: 'confirmed', spanId: span.spanId } });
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
