import { teamCheckList } from '../../../../packages/core/evaluation/interfaces/evaluation-service';
import type { Evaluator } from '../../../../packages/core/evaluation/interfaces/evaluation-service';
import { asEvaluatorResult } from '../judge';
import { asRecord, firstText, isToolSpan, readPinnedSpans, structuredValue, toolIdentity, toolStatus } from '../trace-evidence';
import { statusOf, toScore } from '../result-metric';

const ref = { key: 'preset-team-checks', version: '1.0.0' };
const subject = 'openjiuwen.execution.subject.id';
const role = 'openjiuwen.execution.subject.kind';
const displayName = 'openjiuwen.execution.subject.display_name';

// The reference is an explicit rubric. Missing instrumentation is not a failed business check.
function validIds(value: unknown): string[] | undefined {
  const ids = asRecord(structuredValue(value)).validIds;
  if (Array.isArray(ids) && ids.length <= 100 && ids.every(id =>
    typeof id === 'string' && id.length <= 160 && id.trim() && id === id.trim())) return ids;
}

export const teamChecks: Evaluator = {
  ...ref, required: ['trajectory'],
  async evaluate(context, input, reader) {
    const checks = teamCheckList(structuredValue(input.referenceTrajectory));
    if (!checks) {
      return asEvaluatorResult(ref, input.caseId, { summary: '请在参考轨迹中配置成员与交接检查项 teamChecks。' });
    }
    const root = await readPinnedSpans(context, input, reader);
    const team = input.trajectory && await reader.readTeam?.(context, input.trajectory);
    const revisions = new Map(team?.members.map(m => [m.traceId, m.revision]));
    const spans = team?.members.length ? [...root, ...team.members.flatMap(m => m.spans)].sort((a, b) =>
      a.startTimeUnixNano.length - b.startTimeUnixNano.length || a.startTimeUnixNano.localeCompare(b.startTimeUnixNano) ||
      a.traceId.localeCompare(b.traceId) || a.spanId.localeCompare(b.spanId)) : root;
    const keyOf = (s: typeof root[number], id = s.spanId) => s.traceId + ':' + id;
    const agents = new Map<string, Set<string>>();
    const owners = new Map<string, string>();
    const leaders = new Set<string>();
    for (const span of spans) {
      const a = span.attributes;
      const id = firstText(a[subject]);
      if (!id || isToolSpan(span) || a.kind === 'skill' || !['team_leader', 'team_member', 'subagent'].includes(String(a[role]))) continue;
      if (a[role] === 'team_leader') leaders.add(id);
      for (const key of [id, firstText(a[displayName], a['gen_ai.agent.name'], a['agent.name'])]) {
        if (key) agents.set(key, (agents.get(key) ?? new Set<string>()).add(id));
      }
      owners.set(keyOf(span), id);
    }
    const parents = new Map(spans.map(span => [keyOf(span), span.parentSpanId && keyOf(span, span.parentSpanId)]));
    const calls = spans.flatMap(span => {
      const a = span.attributes;
      if (a['agent_insight.skill.owner_unresolved'] || !span.endTimeUnixNano ||
          !(isToolSpan(span) || a.kind === 'skill' || a['skill.name'] || a['gen_ai.operation.name'] === 'execute_skill')) return [];
      let current: string | undefined = keyOf(span);
      const visited = new Set<string>();
      while (current && !owners.has(current) && !visited.has(current)) {
        visited.add(current);
        current = parents.get(current);
      }
      const owner = current && owners.get(current);
      if (!owner || a[subject] && a[subject] !== owner) return [];
      const identity = toolIdentity(span);
      return [{ span, owner, identity }];
    });
    const handoffs = new Map<number, string[]>();
    const outcomes: (number | null | 'skipped')[] = [];
    let weight = 0;
    let earned = 0;
    const points = checks.map(check => {
      const label = check.member + ' · ' + check.label;
      if (check.when) {
        const prerequisite = outcomes[check.when.check - 1];
        if (prerequisite === null || prerequisite === 'skipped' || (prerequisite === 100) !== check.when.passed) {
          const pending = prerequisite === null;
          outcomes.push(pending ? null : 'skipped');
          return { label, score: null, status: pending ? 'unknown' : 'not_applicable',
            evidence: { json: { check, prerequisite } } };
        }
      }
      weight += check.weight ?? 1;
      const ids = agents.get(check.member);
      const matched = calls.filter(({ owner, identity }) => ids?.size === 1 && ids.has(owner) &&
        (check.skill ? identity.skillName === check.skill : identity.name === check.tool));
      if (check.validIds) {
        const spec = check.validIds;
        const delivery = 'mergeFrom' in spec;
        const leader = root.find(span => span.attributes[role] === 'team_leader' &&
          span.attributes['gen_ai.operation.name'] === 'invoke_agent' && !span.parentSpanId);
        const call = matched.length === 1 ? matched[0] : undefined;
        const span = delivery ? leader : call?.span;
        const owner = span && firstText(span.attributes[subject]);
        const a = span?.attributes ?? {};
        const args = asRecord(structuredValue(a['gen_ai.tool.call.arguments']));
        const result = asRecord(structuredValue(a['gen_ai.tool.call.result']));
        const toLeader = args.to === 'team-leader' || args.to === 'leader' || args.to === leader?.attributes[subject] && !!args.to;
        const expected = delivery ? spec.mergeFrom.every(i => handoffs.has(i))
          ? [...new Set(spec.mergeFrom.flatMap(i => handoffs.get(i)!))].filter(id => !spec.exclude.includes(id))
          : undefined : spec.expected;
        const actual = !team?.incomplete && leaders.size === 1 && span?.endTimeUnixNano && ids?.size === 1 &&
          owner && ids.has(owner) && !a['error.type'] && a['otel.status_code'] !== 'ERROR'
          ? delivery ? validIds(input.output) : toLeader && !leaders.has(owner) && result.success === true
            ? validIds(args.content) : undefined : undefined;
        if (actual && !delivery) handoffs.set(outcomes.length + 1, actual);
        const score = !expected || !actual ? null : expected.length === actual.length &&
          new Set(actual).size === actual.length && expected.every(id => actual.includes(id)) ? 100 : 0;
        outcomes.push(score);
        if (score === 100) earned += check.weight ?? 1;
        return { label, score, status: score === null ? 'unknown' : statusOf(score),
          evidence: { json: { check, actual, expected, subjectId: owner, spanId: span?.spanId, traceId: span?.traceId,
            ...(span && team && { rootTraceId: input.trajectory?.traceId, teamRevision: team.revision,
              traceRevision: revisions.get(span.traceId) ?? team.traceRevision }) } } };
      }
      const call = matched.at(-1);
      const fields = call?.span.attributes ?? {};
      const raw = fields['gen_ai.tool.call.result'] ?? fields['gen_ai.tool.output'] ?? fields.output;
      const result = asRecord(structuredValue(raw));
      const status = call && toolStatus(call.span)?.toLowerCase();
      const failed = result.success === false || !!result.error || !!fields['error.type'] ||
        ['error', 'failed', 'timed_out', 'status_code_error', 'interrupted', 'timeout'].includes(status ?? '');
      const known = leaders.size === 1 && call && (failed || (check.field ? Object.keys(result).length > 0 :
        (status ? ['completed', 'success', 'ok'].includes(status) : raw != null && raw !== '')));
      const score = !known ? null : failed || (check.field && (!Object.hasOwn(result, check.field) ||
        result[check.field] !== check.equals)) ? 0 : 100;
      outcomes.push(score);
      if (score === 100) earned += check.weight ?? 1;
      return { label, score, status: score === null ? 'unknown' : statusOf(score),
        evidence: { json: { check, subjectId: call?.owner, traceId: call?.span.traceId ?? input.trajectory?.traceId,
          ...(call && revisions.has(call.span.traceId) && { rootTraceId: input.trajectory?.traceId,
            teamRevision: team?.revision, traceRevision: revisions.get(call.span.traceId) }),
          spanId: call?.span.spanId, matched: matched.length, actual: check.field ? result[check.field] : undefined } } };
    });
    const pending = outcomes.filter(value => value === null).length;
    const skipped = outcomes.filter(value => value === 'skipped').length;
    const passed = points.filter(p => p.score === 100).length;
    return asEvaluatorResult(ref, input.caseId, { points,
      evidence: { earnedWeight: earned, applicableWeight: weight, skipped, pending, ...(team && { teamRevision: team.revision, incomplete: team.incomplete }) },
      ...(pending || !weight ? {} : { score: toScore(earned / weight) }),
      summary: '成员与交接检查通过 ' + passed + '/' + (checks.length - skipped) + '，待补证 ' + pending +
        (skipped ? '，不适用 ' + skipped : '') + '。' });
  },
};
