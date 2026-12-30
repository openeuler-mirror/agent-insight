import { inTeamSession, teamDispatches, teamSessionId } from '../../../../packages/core/observation/interfaces/observation-relationships-service';
import type { TeamCheck } from '../../../../packages/core/evaluation/interfaces/evaluation-service';
import type { ObservationSpan } from '../../../../packages/core/observation/interfaces/trace-service';
import { firstText, isModelSpan, isToolSpan, toolIdentity, traceOperation } from '../trace-evidence';

const subject = 'openjiuwen.execution.subject.id';
const role = 'openjiuwen.execution.subject.kind';
const parent = 'openjiuwen.execution.subject.parent_id';
const task = 'agentteam.task.id';
const scope = ['device.id', 'evaluation.run_id', 'evaluation.case_id', 'agentteam.team.id'];
const key = (span: ObservationSpan, id = span.spanId) => JSON.stringify([span.traceId, id]);
const isCall = (s: ObservationSpan) => isToolSpan(s) || s.attributes.kind === 'skill' ||
  !!s.attributes['skill.name'] || traceOperation(s) === 'execute_skill';

interface Execution {
  span: ObservationSpan;
  id: string;
  taskId?: string;
  calls: { span: ObservationSpan; identity: ReturnType<typeof toolIdentity> }[];
}

// A subject can execute more than once. Names are aliases for subjects, never execution keys.
export function indexTeamExecutions(spans: readonly ObservationSpan[], rootTrace: string | undefined, incomplete: boolean) {
  const byKey = new Map(spans.map(s => [key(s), s]));
  const executions = new Map<string, Execution>();
  const aliases = new Map<string, Set<string>>();
  const messageAliases = new Map<string, Set<string>>();
  const bySubject = new Map<string, Execution[]>();
  const leaders: Execution[] = [];
  const boundaries = new Set<string>();
  for (const span of spans) {
    const a = span.attributes;
    const id = firstText(a[subject]);
    const op = traceOperation(span);
    // Older snapshots have only a subject and role. A chat carrying those attributes is not an execution.
    if (op !== 'invoke_agent' && (op != null || !a[role] || isCall(span) || isModelSpan(span))) continue;
    boundaries.add(key(span));
    if (!id || !['team_leader', 'team_member', 'subagent'].includes(String(a[role]))) continue;
    const exec: Execution = { span, id, taskId: firstText(a[task]), calls: [] };
    executions.set(key(span), exec);
    if (a[role] === 'team_leader') leaders.push(exec);
    const group = bySubject.get(id) ?? [];
    group.push(exec);
    bySubject.set(id, group);
    // Keep the rubric's preferred name stable. Messages can use any unique runtime address.
    const names = [a['openjiuwen.execution.subject.display_name'], a['gen_ai.agent.name'], a['agent.name']];
    for (const name of [id, firstText(...names)]) {
      if (name) aliases.set(name, (aliases.get(name) ?? new Set<string>()).add(id));
    }
    for (const value of [id, ...names]) {
      const name = firstText(value)?.trim();
      if (name) messageAliases.set(name, (messageAliases.get(name) ?? new Set<string>()).add(id));
    }
  }
  const leader = leaders.length === 1 && leaders[0].span.traceId === rootTrace && !leaders[0].span.parentSpanId
    ? leaders[0] : undefined;
  const session = teamSessionId(leader?.span);
  const inScope = (s: ObservationSpan) => leader && inTeamSession(session, s) && !scope.some(k =>
    leader.span.attributes[k] && s.attributes[k] && s.attributes[k] !== leader.span.attributes[k]);
  const nearest = new Map<string, Execution | undefined>();
  function ancestor(span: ObservationSpan) {
    const path = new Set<string>();
    let cursor = span.parentSpanId && key(span, span.parentSpanId);
    while (cursor && !nearest.has(cursor) && !boundaries.has(cursor)) {
      const row = byKey.get(cursor);
      if (!row || path.has(cursor) || !inScope(row)) { cursor = undefined; break; }
      path.add(cursor);
      cursor = row.parentSpanId && key(row, row.parentSpanId);
    }
    const result = cursor ? executions.get(cursor) ?? nearest.get(cursor) : undefined;
    for (const step of path) nearest.set(step, result);
    return result;
  }

  const assignments = leader && teamDispatches(leader.span, spans);
  for (const span of spans) {
    const a = span.attributes;
    if (!isCall(span) || !span.endTimeUnixNano || a['agent_insight.skill.owner_unresolved'] || !inScope(span)) continue;
    const owner = ancestor(span);
    if (!owner || a[subject] && a[subject] !== owner.id) continue;
    owner.calls.push({ span, identity: toolIdentity(span) });
  }

  function linked(exec: Execution): boolean {
    if (!leader || !inScope(exec.span)) return false;
    const seen = new Set<Execution>();
    let current = exec;
    while (current !== leader) {
      if (seen.has(current)) return false;
      seen.add(current);
      const upper = current.span.parentSpanId ? ancestor(current.span) : current.span.traceId !== rootTrace ? leader : undefined;
      const declared = firstText(current.span.attributes[parent]);
      if (!current.span.parentSpanId && current.span.traceId !== rootTrace) {
        const request = 'openjiuwen.request.id';
        const childRequest = firstText(current.span.attributes[request]);
        // Older snapshots can lack both session IDs but still carry the same verified request.
        if (session === null || teamSessionId(current.span) !== session) return false;
        if (childRequest) {
          if (childRequest !== leader.span.attributes[request]) return false;
        } else if (!session || declared !== leader.id || !current.taskId || assignments?.get(current.taskId) !== current.id) return false;
      }
      if (!upper || !inScope(upper.span) || declared && declared !== upper.id) return false;
      current = upper;
    }
    return true;
  }

  function resolve(check: TeamCheck) {
    const ids = aliases.get(check.member);
    const all = [...(ids ?? [])].flatMap(id => bySubject.get(id) ?? []);
    const result = (resolution: string, execution?: Execution) => ({ resolution, execution, matchedExecutions: all.length });
    if (incomplete || byKey.size !== spans.length || leader?.span.attributes['agent_insight.team.coverage'] === 'conflict') {
      return result('incomplete_evidence');
    }
    if (!leader) return result('unresolved_leader');
    if (!all.length) return result('missing_execution');
    if (ids?.size !== 1) return result('ambiguous_execution');
    const assigned = (entry: Execution) => entry.taskId && assignments?.get(entry.taskId);
    const delegated = all.filter(entry => assigned(entry) === entry.id);
    const candidates = check.taskId ? all.filter(e => e.taskId === check.taskId) : delegated.length ? delegated : all;
    if (!candidates.length) return result('task_not_found');
    if (candidates.length !== 1) return result('ambiguous_execution');
    const selected = candidates[0];
    const owner = assigned(selected);
    if (!linked(selected) || owner !== undefined && (owner !== selected.id ||
        (selected.span.parentSpanId && ancestor(selected.span) !== leader))) return result('conflicting_execution');
    return result(check.taskId ? 'task' : delegated.length ? 'dispatch' : 'unique', selected);
  }
  function messageSubject(value: unknown) {
    if (typeof value !== 'string' || !value.trim()) return;
    const name = value.trim();
    const ids = messageAliases.get(name);
    if (name === 'leader' || name === 'team-leader') {
      if (!ids || ids.size === 1 && leader && ids.has(leader.id)) return leader?.id;
      return;
    }
    // An explicitly addressed peer need not have an execution in this snapshot.
    if (!ids) return name;
    if (ids.size === 1) return ids.values().next().value;
  }
  return { leader, resolve, messageSubject };
}
