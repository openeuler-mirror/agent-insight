import { teamCheckList } from '../../../../packages/core/evaluation/interfaces/evaluation-service';
import type { Evaluator } from '../../../../packages/core/evaluation/interfaces/evaluation-service';
import { asEvaluatorResult } from '../judge';
import { asRecord, readPinnedSpans, structuredValue, toolStatus } from '../trace-evidence';
import { indexTeamExecutions } from './team-executions';
import { statusOf, toScore } from '../result-metric';

const ref = { key: 'preset-team-checks', version: '1.0.0' };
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
    const { leader, resolve } = indexTeamExecutions(spans, input.trajectory?.traceId, !!team?.incomplete);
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
      const { execution, matchedExecutions, resolution } = resolve(check);
      const matched = execution?.calls.filter(({ identity }) =>
        check.skill ? identity.skillName === check.skill : identity.name === check.tool) ?? [];
      const traceId = execution?.span.traceId;
      const proof = { check, resolution, matchedExecutions, matchedCalls: matched.length, matched: matched.length,
        ...(execution && { subjectId: execution.id, executionSpanId: execution.span.spanId, taskId: execution.taskId, traceId }),
        ...(team && { rootTraceId: input.trajectory?.traceId, teamRevision: team.revision,
          ...(traceId && { traceRevision: revisions.get(traceId) ?? team.traceRevision }) }) };
      // A call cannot select its execution. A conflicting task on the call also rules out treating it as a retry.
      const tasks = new Set([execution?.taskId, ...matched.map(({ span }) => span.attributes['agentteam.task.id'])].filter(Boolean));
      const taskConflict = tasks.size > 1;
      if (check.validIds) {
        const spec = check.validIds;
        const delivery = 'mergeFrom' in spec;
        const call = matched.length === 1 && !taskConflict ? matched[0] : undefined;
        const span = delivery ? execution === leader ? leader?.span : undefined : call?.span;
        const a = span?.attributes ?? {};
        const args = asRecord(structuredValue(a['gen_ai.tool.call.arguments']));
        const result = asRecord(structuredValue(a['gen_ai.tool.call.result']));
        const toLeader = args.to === 'team-leader' || args.to === 'leader' || args.to === leader?.id && !!args.to;
        const expected = delivery ? spec.mergeFrom.every(i => handoffs.has(i))
          ? [...new Set(spec.mergeFrom.flatMap(i => handoffs.get(i)!))].filter(id => !spec.exclude.includes(id))
          : undefined : spec.expected;
        const actual = span?.endTimeUnixNano && execution && !a['error.type'] && a['otel.status_code'] !== 'ERROR'
          ? delivery ? validIds(input.output) : toLeader && execution !== leader && result.success === true
            ? validIds(args.content) : undefined : undefined;
        if (actual && !delivery) handoffs.set(outcomes.length + 1, actual);
        const score = !expected || !actual ? null : expected.length === actual.length &&
          new Set(actual).size === actual.length && expected.every(id => actual.includes(id)) ? 100 : 0;
        outcomes.push(score);
        if (score === 100) earned += check.weight ?? 1;
        return { label, score, status: score === null ? 'unknown' : statusOf(score),
          evidence: { json: { ...proof, actual, expected, spanId: span?.spanId } } };
      }
      const call = !taskConflict ? matched.at(-1) : undefined;
      const fields = call?.span.attributes ?? {};
      const raw = fields['gen_ai.tool.call.result'] ?? fields['gen_ai.tool.output'] ?? fields.output;
      const result = asRecord(structuredValue(raw));
      const status = call && toolStatus(call.span)?.toLowerCase();
      const failed = result.success === false || !!result.error || !!fields['error.type'] ||
        ['error', 'failed', 'timed_out', 'status_code_error', 'interrupted', 'timeout'].includes(status ?? '');
      const known = call && (failed || (check.field ? Object.keys(result).length > 0 :
        (status ? ['completed', 'success', 'ok'].includes(status) : raw != null && raw !== '')));
      const score = !known ? null : failed || (check.field && (!Object.hasOwn(result, check.field) ||
        result[check.field] !== check.equals)) ? 0 : 100;
      outcomes.push(score);
      if (score === 100) earned += check.weight ?? 1;
      return { label, score, status: score === null ? 'unknown' : statusOf(score),
        evidence: { json: { ...proof, spanId: call?.span.spanId, actual: check.field ? result[check.field] : undefined } } };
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
