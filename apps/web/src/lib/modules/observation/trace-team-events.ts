import type { ObservationSpan as Span } from '../../api/modules/observation/observation';

type Fields = Span['attributes'];

function text(value: unknown) {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined;
}

function record(value: unknown): Fields {
  if (typeof value === 'string') {
    if (value.length > 2_000_000 || !value.trimStart().startsWith('{')) return {};
    try { value = JSON.parse(value); } catch { return {}; }
  }
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Fields : {};
}

function result(span: Span) {
  const a = span.attributes;
  return record(a['gen_ai.tool.call.result'] ?? a.output ?? record(a.interaction).output);
}

// History can record that a tool ran without its receipt. Unknown is distinct from zero.
export function createdTasks(span: Span) {
  const reply = result(span);
  if (reply.success === false) return [];
  const tasks = record(reply.data).tasks;
  if (reply.success !== true || !Array.isArray(tasks)) return null;
  const entries = [];
  for (const value of tasks) {
    const task = record(value);
    const id = text(task.task_id);
    if (!id) return null;
    entries.push({ id, assignee: text(task.assignee), description: text(task.description) });
  }
  return entries;
}

function userInput(span: Span) {
  const a = span.attributes;
  const raw = a['openjiuwen.span.input'];
  const message = record(typeof raw === 'string' ? raw.replace(/^(?:你收到一条消息：|You receive a new message:)\s*/, '') : raw);
  if (message.type === 'user input') return text(message.content);
  if (a['evaluation.team.evidence'] === 'team.history.get') return text(a.input);
}

function memberName(span: Span, leader: Span) {
  const a = span.attributes;
  const subject = text(a['openjiuwen.execution.subject.id']);
  const parent = text(leader.attributes['openjiuwen.execution.subject.id']);
  const reported = text(a['agentteam.member.name']);
  if (!subject?.startsWith('team-member:')) return reported ?? subject;
  const prefix = subject.slice(0, subject.lastIndexOf(':') + 1);
  if (parent?.startsWith('team-member:') && !parent.startsWith(prefix)) return;
  const name = subject.slice(prefix.length);
  return reported && reported !== name ? undefined : name;
}

function addUnique<T>(map: Map<string, T | null>, key: string, value: T) {
  map.set(key, map.has(key) && map.get(key) !== value ? null : value);
}

interface Task {
  creator: Span;
  assignee: string;
  receiptIndex: number;
  description?: string;
}

// Only operate on the presentation copy. Exports, diagnosis and ownership use the archive.
// Join by task ID and exact member identity, never time or display name.
export function projectTeamEvents(
  leader: Span, envelope: Span | undefined, events: Span[], calls: Span[],
  owners: ReadonlyMap<string, string>, failed: (span: Span) => boolean, complete: boolean,
) {
  const leaderId = leader.spanId;
  const scope = envelope ?? leader;
  const sameTeam = (span: Span) => span.traceId === leader.traceId && ['agentteam.team.id', 'gen_ai.conversation.id'].every(key =>
    !scope.attributes[key] || !span.attributes[key] || scope.attributes[key] === span.attributes[key]);
  const positions = new Map(calls.map((span, pos) => [span.spanId, pos]));
  const members = new Map<string, Span | null>();
  const claims = new Map<string, string | null>();
  const created = new Map<string, Task | null>();
  const spawned = new Map<string, string | null>();
  const lifetimes = new Map<string, Span | null>();
  const fixed = new Set<string>();
  const assignments = new Map<string, string | null>();
  const names = new Map<string, string>();
  const conflicts = new Map<string, Set<string>>();
  const claimants = new Map<string, Set<string>>();
  const claimCalls = new Map<string, string[]>();
  const conflict = (id: string, ...names: string[]) => {
    conflicts.set(id, new Set([...conflicts.get(id) ?? [], ...names]));
  };
  const claim = (id: string, name: string, call?: Span) => {
    addUnique(claims, id, name);
    const people = claimants.get(id) ?? new Set<string>();
    claimants.set(id, people.add(name));
    if (people.size > 1) conflict(id, ...people);
    if (call) {
      const calls = claimCalls.get(id) ?? [];
      calls.push(text(call.attributes['gen_ai.tool.call.id']) ?? call.spanId);
      claimCalls.set(id, calls);
    }
  };
  let missingReceipt = false;
  for (const span of calls) {
    if (!sameTeam(span) || span.attributes['openjiuwen.execution.subject.kind'] !== 'team_member' ||
        owners.get(span.spanId) !== span.spanId) continue;
    const name = memberName(span, leader);
    if (!name) continue;
    names.set(span.spanId, name);
    addUnique(members, name, span);
  }

  // The native session envelope is a sibling of the projected leader. Only accept its
  // direct task lifetimes and completion, never unrelated roots or another team's events.
  let hasUser = calls.some(span => owners.get(span.spanId) === leaderId &&
    (span.attributes.role === 'user' || span.attributes.trace_kind === 'user'));
  for (const span of events) {
    if (!sameTeam(span) || span.parentSpanId !== scope.spanId || span.attributes['openjiuwen.execution.subject.kind'] === 'team_member') continue;
    const id = text(span.attributes['agentteam.task.id']);
    if (id && span.name === 'task.' + id) addUnique(lifetimes, id, span);
    const user = span.attributes.role === 'user' || span.attributes.trace_kind === 'user';
    if ((span.name === 'team.completed' || user) && !positions.has(span.spanId)) {
      calls.push({ ...span, parentSpanId: leaderId });
      if (user) hasUser = true;
    }
  }

  const prompt = userInput(scope) ?? userInput(leader);
  if (prompt && !hasUser) {
    calls.push({ traceId: leader.traceId, spanId: 'user:' + scope.spanId, parentSpanId: leaderId,
      name: 'user', startTimeUnixNano: scope.startTimeUnixNano, endTimeUnixNano: scope.startTimeUnixNano,
      attributes: { kind: 'message', role: 'user', content: prompt, 'agent_insight.display_source': scope.spanId } });
  }

  for (const span of calls) {
    if (!sameTeam(span) || failed(span)) continue;
    const a = span.attributes;
    const owner = owners.get(span.spanId);
    const tool = a['gen_ai.tool.name'];
    const task = text(a['agentteam.task.id']);
    if (a.kind === 'task' && task) fixed.add(task);
    if (owner === leaderId && tool === 'create_task') {
      const tasks = createdTasks(span);
      if (!tasks) missingReceipt = true;
      tasks?.forEach(({ id, assignee, description }, receiptIndex) => {
        if (!assignee) { missingReceipt = true; return; }
        addUnique(assignments, assignee, id);
        const previous = created.get(id);
        if (previous?.creator === span && previous.assignee === assignee) return;
        if (previous) conflict(id, previous.assignee, assignee);
        addUnique(created, id, { creator: span, assignee, receiptIndex, description });
      });
    } else if (owner === leaderId && tool === 'spawn_teammate') {
      const reply = result(span);
      const name = text(record(reply.data).member_name);
      if (reply.success === true && name) addUnique(spawned, name, span.spanId);
    } else if (owner && names.has(owner) && tool === 'claim_task') {
      const reply = result(span);
      const id = text(record(reply.data).task_id);
      if (reply.success === true && id) claim(id, names.get(owner)!, span);
      else if (task && a['tool.status'] === 'completed' && reply.success !== false) claim(task, names.get(owner)!, span);
    }
  }
  for (const span of events) {
    const id = text(span.attributes['agentteam.task.id']);
    const assignee = text(span.attributes['agentteam.task.assignee']);
    if (id && assignee && sameTeam(span) && !failed(span) && span.parentSpanId === lifetimes.get(id)?.spanId &&
        (span.attributes['agentteam.event_type'] === 'task_claimed' || span.name === 'task.' + id + '.claimed')) {
      claim(id, assignee);
    }
  }

  const parents = new Map<string, string | null>();
  for (const [id, task] of created) {
    if (fixed.has(id)) continue;
    const life = lifetimes.get(id);
    if (!task || life === null) { conflict(id); continue; }
    const { creator, assignee, receiptIndex, description } = task;
    const recorded = text(life?.attributes['agentteam.task.assignee']);
    if (recorded && recorded !== assignee) { conflict(id, recorded, assignee); continue; }
    const spanId = life?.spanId ?? 'task:' + creator.spanId + ':' + receiptIndex;
    const attributes = { ...life?.attributes, kind: 'task', 'agentteam.task.id': id,
      'agentteam.task.assignee': assignee, input: life?.attributes.input ?? { task_id: id, assignee, description },
      ...(claimCalls.has(id) && { 'agentteam.task.claim_calls': claimCalls.get(id) }),
      status: life?.attributes.status ?? life?.attributes['agentteam.task.status'],
      ...(!life && { 'agent_insight.display_source': creator.spanId }) };
    const node = { ...life, traceId: leader.traceId, spanId, parentSpanId: creator.spanId, name: id,
      startTimeUnixNano: life?.startTimeUnixNano ?? creator.startTimeUnixNano, attributes };
    const pos = positions.get(spanId);
    if (pos !== undefined) {
      if (calls[pos].parentSpanId !== leaderId) continue;
      calls[pos] = node;
    } else calls.push(node);

    if (claims.get(id) === assignee) parents.set(assignee, spanId);
    else if (claims.has(id)) conflict(id, assignee, ...claimants.get(id) ?? []);
  }

  // A member handling several tasks appears once at the common parent.
  for (const [id, people] of claimants) {
    if (!created.has(id) && !fixed.has(id)) missingReceipt = true;
    for (const owner of people) {
      if (created.get(id)?.assignee !== owner || conflicts.has(id)) parents.set(owner, null);
    }
  }
  for (const [name, member] of members) {
    if (!complete || (member && member.parentSpanId !== leaderId)) continue;
    if (!member) { conflict(name); continue; }
    if (assignments.get(name) === null) continue;
    const parent = assignments.has(name) || parents.has(name) ? parents.get(name) : spawned.get(name);
    if (parent) calls[positions.get(member.spanId)!] = { ...member, parentSpanId: parent };
  }
  return { ambiguousTasks: conflicts.size > 0, missingReceipt,
    taskConflicts: [...conflicts].map(([id, people]) => ({ id, members: [...people] })) };
}
