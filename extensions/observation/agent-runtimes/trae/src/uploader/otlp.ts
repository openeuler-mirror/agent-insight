import { createHash } from 'node:crypto';
import type { SessionState, SpoolEvent } from './spool';

type Fields = Record<string, unknown>;
type Attributes = Record<string, string | number | boolean | undefined>;
type TraceStatus = 'in_progress' | 'completed' | 'failed' | 'interrupted';
type CapturedEvent = SpoolEvent & { at: number; payload: Fields };
type Attribute = { key: string; value: { stringValue: string } | { intValue: string } | { boolValue: boolean } };
type Span = {
  traceId: string;
  spanId: string;
  parentSpanId?: string;
  name: string;
  startTimeUnixNano: string;
  endTimeUnixNano?: string;
  attributes: Attribute[];
  status?: { code: 2; message: string };
};

type ToolCall = {
  id: string;
  start?: CapturedEvent;
  end?: CapturedEvent;
  detailStart?: CapturedEvent;
  detailEnd?: CapturedEvent;
};

const hash = (value: unknown, length: number) => createHash('sha256').update(JSON.stringify(value)).digest('hex').slice(0, length);
const nanos = (milliseconds: number) => String(BigInt(milliseconds) * 1_000_000n);
const record = (value: unknown): Fields => value && typeof value === 'object' && !Array.isArray(value) ? value as Fields : {};
const text = (...values: unknown[]) => values.find(value => typeof value === 'string' && value.trim()) as string | undefined;
const count = (value: unknown) => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : undefined;

function encodeAttributes(attributes: Attributes): Attribute[] {
  const encoded: Attribute[] = [];
  for (const [key, value] of Object.entries(attributes)) {
    if (typeof value === 'string') encoded.push({ key, value: { stringValue: value } });
    if (typeof value === 'number') encoded.push({ key, value: { intValue: String(value) } });
    if (typeof value === 'boolean') encoded.push({ key, value: { boolValue: value } });
  }
  return encoded;
}

function eventsOf(state: SessionState) {
  return state.events.flatMap(event => {
    const at = Date.parse(event.t);
    return Number.isSafeInteger(at) && at >= 0 && at <= 18_446_744_073_709 ? [{ ...event, at, payload: record(event.payload) }] : [];
  }).sort((left, right) => left.at - right.at);
}

function agentIdentity(state: SessionState) {
  return text(state.start?.agent_id, state.events.find(event => text(event.agent_id))?.agent_id);
}

function endpointOf(call: ToolCall) {
  const start = call.start ?? call.detailStart;
  const end = call.end ?? call.detailEnd;
  const fields = { ...start?.payload, ...call.detailStart?.payload, ...call.detailEnd?.payload, ...end?.payload };
  const name = text(fields.toolName, fields.llm_tool_name, fields.skillName) ?? 'Tool';
  const startedAt = start?.at ?? Math.max(0, end!.at - (count(fields.latencyMs) ?? 0));
  return { start, end, fields, name, startedAt };
}

function collectCalls(events: readonly CapturedEvent[]) {
  const calls = new Map<string, ToolCall>();
  for (const event of events) {
    const phase = /^(tool|skill|mcp)\.call\.(start|end)$/.exec(event.kind);
    if (!phase) continue;
    const id = text(event.payload.toolUseId, event.trace_id?.replace(/^(?:tool|skill|mcp)_/, ''));
    if (!id) continue;
    const call = calls.get(id) ?? { id };
    if (phase[1] === 'tool') {
      if (phase[2] === 'start') call.start ??= event;
      else call.end = event;
    } else if (phase[2] === 'start') call.detailStart ??= event;
    else call.detailEnd = event;
    calls.set(id, call);
  }
  return [...calls.values()];
}

function sessionStatus(events: readonly CapturedEvent[]) {
  let status: TraceStatus = 'in_progress';
  let endedAt: number | undefined;
  for (const event of events) {
    if (event.kind === 'agent.prompt') {
      status = 'in_progress';
      endedAt = undefined;
    }
    if (['agent.response', 'agent.session.stop', 'agent.subagent.end'].includes(event.kind)) {
      const reported = event.payload.status;
      if (reported === 'failed' || reported === 'interrupted') status = reported;
      else if (reported === 'cancelled') status = 'interrupted';
      else if (status === 'in_progress') status = 'completed';
      endedAt = event.at;
    }
  }
  return { status, endedAt };
}

export function encodeTraeTrace(
  scope: string, sessionId: string, sessions: ReadonlyMap<string, SessionState>,
  options: { maxContentLength?: number; modelName?: string } = {},
) {
  const traceId = hash([scope, 'trae', sessionId], 32);
  const id = (...parts: unknown[]) => hash([traceId, ...parts], 16);
  const agentId = (session: string) => id('agent', session);
  const spans: Span[] = [];
  const contentLimit = options.maxContentLength ?? 20_000;
  const bounded = (value: string | undefined, limit = contentLimit) =>
    value && value.length > limit ? value.slice(0, Math.max(0, limit - 3)) + '...' : value;
  const serialized = (value: unknown) => bounded(typeof value === 'string' ? value : JSON.stringify(value));
  const append = (
    spanId: string, name: string, from: number, to: number | undefined, attributes: Attributes, parentSpanId?: string, error?: string,
  ) => {
    spans.push({ traceId, spanId, name, startTimeUnixNano: nanos(from), attributes: encodeAttributes(attributes),
      ...(to !== undefined && { endTimeUnixNano: nanos(Math.max(from, to)) }),
      ...(parentSpanId && { parentSpanId }), ...(error && { status: { code: 2, message: error } }) });
  };
  const idsByParent = new Map<string, string[]>();
  for (const [nativeId, state] of sessions) {
    if (!state.subagentOf || !sessions.has(state.subagentOf)) continue;
    const children = idsByParent.get(state.subagentOf) ?? [];
    children.push(nativeId);
    idsByParent.set(state.subagentOf, children);
  }

  const visited = new Set<string>();
  function render(nativeId: string, parentSpanId?: string) {
    if (visited.has(nativeId)) return;
    visited.add(nativeId);
    const state = sessions.get(nativeId);
    if (!state) return;
    const events = eventsOf(state);
    if (!events.length) return;
    const owner = agentId(nativeId);
    const task = { 'task.id': nativeId, 'gen_ai.conversation.id': nativeId };
    const ownerIdentity = agentIdentity(state);
    const agent = ownerIdentity ?? text(state.start?.agent_type, events.find(event => text(event.agent_type))?.agent_type) ?? 'solo_agent';
    const prompts = events.filter(event => event.kind === 'agent.prompt');
    const replies = events.filter(event => event.kind === 'agent.response');
    const combine = (items: CapturedEvent[], field: string) => bounded(items.map(item => text(item.payload[field])).filter(Boolean).join(' '));
    const input = combine(prompts, 'query');
    const output = combine(replies, 'finalResult');
    const { status, endedAt } = sessionStatus(events);
    const calls = collectCalls(events);
    const firstSkill = calls.map(call => endpointOf(call).fields).find(fields =>
      text(fields.skillName) && (!text(fields.subagentId) || fields.subagentId === ownerIdentity));
    append(owner, bounded(parentSpanId ? agent : input || agent, 256) ?? 'Trae', events[0].at, endedAt, {
      ...task, 'gen_ai.operation.name': 'invoke_agent', 'gen_ai.agent.name': agent, 'agent.name': agent,
      'agent.type': state.start?.agent_type, executionStatus: status, input, output,
      'skill.name': text(firstSkill?.skillName), 'skill.version': text(firstSkill?.skillVersion),
    }, parentSpanId);

    const occurrences = new Map<string, number>();
    for (const event of events) {
      if (!['agent.prompt', 'agent.response', 'llm.call'].includes(event.kind)) continue;
      const key = hash([event.kind, event.t, event.trace_id, event.payload], 32);
      const occurrence = occurrences.get(key) ?? 0;
      occurrences.set(key, occurrence + 1);
      const spanId = id('event', nativeId, key, occurrence);
      if (event.kind === 'llm.call') {
        const payload = event.payload;
        const estimated = payload.estimated === true;
        const model = text(payload.model, event.model_name, options.modelName);
        const error = bounded(text(payload.error));
        const usage = estimated ? {
          'agent_insight.trae.usage.estimated': true,
          'agent_insight.trae.estimated_input_tokens': count(payload.promptTokens),
          'agent_insight.trae.estimated_output_tokens': count(payload.completionTokens),
          'agent_insight.trae.estimated_total_tokens': count(payload.totalTokens ?? payload.tokens),
          'agent_insight.trae.estimation_method': text(payload.estimationMethod),
        } : {
          'gen_ai.operation.name': 'chat',
          'gen_ai.usage.input_tokens': count(payload.promptTokens),
          'gen_ai.usage.output_tokens': count(payload.completionTokens),
          'gen_ai.usage.total_tokens': count(payload.totalTokens ?? payload.tokens),
        };
        append(spanId, estimated ? 'llm.usage.estimated' : model ?? 'llm.call',
          Math.max(0, event.at - (count(payload.latencyMs) ?? 0)), event.at, {
            ...usage, 'gen_ai.request.model': model, 'gen_ai.provider.name': text(payload.provider, event.provider),
            input: serialized(payload.input), output: serialized(payload.output ?? payload.responsePreview), 'error.message': error,
          }, owner, error);
        continue;
      }
      const user = event.kind === 'agent.prompt';
      const content = bounded(text(user ? event.payload.query : event.payload.finalResult));
      append(spanId, event.kind, event.at, event.at, {
        ...task, role: user ? 'user' : 'assistant', content, [user ? 'input' : 'output']: content,
      }, owner);
    }

    const children = idsByParent.get(nativeId)?.sort() ?? [];
    const explicitOwners = new Map<string, string>();
    for (const childId of children) {
      const childIdentity = agentIdentity(sessions.get(childId)!);
      if (childIdentity) explicitOwners.set(childIdentity, childId);
    }
    const inline = new Map<string, { name: string; from: number; to: number; unfinished: boolean }>();
    for (const call of calls) {
      const { end, fields, name, startedAt } = endpointOf(call);
      const subagentId = text(fields.subagentId);
      const explicit = subagentId && explicitOwners.get(subagentId);
      const error = bounded(text(fields.error));
      let toolParent = owner;
      if (explicit) toolParent = agentId(explicit);
      else if (subagentId && subagentId !== ownerIdentity) {
        toolParent = id('inline-agent', nativeId, subagentId);
        const prior = inline.get(subagentId);
        inline.set(subagentId, {
          name: text(fields.subagentType, prior?.name, subagentId)!,
          from: Math.min(prior?.from ?? startedAt, startedAt),
          to: Math.max(prior?.to ?? 0, end?.at ?? 0),
          unfinished: prior?.unfinished === true || !end,
        });
      }
      append(id('tool', nativeId, call.id), bounded(name, 256) ?? 'Tool', startedAt, end?.at, {
        'gen_ai.operation.name': 'execute_tool', 'gen_ai.tool.name': name, 'gen_ai.tool.call.id': call.id,
        'gen_ai.tool.call.arguments': serialized(fields.toolInput ?? fields.params),
        'gen_ai.tool.call.result': serialized(fields.toolResponse ?? fields.result),
        'tool.status': error ? 'failed' : end ? 'completed' : 'running',
        'tool.error.message': error, 'tool.exit_code': count(fields.exitCode),
        'skill.name': text(fields.skillName), 'skill.version': text(fields.skillVersion),
        'mcp.server.name': text(fields.mcpServerName, fields.serverName),
        'mcp.tool.name': text(fields.mcpToolName, fields.toolType === 'mcp' ? name : undefined),
      }, toolParent, error);
    }
    for (const [subagentId, activity] of inline) {
      append(id('inline-agent', nativeId, subagentId), bounded(activity.name, 256) ?? 'Subagent', activity.from,
        activity.unfinished ? undefined : activity.to, {
        'task.id': nativeId + '__' + subagentId, 'gen_ai.operation.name': 'invoke_agent', 'gen_ai.agent.name': activity.name,
        'agent.name': activity.name, executionStatus: activity.unfinished ? 'in_progress' : 'completed',
      }, owner);
    }
    for (const child of children) render(child, owner);
  }

  render(sessionId);
  return { resourceSpans: spans.length ? [{
    resource: { attributes: encodeAttributes({ 'service.name': 'trae', 'agent_insight.framework': 'trae' }) },
    scopeSpans: [{ scope: { name: 'agent-insight.trae' }, spans }],
  }] : [] };
}
