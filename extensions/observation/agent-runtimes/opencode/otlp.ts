import { createHash } from 'node:crypto';
import { extractTaskChildSessionId } from './spool-records.mjs';
import type { OpenCodeSkillEvidence } from './skill-evidence';

type Status = 'success' | 'failed' | 'interrupted';
interface MessagePart {
  type?: string;
  text?: string;
  time?: { start?: number; end?: number };
  tool?: string;
  callID?: string;
  id?: string;
  state?: {
    status?: string; input?: unknown; output?: unknown; error?: unknown; sessionID?: string;
    metadata?: { sessionID?: string; sessionId?: string }; time?: { start?: number; end?: number }; skillEvidence?: OpenCodeSkillEvidence;
  };
}
interface InferenceAttempt {
  call_id?: string;
  attempt_id?: string;
  request_id?: string;
  transport_request_id?: string;
  upstream_request_id?: string;
  upstream_request_id_source?: string;
  started_at?: string;
  completed_at?: string;
  status_code?: number;
  state?: string;
  error_type?: string;
  reason?: string;
}
interface Message {
  role?: string; messageID?: string; agent?: string; modelID?: string; providerID?: string;
  content?: string; subagent_session_id?: string; subagent_name?: string; status?: string; error_summary?: string;
  timestamp?: string; timeInfo?: { created?: number; completed?: number };
  system_prompt_sha256?: string; system_prompt_length?: number;
  system_prompt_modelID?: string; system_prompt_providerID?: string;
  usage?: { input?: number; output?: number; reasoning?: number; cache?: { read?: number; write?: number } };
  finish?: string;
  inputMessages?: readonly unknown[];
  outputMessages?: readonly unknown[];
  inference_call_ids?: string[];
  inference_attempts?: InferenceAttempt[];
  inference_upstream_request_ids?: { call_id: string; request_id: string; source: string }[];
  inference_unassigned_calls?: InferenceAttempt[];
  parts?: MessagePart[];
}
export interface OpenCodeRun {
  sessionId: string;
  turnId: string;
  startedAt: number;
  endedAt?: number;
  status?: Status;
  parentSessions?: Readonly<Record<string, string>>;
  interactions: readonly Message[];
}
type Attribute = string | number | boolean | undefined;
type Attributes = Record<string, Attribute>;
type EncodedValue = { stringValue: string } | { intValue: string } | { doubleValue: number } | { boolValue: boolean };
interface Span {
  traceId: string;
  spanId: string;
  parentSpanId?: string;
  name: string;
  startTimeUnixNano: string;
  endTimeUnixNano: string;
  attributes: { key: string; value: EncodedValue }[];
  status?: { code: 2; message?: string };
}

const fingerprint = (value: unknown, length: number) =>
  createHash('sha256').update(JSON.stringify(value)).digest('hex').slice(0, length);
const nanos = (time: number) => String(BigInt(time) * 1_000_000n);
const time = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
const attributeEntries = (attributes: Attributes) => Object.entries(attributes).flatMap(([key, input]) => {
  if (input === undefined || typeof input === 'number' && !Number.isFinite(input)) return [];
  let value: EncodedValue;
  if (typeof input === 'string') value = { stringValue: input };
  else if (typeof input === 'boolean') value = { boolValue: input };
  else value = Number.isSafeInteger(input) ? { intValue: String(input) } : { doubleValue: input };
  return [{ key, value }];
});
const json = (value: unknown) => typeof value === 'string' ? value : JSON.stringify(value);
const tokenCount = (value: number | undefined) => Number.isSafeInteger(value) && value! >= 0 ? value : undefined;

function loadedSkill(part: MessagePart): OpenCodeSkillEvidence | undefined {
  const skill = part.state?.skillEvidence;
  return part.tool === 'skill' && part.state?.status === 'completed' && skill &&
    typeof skill.name === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,199}$/.test(skill.name) &&
    Number.isSafeInteger(skill.version) && skill.version >= 0 && /^[0-9a-f]{64}$/.test(skill.contentSha256) ? skill : undefined;
}

function skillAttributes(skill?: OpenCodeSkillEvidence | null): Attributes {
  if (skill === null) return { 'agent_insight.skill.binding_unverified': true };
  return skill ? { 'skill.name': skill.name, 'skill.version': skill.version, 'agent_insight.skill.content_sha256': skill.contentSha256 } : {};
}

function sameSkill(left: OpenCodeSkillEvidence, right: OpenCodeSkillEvidence) {
  return left.name === right.name && left.version === right.version && left.contentSha256 === right.contentSha256;
}

function encodeTurn(run: OpenCodeRun, session?: { traceId: string; root: string }) {
  const { sessionId, turnId, startedAt, endedAt, status, interactions } = run;
  const traceId = session?.traceId ?? fingerprint(['opencode', sessionId, turnId], 32);
  const id = (type: string, key: unknown) => fingerprint(session ? [traceId, turnId, type, key] : [traceId, type, key], 16);
  const root = session?.root ?? id('agent', sessionId);
  const agentId = (sid: string) => sid === sessionId ? root : id('agent', sid);
  const user = interactions.find(message => message.role === 'user' && !message.subagent_session_id);
  const assistant = interactions.find(message => message.role === 'assistant' && !message.subagent_session_id);
  const spans = new Map<string, Span>();
  function add(spanId: string, name: string, start: number, end: number, attributes: Attributes, parentSpanId?: string, error?: string) {
    spans.set(spanId, { traceId, spanId, ...(parentSpanId && { parentSpanId }), name,
      startTimeUnixNano: nanos(start), endTimeUnixNano: nanos(Math.max(start, end)),
      attributes: attributeEntries(attributes), ...(error && { status: { code: 2, message: error } }) });
  }

  const task = { 'gen_ai.conversation.id': sessionId, 'task.id': sessionId, 'agent.framework': 'opencode' };
  add(id('start', sessionId), 'execution.started', startedAt, session ? endedAt ?? startedAt : startedAt, {
    ...task, input: user?.content, role: 'user', content: user?.content, ...(session ? { 'agent_insight.session_turn': true, traceStatus: status ?? 'running' } : { executionStatus: 'in_progress' }),
  }, root);

  const parents = new Map<string, { id: string; owner: string; start: number; end?: number; error?: string; interrupted?: boolean }>();
  const children = new Map<string, Message>();
  const skills = new Map<string, OpenCodeSkillEvidence | null>();
  for (const message of interactions) {
    const sid = message.subagent_session_id || sessionId;
    if (sid !== sessionId) children.set(sid, message);
    for (const part of message.parts ?? []) {
      if (part.type !== 'tool' || !part.callID && !part.id || !message.messageID) continue;
      if (part.tool === 'skill' && part.state?.status === 'completed' && time(part.state.time?.start) && time(part.state.time?.end)) {
        const prior = skills.get(sid);
        const skill = loadedSkill(part);
        skills.set(sid, skill && (prior === undefined || prior && sameSkill(prior, skill)) ? skill : null);
      }
      const child = part.state?.sessionID || part.state?.metadata?.sessionID || extractTaskChildSessionId(part);
      const start = part.state?.time?.start;
      if (part.tool !== 'task' || !child || child === sessionId || child === sid || !time(start) || parents.has(child)) continue;
      parents.set(child, { id: id('tool', [sid, message.messageID, part.callID ?? part.id]), owner: sid,
        start, end: part.state?.time?.end, error: json(part.state?.error ?? undefined) });
    }
  }
  if (time(endedAt) && status !== 'success') {
    for (const sid of children.keys()) {
      const report = parents.get(sid);
      if (time(report?.end)) continue;
      const owner = run.parentSessions?.[sid];
      const start = interactions.find(item => item.subagent_session_id === sid && time(item.timeInfo?.created))?.timeInfo?.created;
      if (owner && time(start)) parents.set(sid, {
        id: agentId(owner), owner, start, end: endedAt, interrupted: true,
      });
    }
  }
  for (const [sid, message] of children) {
    const parent = parents.get(sid);
    if (!parent || !time(parent.end)) continue;
    let ancestor: string | undefined = parent.owner;
    const path = new Set([sid]);
    while (ancestor && ancestor !== sessionId && !path.has(ancestor)) {
      path.add(ancestor);
      const link = parents.get(ancestor);
      ancestor = link && time(link.end) ? link.owner : undefined;
    }
    if (ancestor !== sessionId) continue;
    add(agentId(sid), 'invoke_agent ' + (message.subagent_name || message.agent || 'subagent'), parent.start, parent.end, {
      ...task, 'task.id': sid, 'gen_ai.operation.name': 'invoke_agent', 'agent.name': message.subagent_name || message.agent,
      subagentSessionId: sid, traceStatus: parent.interrupted ? 'interrupted' : undefined,
      ...skillAttributes(skills.get(sid)),
    }, parent.id, parent.error);
  }

  const inputs = new Map<string, string>();
  const reportedCalls = new Set<string>();
  let output: string | undefined;
  for (const message of interactions) {
    const sid = message.subagent_session_id || sessionId;
    const agent = agentId(sid);
    if (sid !== sessionId && !spans.has(agent)) continue;
    if (message.role === 'system') {
      const capturedAt = message.timeInfo?.created;
      if (!message.content || !time(capturedAt)) continue;
      const system = id('system', [sid, message.content]);
      if (!spans.has(system)) add(system, 'system.prompt', capturedAt, capturedAt, {
        ...task, role: 'system', content: message.content,
        system_prompt_sha256: message.system_prompt_sha256, system_prompt_length: message.system_prompt_length,
        system_prompt_modelID: message.system_prompt_modelID, system_prompt_providerID: message.system_prompt_providerID,
      }, agent);
      continue;
    }
    if (message.role === 'user' || message.role === 'opencode') {
      if (message.content) inputs.set(sid, message.content);
      continue;
    }
    if (!message.messageID) continue;
    const call = id('model', [sid, message.messageID]);
    const start = message.timeInfo?.created;
    const end = message.timeInfo?.completed;
    if (time(start) && time(end)) {
      const cacheRead = tokenCount(message.usage?.cache?.read);
      const cacheWrite = tokenCount(message.usage?.cache?.write);
      const input = tokenCount(message.usage?.input);
      const reasoning = tokenCount(message.usage?.reasoning);
      const outputTokens = tokenCount(message.usage?.output);
      const thoughts = (message.parts ?? []).filter(part => part.type === 'reasoning' && typeof part.text === 'string' && part.text.trim());
      const thoughtTiming = thoughts.length === 1 ? thoughts[0].time : undefined;
      const thoughtDuration = time(thoughtTiming?.start) && time(thoughtTiming.end) && thoughtTiming.end > thoughtTiming.start
        ? thoughtTiming.end - thoughtTiming.start : undefined;
      const partIds = (message.parts ?? []).flatMap(part =>
        (part.type === 'text' || part.type === 'reasoning') && part.id ? [part.id] : []);
      for (const callId of message.inference_call_ids ?? []) reportedCalls.add(callId);
      add(call, 'chat ' + (message.modelID || 'opencode'), start, end, {
        ...task, 'gen_ai.operation.name': 'chat', 'gen_ai.request.model': message.modelID,
        'gen_ai.message.id': message.messageID,
        'gen_ai.input.messages': json(message.inputMessages),
        'gen_ai.output.messages': json(message.outputMessages),
        'agent_insight.inference.call_ids': message.inference_call_ids?.length ? json(message.inference_call_ids) : undefined,
        'agent_insight.inference.attempts': message.inference_attempts?.length ? json(message.inference_attempts) : undefined,
        'agent_insight.inference.upstream_request_ids': message.inference_upstream_request_ids?.length ? json(message.inference_upstream_request_ids) : undefined,
        'agent_insight.message.part_ids': partIds.length ? json(partIds) : undefined,
        'gen_ai.provider.name': message.providerID, input: inputs.get(sid), output: message.content,
        role: 'assistant', content: message.content,
        reasoning: thoughts.map(part => part.text).join('\n') || undefined,
        'agent_insight.reasoning_duration_ms': thoughtDuration,
        'gen_ai.response.finish_reason': message.finish,
        'gen_ai.usage.input_tokens': input === undefined ? undefined : input + (cacheRead ?? 0) + (cacheWrite ?? 0),
        'gen_ai.usage.output_tokens': outputTokens !== undefined && reasoning && outputTokens < reasoning ? outputTokens + reasoning : outputTokens,
        'gen_ai.usage.cache_read.input_tokens': cacheRead, 'gen_ai.usage.cache_creation.input_tokens': cacheWrite,
        'gen_ai.usage.reasoning.output_tokens': reasoning,
      }, agent, message.status === 'error' ? message.error_summary || 'OpenCode model call failed' : undefined);
      if (sid === sessionId && message.content) output = message.content;
    }
    for (const part of message.parts ?? []) {
      const { state } = part;
      if (part.type !== 'tool' || !part.callID && !part.id || !time(state?.time?.start) || !time(state?.time?.end)) continue;
      const callId = part.callID ?? part.id;
      const child = state.sessionID || state.metadata?.sessionID || extractTaskChildSessionId(part) || undefined;
      const failed = state.status === 'error' || state.status === 'failed';
      add(id('tool', [sid, message.messageID, callId]), part.tool || 'tool', state.time.start, state.time.end, {
        ...task, 'gen_ai.operation.name': 'execute_tool', 'gen_ai.tool.name': part.tool, 'gen_ai.tool.call.id': callId,
        'gen_ai.message.id': message.messageID, 'agent_insight.message.part_id': part.id,
        'gen_ai.tool.call.arguments': json(state.input), 'gen_ai.tool.call.result': json(state.output ?? state.error),
        role: 'tool', content: json(state.output ?? state.error), 'tool.status': state.status,
        'agent.insight.tool.child.session.id': child,
        ...skillAttributes(loadedSkill(part)),
      }, spans.has(call) ? call : agent, failed ? json(state.error ?? undefined) || 'OpenCode tool failed' : undefined);
    }
  }
  const unassigned = new Map<string, InferenceAttempt>();
  if (time(endedAt) && status) {
    for (const message of interactions) {
      for (const attempt of message.inference_attempts ?? []) {
        if (attempt.call_id && !reportedCalls.has(attempt.call_id)) {
          unassigned.set(attempt.call_id, { ...attempt, reason: 'missing_llm_span' });
        }
      }
      for (const call of message.inference_unassigned_calls ?? []) {
        if (call.call_id && !reportedCalls.has(call.call_id)) unassigned.set(call.call_id, call);
      }
    }
    if (session) {
      add(id('finish', turnId), 'execution.finished', endedAt, endedAt, {
        ...task, 'gen_ai.message.id': turnId, traceStatus: status,
        'agent_insight.active_duration_ms': Math.max(0, endedAt - startedAt),
      }, root, status === 'failed' ? 'OpenCode execution failed' : undefined);
    } else {
      const rootCalls = [...unassigned.values()].sort((a, b) => (a.started_at ?? '').localeCompare(b.started_at ?? ''));
      add(root, 'invoke_agent ' + (assistant?.agent || 'OpenCode'), startedAt, endedAt, {
        ...task, 'gen_ai.operation.name': 'invoke_agent', 'agent.name': assistant?.agent ?? 'OpenCode',
        'gen_ai.request.model': assistant?.modelID, input: user?.content, output, traceStatus: status,
        ...skillAttributes(skills.get(sessionId)),
        'agent_insight.inference.unassigned_calls': rootCalls.length ? json(rootCalls) : undefined,
      }, undefined, status === 'failed' ? 'OpenCode execution failed' : undefined);
    }
  }
  if (session && output !== undefined) spans.get(id('start', sessionId))!.attributes.push(...attributeEntries({ output }));
  return {
    spans: [...spans.values()], task, input: user?.content, output, assistant,
    skill: skills.get(sessionId), unassigned,
  };
}

function packet(spans: Span[]) {
  return { resourceSpans: [{
    resource: { attributes: attributeEntries({ 'service.name': 'opencode', 'agent.insight.framework': 'opencode' }) },
    scopeSpans: [{ scope: { name: 'agent-insight.opencode' }, spans }],
  }] };
}

export function encodeOpenCodeRun(run: OpenCodeRun) {
  return packet(encodeTurn(run).spans);
}

export function encodeOpenCodeSession(runs: readonly OpenCodeRun[]) {
  const first = runs[0];
  const latest = runs.at(-1);
  if (!first || !latest) throw new Error('OpenCode session requires a turn');
  const traceId = fingerprint(['opencode', 'session', first.sessionId], 32);
  const root = fingerprint([traceId, 'agent'], 16);
  const turns = runs.map(run => encodeTurn(run, { traceId, root }));
  const spans = turns.flatMap(turn => turn.spans);
  const last = turns[turns.length - 1];
  const endTimeUnixNano = spans.reduce((end, span) => {
    const current = BigInt(span.endTimeUnixNano);
    return current > end ? current : end;
  }, BigInt(nanos(latest.endedAt ?? latest.startedAt))).toString();
  const assistant = turns.reduce<typeof last.assistant>((prior, turn) => turn.assistant ?? prior, undefined);
  const loadedSkills = turns.map(turn => turn.skill).filter(skill => skill !== undefined);
  const firstSkill = loadedSkills[0];
  const skill = firstSkill && loadedSkills.every(candidate => candidate && sameSkill(candidate, firstSkill)) ? firstSkill : undefined;
  const unassigned = new Map(turns.flatMap(turn => [...turn.unassigned]));
  const rootCalls = [...unassigned.values()].sort((a, b) => (a.started_at ?? '').localeCompare(b.started_at ?? ''));
  const status = latest.status ?? 'running';
  spans.push({
    traceId, spanId: root, name: 'invoke_agent ' + (assistant?.agent || 'OpenCode'),
    startTimeUnixNano: nanos(first.startedAt), endTimeUnixNano,
    attributes: attributeEntries({
      ...last.task, 'gen_ai.operation.name': 'invoke_agent', 'agent.name': assistant?.agent ?? 'OpenCode',
      'gen_ai.request.model': assistant?.modelID, input: turns[0].input, output: last.output, traceStatus: status,
      'agent_insight.session_root': true, ...skillAttributes(skill),
      'agent_insight.inference.unassigned_calls': rootCalls.length ? json(rootCalls) : undefined,
    }),
    ...(status === 'failed' && { status: { code: 2, message: 'OpenCode execution failed' } }),
  });
  return packet(spans);
}
