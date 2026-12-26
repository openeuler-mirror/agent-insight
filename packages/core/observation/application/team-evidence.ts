import { setTimeout as delay } from 'node:timers/promises';
import { ApplicationError } from '../../foundation/common/errors/runtime';
import type { WorkspaceContext } from '../../foundation/common/context/call-context';
import { createHash } from 'node:crypto';
import type { TeamEvidenceSource } from '../interfaces/internal/native-collaboration';
import type { TeamTraceProjection, TeamEvidenceService, TeamExecutionRef, TeamHandoffRef } from '../interfaces/observation-relationships-service';
import type { ObservationSpan, ObservationTraceDetail, ObservationValue, TeamTraceView } from '../interfaces/trace-service';
import { observationError, observationQueryInvalid } from '../validation/observation-errors';

const field = (s: ObservationSpan | undefined, key: string) => {
  const v = s?.attributes[key];
  return typeof v === 'string' && v.trim() && v.length <= 256 ? v : undefined;
};
const subject = (s?: ObservationSpan) => field(s, 'openjiuwen.execution.subject.id');
const team = (s?: ObservationSpan) => field(s, 'agentteam.team.id');
const task = (s?: ObservationSpan) => field(s, 'agentteam.task.id');
const session = (s?: ObservationSpan) => field(s, 'gen_ai.conversation.id') ?? field(s, 'agentteam.session.id') ?? field(s, 'task.id');
const root = (detail: ObservationTraceDetail) => detail.spans.find(s => s.spanId === detail.rootSpanId);
const failed = (s: ObservationSpan) => field(s, 'tool.status') === 'failed' || field(s, 'otel.status_code') === 'ERROR';
const request = 'openjiuwen.request.id';
const scopeKeys = ['device.id', 'evaluation.run_id', 'evaluation.case_id', 'agentteam.team.id'];

function linked(anchor: ObservationSpan, child: ObservationSpan, source: ObservationTraceDetail) {
  if (session(child) !== session(anchor) || scopeKeys.some(k => !field(anchor, k) || field(anchor, k) !== field(child, k))) return false;
  if (field(child, request)) return field(child, request) === field(anchor, request);
  const parent = field(child, 'openjiuwen.execution.subject.parent_id');
  return !!parent && !!task(child) && !!subject(child) && source.spans.some(s =>
    task(s) === task(child) && subject(s) === parent && field(s, 'agentteam.task.assignee') === subject(child) &&
    (!team(s) || team(s) === team(anchor)) && field(s, 'agentteam.task.action') === 'dispatch');
}

function collect(detail: ObservationTraceDetail, executions: TeamExecutionRef[], handoffs: TeamHandoffRef[]) {
  const { traceId, revision, spans } = detail;
  const byId = new Map<string, ObservationSpan>();
  const rejected = new Set<string>();
  const refs = new Map<string, TeamExecutionRef>();
  const anchor = root(detail);
  let conflicts = 0;
  for (const s of spans) {
    const existing = byId.get(s.spanId);
    if (existing && JSON.stringify(existing) !== JSON.stringify(s)) rejected.add(s.spanId);
    else byId.set(s.spanId, s);
  }
  // Cache each resolved chain. Broken, cyclic or contradictory ancestry cannot prove attribution.
  const valid = new Set<string>();
  for (const s of byId.values()) {
    const chain = new Set<string>();
    let cursor: ObservationSpan | undefined = s;
    while (cursor && !valid.has(cursor.spanId)) {
      if (chain.has(cursor.spanId) || rejected.has(cursor.spanId) ||
          scopeKeys.some(k => field(cursor, k) && field(anchor, k) && field(cursor, k) !== field(anchor, k))) {
        cursor = undefined;
        break;
      }
      chain.add(cursor.spanId);
      if (cursor === anchor && !cursor.parentSpanId) break;
      cursor = byId.get(cursor.parentSpanId ?? '');
    }
    for (const id of chain) (cursor ? valid : rejected).add(id);
    if (!cursor) continue;
    const kind = field(s, 'openjiuwen.execution.subject.kind');
    const id = subject(s);
    if (!id || (kind !== 'team_member' && kind !== 'team_leader' && kind !== 'subagent') ||
        field(s, 'gen_ai.operation.name') !== 'invoke_agent') continue;
    refs.set(s.spanId, { traceId, revision, spanId: s.spanId, subject: id, kind, taskId: task(s),
      startedAt: s.startTimeUnixNano, events: 0, skills: [], failed: failed(s) });
  }
  executions.push(...refs.values());
  const nearest = new Map<string, TeamExecutionRef | undefined>();
  for (const span of byId.values()) {
    if (!valid.has(span.spanId) || refs.has(span.spanId)) continue;
    let parent = byId.get(span.parentSpanId ?? '');
    const chain: string[] = [];
    while (parent && !nearest.has(parent.spanId) && field(parent, 'gen_ai.operation.name') !== 'invoke_agent') {
      chain.push(parent.spanId);
      parent = byId.get(parent.parentSpanId ?? '');
    }
    const ref = parent && (refs.get(parent.spanId) ?? nearest.get(parent.spanId));
    for (const id of chain) nearest.set(id, ref);
    if (!ref || span.attributes['agent_insight.skill.owner_unresolved'] || subject(span) && subject(span) !== ref.subject) {
      conflicts++;
      continue;
    }
    ref.events++;
    ref.failed ||= failed(span);
    const skill = field(span, 'skill.name');
    if (skill && !ref.skills.includes(skill)) ref.skills.push(skill);
    const messageId = field(span, 'agentteam.message.id') ?? field(span, 'openjiuwen.message.id');
    if (!messageId) continue;
    const direction = field(span, 'agentteam.message.direction');
    handoffs.push({ traceId, revision, spanId: span.spanId, executionSpanId: ref.spanId, subject: ref.subject,
      taskId: task(span) ?? ref.taskId, messageId,
      direction: !field(span, 'evaluation.team.evidence') && (direction === 'send' || direction === 'receive') ? direction : 'unknown' });
  }
  return conflicts + rejected.size;
}

async function resolveTeamRun({ load, index }: TeamEvidenceSource, context: WorkspaceContext, traceId: string,
  display?: Awaited<ReturnType<TeamEvidenceSource['load']>>) {
  const { detail, owner } = display ?? await load(context, traceId);
  const anchor = root(detail);
  const taskId = session(anchor);
  const details = [detail];
  const native: ObservationTraceDetail[] = [];
  let incomplete = !!detail.indexing;
  if (owner && anchor && taskId && field(anchor, request) && scopeKeys.every(k => field(anchor, k))) {
    const page = await index.listExecutions(context, { taskId, scope: 'main', limit: 25, fields: 'light' });
    incomplete ||= !!page.nextCursor;
    const ids = new Set(page.items.map(row => row.traceId));
    if (display && (page.nextCursor || page.items.some(row => (row.spanCount ?? 0) > 1000))) {
      throw observationError('TRACE_VIEW_TOO_LARGE', 'payload-too-large', '请分页查看原始链路。');
    }
    for (const id of ids) {
      if (!id || id === traceId) continue;
      context.signal?.throwIfAborted();
      try {
        const item = await load(context, id);
        const child = root(item.detail);
        if (child && item.owner === owner && session(child) === taskId &&
            field(anchor, 'evaluation.team.evidence') === 'team.history.get' &&
            field(child, 'openjiuwen.execution.subject.kind') === 'team_leader' &&
            !field(child, 'evaluation.team.evidence')) {
          native.push(item.detail);
          if (display && native.length > 1) break;
        } else if (!display && child && item.owner === owner && linked(anchor, child, detail)) {
          details.push(item.detail);
          incomplete ||= !!item.detail.indexing;
        }
      } catch (err) {
        const category = (err as { definition?: { category?: string } })?.definition?.category;
        if (category !== 'not-found' && category !== 'forbidden') throw err;
      }
    }
  }
  const executions: TeamExecutionRef[] = [];
  const handoffs: TeamHandoffRef[] = [];
  details.sort((a, b) => a.traceId.localeCompare(b.traceId));
  const rejected = new Set<string>();
  let conflicts = 0;
  for (const item of details) {
    const count = collect(item, executions, handoffs);
    if (count) rejected.add(item.traceId);
    conflicts += count;
  }
  executions.sort((a, b) => a.startedAt.length - b.startedAt.length || a.startedAt.localeCompare(b.startedAt) ||
    a.traceId.localeCompare(b.traceId) || a.spanId.localeCompare(b.spanId));
  for (const row of executions) row.skills.sort();
  handoffs.sort((a, b) => a.traceId.localeCompare(b.traceId) || a.spanId.localeCompare(b.spanId));
  const endpoints = new Map<string, TeamHandoffRef[]>();
  for (const h of handoffs) {
    if (!h.taskId || !team(anchor) || h.direction === 'unknown') continue;
    const key = JSON.stringify([h.taskId, h.messageId]);
    const group = endpoints.get(key) ?? [];
    group.push(h);
    endpoints.set(key, group);
  }
  for (const group of endpoints.values()) {
    if (group.length !== 2 || group[0].direction === group[1].direction || group[0].subject === group[1].subject) continue;
    group.forEach((item, i) => {
      const { traceId, spanId, subject, revision } = group[1 - i];
      item.peer = { traceId, spanId, subject, revision };
    });
  }
  const revision = createHash('sha256').update(JSON.stringify([traceId, details.map(d => [d.traceId, d.revision]),
    executions, handoffs, conflicts, incomplete])).digest('hex');
  return { detail, details, native, executions, handoffs, conflicts, incomplete, revision, rejected };
}

// Keep native trace namespaces intact. A partial or contradictory member must not become scoring evidence.
export async function freezeTeamProjection(source: TeamEvidenceSource, context: WorkspaceContext,
  traceId: string, expected: string, bytesLeft: number): Promise<TeamTraceProjection> {
  const run = await resolveTeamRun(source, context, traceId);
  if (run.detail.indexing || run.detail.revision !== expected) {
    throw observationError('TRACE_REVISION_CHANGED', 'conflict', 'Trace 已更新，请刷新后再保存快照。');
  }
  return projectMembers(run, bytesLeft);
}

function projectMembers(run: Awaited<ReturnType<typeof resolveTeamRun>>, bytesLeft: number): TeamTraceProjection {
  const { traceId, revision: expected } = run.detail;
  let incomplete = run.incomplete || run.conflicts > 0;
  const members: TeamTraceProjection['members'][number][] = [];
  for (const item of run.details) {
    if (item.traceId === traceId) continue;
    const member = run.executions.find(row => row.traceId === item.traceId && row.spanId === item.rootSpanId);
    if (!member || member.kind === 'team_leader' || item.indexing || run.rejected.has(item.traceId) ||
        item.spans.some(s => s.traceId !== item.traceId || field(s, 'openjiuwen.execution.subject.kind') === 'team_leader') ||
        new Set(item.spans.map(s => s.spanId)).size !== item.spans.length) {
      incomplete = true;
      continue;
    }
    const entry = { traceId: item.traceId, revision: item.revision, spans: item.spans };
    const size = Buffer.byteLength(JSON.stringify(entry)) + 1;
    if (size > bytesLeft) { incomplete = true; continue; }
    members.push(entry);
    bytesLeft -= size;
  }
  return { revision: run.revision, traceRevision: expected, incomplete, members };
}

export function createTeamEvidenceService({ load, index }: TeamEvidenceSource): TeamEvidenceService {
  return { async read(context, traceId, query) {
    const { limit = 100, cursor = 0, subject: filter, view } = query;
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100 || !Number.isSafeInteger(cursor) || cursor < 0 ||
        (cursor && !query.revision) || (filter !== undefined && (!filter.trim() || filter.length > 256))) throw observationQueryInvalid();
    const { detail, executions, handoffs, conflicts, incomplete, revision } =
      await resolveTeamRun({ load, index }, context, traceId);
    if (query.revision && query.revision !== revision) {
      throw observationError('TRACE_SNAPSHOT_CONFLICT', 'conflict', '团队证据已更新，请重新加载。');
    }
    const rows = executions.filter(row => !filter || row.subject === filter);
    const messages = handoffs.filter(row => !filter || row.subject === filter);
    const end = cursor + limit;
    return { traceId, revision, traceRevision: detail.revision, incomplete: incomplete || conflicts > 0, conflicts,
      executions: view === 'handoffs' ? [] : rows.slice(cursor, end),
      handoffs: view === 'executions' ? [] : messages.slice(cursor, end),
      executionsTotal: rows.length, handoffsTotal: messages.length,
      ...((view !== 'handoffs' && rows.length > end || view !== 'executions' && messages.length > end) && { nextCursor: end }) };
  } };
}

const operation = (s: ObservationSpan) => field(s, 'gen_ai.operation.name');
const callId = (s: ObservationSpan) => field(s, 'gen_ai.tool.call.id');
const agentKind = (s: ObservationSpan) => field(s, 'openjiuwen.execution.subject.kind');

// The gateway request and the individual OTLP inference requests have different IDs.
// Match the whole tool-call set, including its owners, never timestamps or a case label.
function matchHistory(history: ObservationTraceDetail, native: ObservationTraceDetail) {
  const anchor = root(history);
  const top = root(native);
  if (!anchor || !top || native.indexing || !team(anchor) || !session(anchor) ||
      session(top) !== session(anchor) || top.parentSpanId || anchor.parentSpanId ||
      new Set(native.spans.map(s => s.spanId)).size !== native.spans.length ||
      new Set(history.spans.map(s => s.spanId)).size !== history.spans.length) return;
  const agents = new Map<string, ObservationSpan>();
  const calls = new Map<string, ObservationSpan>();
  for (const s of history.spans) {
    if (operation(s) === 'invoke_agent') {
      const name = s === anchor ? 'team-leader' : subject(s);
      if (!name || agents.has(name) || (s !== anchor && (s.parentSpanId !== anchor.spanId || agentKind(s) !== 'team_member'))) return;
      agents.set(name, s);
    } else if (operation(s) === 'execute_tool') {
      const id = callId(s);
      if (!id || calls.has(id)) return;
      calls.set(id, s);
    } else if (operation(s) === 'chat') return;
  }
  if (!calls.size) return;
  const byId = new Map(native.spans.map(s => [s.spanId, s]));
  const used = new Set(history.spans.map(s => s.spanId));
  const matched = new Map<string, ObservationSpan>();
  const models: ObservationSpan[] = [];
  const modelOwners = new Set<string>();
  for (const s of native.spans) {
    const op = operation(s);
    if (op !== 'invoke_agent' && op !== 'chat' && op !== 'execute_tool') continue;
    const name = field(s, 'gen_ai.agent.name');
    const owner = name && agents.get(name);
    if (!owner || s.traceId !== native.traceId || session(s) !== session(anchor) ||
        subject(s) !== 'team-member:' + session(anchor) + ':' + team(anchor) + ':' + name ||
        agentKind(s) !== agentKind(owner) ||
        scopeKeys.some(k => field(s, k) && field(s, k) !== field(anchor, k))) return;
    let parent = s;
    const path = new Set<string>();
    while (operation(parent) !== 'invoke_agent') {
      const next = byId.get(parent.parentSpanId ?? '');
      if (!next || path.has(next.spanId)) return;
      path.add(next.spanId);
      parent = next;
    }
    if (subject(parent) !== subject(s) || (owner === anchor ? parent !== top : parent.parentSpanId !== top.spanId)) return;
    const origin = { 'agent_insight.native.trace_id': native.traceId, 'agent_insight.native.span_id': s.spanId };
    if (op === 'chat') {
      if (used.has(s.spanId)) return;
      used.add(s.spanId);
      modelOwners.add(owner.spanId);
      models.push({ ...s, traceId: history.traceId, parentSpanId: owner.spanId,
        attributes: { ...s.attributes, ...origin, 'openjiuwen.execution.subject.id': subject(owner)! } });
      continue;
    }
    const target = op === 'invoke_agent' ? owner : calls.get(callId(s) ?? '');
    if (!target || matched.has(target.spanId) || (task(s) && task(target) && task(s) !== task(target)) || (op === 'execute_tool' &&
        (target.parentSpanId !== owner.spanId || subject(target) !== subject(owner) ||
         field(target, 'gen_ai.tool.name') !== field(s, 'gen_ai.tool.name') ||
         (field(s, 'skill.name') && field(s, 'skill.name') !== field(target, 'skill.name'))))) return;
    // Only copy the recorded payload. Never infer a version or change a Skill binding from a name.
    const payload = Object.fromEntries(['gen_ai.tool.call.arguments', 'gen_ai.tool.call.result',
      'gen_ai.tool.output', 'otel.status_code', 'otel.status_message', 'exception.message']
      .filter(k => s.attributes[k] != null).map(k => [k, s.attributes[k]]));
    // Jiuwen can leave invoke_agent open even after team.history.get recorded delivery.
    // Retain that verified end only for the same agent, never to complete a pending tool.
    const historyEnd = op === 'invoke_agent' && target.endTimeUnixNano &&
      BigInt(target.endTimeUnixNano) >= BigInt(s.startTimeUnixNano) ? target.endTimeUnixNano : undefined;
    matched.set(target.spanId, { ...target, startTimeUnixNano: s.startTimeUnixNano, endTimeUnixNano: s.endTimeUnixNano ?? historyEnd,
      attributes: { ...target.attributes, ...payload, ...origin, 'gen_ai.agent.name': name!,
        ...(task(s) && { 'agentteam.task.id': task(s)! }) } });
  }
  if (matched.size !== calls.size + agents.size || modelOwners.size !== agents.size) return;
  return { matched, models };
}

function joinHistory(history: ObservationTraceDetail, native: ObservationTraceDetail) {
  const match = matchHistory(history, native);
  if (!match) return;
  const { matched, models } = match;
  return [...history.spans.map(s => matched.get(s.spanId) ?? s), ...models].sort((a, b) =>
    a.startTimeUnixNano.length - b.startTimeUnixNano.length || a.startTimeUnixNano.localeCompare(b.startTimeUnixNano) ||
    a.spanId.localeCompare(b.spanId));
}

// The evidence snapshot flattens chat calls. The interactive view instead retains
// native reaction wrappers and the team envelope, with stable archive IDs for
// each matched agent and tool. Never append both copies of the same invocation.
function teamDisplaySpans(history: ObservationTraceDetail, native: ObservationTraceDetail) {
  const match = matchHistory(history, native);
  const anchor = root(history);
  const leader = root(native);
  if (!match || !anchor || !leader || match.matched.size !== history.spans.length) return;
  const archive = new Map<string, ObservationSpan>();
  for (const span of match.matched.values()) archive.set(field(span, 'agent_insight.native.span_id')!, span);
  const spans = new Map(native.spans.map(s => [s.spanId, s]));
  const ids = new Set<string>();
  const verified = new Set<string>();
  const rows: ObservationSpan[] = [];
  for (const span of native.spans) {
    if (span.traceId !== native.traceId ||
        scopeKeys.some(k => field(span, k) && field(span, k) !== field(anchor, k)) ||
        (field(span, 'gen_ai.conversation.id') && session(span) !== session(anchor))) return;
    // Jiuwen's synthetic team leader is a sibling of the original session envelope.
    const chain = new Set<string>();
    let cursor: ObservationSpan | undefined = span;
    while (cursor && !verified.has(cursor.spanId)) {
      if (chain.has(cursor.spanId)) return;
      chain.add(cursor.spanId);
      if (!cursor.parentSpanId) {
        if (cursor !== leader && !(cursor.name.startsWith('team.') && cursor.name === leader.name &&
            team(cursor) === team(anchor) && session(cursor) === session(anchor))) return;
        break;
      }
      cursor = spans.get(cursor.parentSpanId);
    }
    if (!cursor) return;
    for (const id of chain) verified.add(id);
    const original = archive.get(span.spanId);
    // Jiuwen can synthesize the agent nodes after collection. For these loaders
    // require an independent history call with the exact skill as well as the
    // subject, call ID and ancestor checks in matchHistory. Never transfer a
    // native version or change the ownership flags in either source archive.
    if (span.attributes['agent_insight.skill.owner_unresolved'] &&
        (!original || original.attributes.kind !== 'skill' || span.attributes.kind !== 'skill' ||
         field(span, 'gen_ai.tool.name') !== 'skill_tool' || !field(span, 'skill.name') ||
         field(original, 'skill.name') !== field(span, 'skill.name') ||
         original.attributes['agent_insight.skill.owner_unresolved'])) return;
    const spanId = original?.spanId ?? span.spanId;
    if (ids.has(spanId)) return;
    ids.add(spanId);
    const parentSpanId = archive.get(span.parentSpanId ?? '')?.spanId ?? span.parentSpanId;
    // Keep native subjects throughout the tree. The history owner IDs ("leader",
    // "collector", ...) use a different namespace and would break ancestry.
    const attributes: Record<string, ObservationValue> = { ...original?.attributes, ...span.attributes,
      'agent_insight.native.trace_id': native.traceId, 'agent_insight.native.span_id': span.spanId };
    if (original) {
      const parent = span.attributes['openjiuwen.execution.subject.parent_id'];
      if (!parent) delete attributes['openjiuwen.execution.subject.parent_id'];
      if (span === leader) attributes['openjiuwen.execution.subject.display_name'] = field(leader, 'gen_ai.agent.name')!;
      // A model's tool payload cannot constitute a new catalog binding.
      if (original.attributes.kind === 'skill') {
        delete attributes['agent_insight.skill.owner_unresolved'];
        for (const key of ['skill.version', 'skillVersion', 'skill.digest', 'agent_insight.skill.digest',
          'agent_insight.skill.content_sha256', 'agent_insight.skill.binding_unverified']) {
          if (key in original.attributes) attributes[key] = original.attributes[key];
          else delete attributes[key];
        }
      }
    }
    rows.push({ ...span, traceId: history.traceId, spanId, parentSpanId, attributes,
      endTimeUnixNano: span.endTimeUnixNano ?? original?.endTimeUnixNano });
  }
  return rows;
}

/** Read once without freezing, waiting for delivery or mutating either archive. */
export async function readTeamTraceView(source: Pick<TeamEvidenceSource, 'load'> & Partial<Pick<TeamEvidenceSource, 'index'>>,
  context: WorkspaceContext, traceId: string): Promise<TeamTraceView> {
  // Authorize the requested trace before treating any *supplemental* error as optional.
  const history = await source.load(context, traceId);
  const detail = history.detail;
  const base = { traceId, traceRevision: detail.revision };
  if (!source.index || field(root(detail), 'evaluation.team.evidence') !== 'team.history.get' || !history.owner) {
    return { ...base, state: 'history' };
  }
  if (detail.indexing) return { ...base, state: 'pending' };
  const timeout = AbortSignal.timeout(10_000);
  const signal = context.signal ? AbortSignal.any([context.signal, timeout]) : timeout;
  try {
    const run = await resolveTeamRun({ load: source.load, index: source.index }, { ...context, signal }, traceId, history);
    signal.throwIfAborted();
    if (run.native.length > 1) return { ...base, state: 'conflict', reason: 'multiple' };
    const [candidate] = run.native;
    if (run.incomplete || candidate?.indexing) return { ...base, state: 'pending' };
    if (!candidate) return { ...base, state: 'history' };
    if (candidate.spans.length > 1000 || detail.spans.length > 1000) return { ...base, state: 'history', reason: 'limit' };
    const spans = !run.conflicts && teamDisplaySpans(detail, candidate);
    if (!spans) return candidate.status === 'running' ? { ...base, state: 'pending' }
      : { ...base, state: 'conflict', reason: 'mismatch' };
    if (Buffer.byteLength(JSON.stringify(spans)) > 32 * 1024 ** 2) return { ...base, state: 'history', reason: 'limit' };
    const revision = createHash('sha256').update(JSON.stringify(['team-view-v1', traceId, detail.revision,
      candidate.traceId, candidate.revision])).digest('hex');
    return { ...base, state: 'native', revision, sourceTraceId: candidate.traceId, spans };
  } catch (error) {
    context.signal?.throwIfAborted();
    if (timeout.aborted) return { ...base, state: 'unavailable' };
    if (error instanceof ApplicationError) {
      if (error.definition.code === 'TRACE_VIEW_TOO_LARGE') return { ...base, state: 'history', reason: 'limit' };
      if (error.definition.code === 'TRACE_INDEXING') return { ...base, state: 'pending' };
      if (error.definition.category === 'unavailable') return { ...base, state: 'unavailable' };
    }
    throw error;
  }
}

function historyOnly(detail: ObservationTraceDetail) {
  return { spans: detail.spans.map(s => operation(s) === 'invoke_agent' ? { ...s,
    attributes: { ...s.attributes, 'agent_insight.team.coverage': 'history' } } : s),
    projection: { traceRevision: detail.revision, revision: detail.revision, incomplete: true, members: [] } };
}

export async function freezeHistoryEvidence(source: TeamEvidenceSource, context: WorkspaceContext,
  traceId: string, expected: string, includeTeam = false, history?: ObservationTraceDetail) {
  const deadline = Date.now() + (includeTeam ? 30_000 : 0);
  let previous: string | undefined;
  for (;;) {
    context.signal?.throwIfAborted();
    let run: Awaited<ReturnType<typeof resolveTeamRun>>;
    try {
      run = await resolveTeamRun(source, context, traceId);
    } catch (error) {
      context.signal?.throwIfAborted();
      if (!(error instanceof ApplicationError) || error.definition.code !== 'TRACE_ANALYTICAL_UNAVAILABLE' ||
          !error.definition.retryable) throw error;
      // A transient miss while reading optional OTLP evidence must not lose the completed case.
      previous = undefined;
      if (Date.now() < deadline) {
        await delay(Math.min(2000, deadline - Date.now()), undefined, { signal: context.signal });
        continue;
      }
      if (!history || history.traceId !== traceId || history.revision !== expected || history.indexing) throw error;
      return historyOnly(history);
    }
    if (run.detail.indexing || run.detail.revision !== expected) {
      throw observationError('TRACE_REVISION_CHANGED', 'conflict', 'Trace 已更新，请刷新后再保存快照。');
    }
    const candidate = run.native.length === 1 && !run.incomplete && !run.conflicts ? run.native[0] : undefined;
    const spans = candidate && joinHistory(run.detail, candidate);
    const revision = createHash('sha256').update(JSON.stringify([run.revision, candidate?.traceId, candidate?.revision])).digest('hex');
    const stable = !includeTeam || previous === revision;
    const remaining = 32 * 1024 ** 2 - 1024 - (spans ? Buffer.byteLength(JSON.stringify(spans)) : 0);
    const conflict = run.native.length > 1 || run.conflicts > 0;
    if (conflict || (spans && stable) || Date.now() >= deadline) {
      const complete = !!spans && remaining >= 0 && stable;
      const state = complete ? 'native' : conflict ? 'conflict' : 'history';
      const rows = complete ? spans! : run.detail.spans;
      const frozen = rows.map(s => operation(s) === 'invoke_agent' ? { ...s,
        attributes: { ...s.attributes, 'agent_insight.team.coverage': state } } : s);
      // A verified history/native pair describes the root trace only. Independently linked
      // executions must still compete for the same member checks, even with reused IDs.
      const members = includeTeam && complete && run.details.length > 1
        ? projectMembers(run, 32 * 1024 ** 2 - 1024 - Buffer.byteLength(JSON.stringify(frozen))) : undefined;
      return { spans: frozen, projection: { traceRevision: expected, revision,
        incomplete: !complete || !!members?.incomplete, members: members?.members ?? [] } };
    }
    previous = spans ? revision : undefined;
    await delay(Math.min(2000, Math.max(0, deadline - Date.now())), undefined, { signal: context.signal });
  }
}
