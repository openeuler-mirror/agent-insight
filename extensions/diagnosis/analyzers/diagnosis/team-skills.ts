import type { WorkspaceContext } from '../../../../packages/core/foundation/common/context/call-context';
import type { ResolveTeamSkill, TeamSkillObservation } from '../../../../packages/core/diagnosis/interfaces/case-diagnosis-context';
import type { CaseDiagnosisSnapshot } from '../../../../packages/core/diagnosis/interfaces/case-diagnosis-service';
import type { DiagnosisPluginResult } from '../../../../packages/core/diagnosis/interfaces/diagnosis-plugin-service';
import type { DiagnosisEvidence, DiagnosisSkillBaseline } from '../../../../packages/core/diagnosis/interfaces/diagnosis-service';
import { recordedSkill } from '../../../../packages/core/diagnosis/interfaces/trace-skill-evidence';
import type { TeamTraceProjection } from '../../../../packages/core/observation/interfaces/observation-relationships-service';
import { isFailedJiuwenSkillLoad, isJiuwenSkillLoader, type ObservationSpan } from '../../../../packages/core/observation/interfaces/trace-service';

function object(value: unknown): Record<string, unknown> {
  if (typeof value === 'string') {
    try { value = JSON.parse(value); } catch { return {}; }
  }
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

const subject = 'openjiuwen.execution.subject.id';
const kind = 'openjiuwen.execution.subject.kind';
const identity = (skill: DiagnosisSkillBaseline) => JSON.stringify([skill.name, skill.version, skill.digest]);
export const teamSpanKey = (s: ObservationSpan, id = s.spanId) => JSON.stringify([s.traceId, id]);

export function belongsToExecution(s: ObservationSpan, agent: ObservationSpan, byId: ReadonlyMap<string, ObservationSpan>) {
  if (s.traceId !== agent.traceId || agent.attributes[subject] !== s.attributes[subject]) return false;
  const seen = new Set<string>();
  let cursor: ObservationSpan | undefined = s;
  while (cursor && cursor !== agent && cursor.parentSpanId && !seen.has(cursor.spanId)) {
    if (cursor.attributes['gen_ai.operation.name'] === 'invoke_agent' || cursor.attributes.kind === 'agent') return false;
    seen.add(cursor.spanId);
    cursor = byId.get(teamSpanKey(cursor, cursor.parentSpanId));
  }
  return cursor === agent;
}

// History-only records omit tool bodies. Recover a package only from a complete, correlated
// native execution. A path read is part of that package, never another Skill invocation.
function loadedFiles(loads: ObservationSpan[], name: string) {
  const files = new Map<string, string>();
  for (const load of loads) {
    const a = load.attributes;
    const args = object(a['gen_ai.tool.call.arguments']);
    const result = object(a['gen_ai.tool.call.result']);
    const data = object(result.data);
    const path = args.relative_file_path ?? 'SKILL.md';
    if (!a['agent_insight.native.span_id'] || !a['agent_insight.native.trace_id'] ||
        args.skill_name !== name || (data.skill_name != null && data.skill_name !== name) ||
        typeof path !== 'string' || !/^[\w.-]+(?:\/[\w.-]+)*$/.test(path) || path.split('/').includes('..') ||
        result.success !== true || result.truncated || data.truncated || data.skill_content_truncated ||
        typeof data.skill_content !== 'string' || !data.skill_content.trim() ||
        files.has(path) && files.get(path) !== data.skill_content) return;
    files.set(path, data.skill_content);
  }
  return files.has('SKILL.md') ? files : undefined;
}

interface TeamReview {
  context: WorkspaceContext;
  spans: ObservationSpan[];
  team?: TeamTraceProjection;
  snapshot?: CaseDiagnosisSnapshot;
  evidence: readonly DiagnosisEvidence[];
  skills: DiagnosisSkillBaseline[];
  findings: DiagnosisPluginResult['findings'][number][];
  resolve?: ResolveTeamSkill;
}

// Both the model analyzer and the deterministic review use the same frozen team evidence.
export async function reviewTeamSkills({ context, spans, team, snapshot, evidence, skills, findings, resolve }: TeamReview) {
  const all = [...spans, ...team?.members.flatMap(m => m.spans) ?? []];
  const agents = all.filter(s => s.attributes['gen_ai.operation.name'] === 'invoke_agent');
  const leaders = agents.filter(s => s.attributes[kind] === 'team_leader');
  if (!leaders.length) return [];
  const [root] = leaders;
  const byId = new Map(all.map(s => [teamSpanKey(s), s]));
  const rows: TeamSkillObservation[] = [];
  const points = snapshot?.results.filter(r => r.evaluator === 'preset-team-checks' && r.version === '1.0.0' &&
    r.humanScore == null).flatMap(r => Array.isArray(r.evidence?.points) ? r.evidence.points : []) ?? [];
  const complete = leaders.length === 1 && !team?.incomplete && all.length === byId.size &&
    (!team || !snapshot || team.traceRevision === snapshot.traceRevision);
  const belongs = (s: ObservationSpan, agent: ObservationSpan) => belongsToExecution(s, agent, byId);
  for (const agent of agents) {
    const a = agent.attributes;
    const owner = a[subject];
    const leader = agent === root;
    if (typeof owner !== 'string' || !owner || !leader && a[kind] !== 'team_member') continue;
    const direct = leader || (agent.traceId === root.traceId ? agent.parentSpanId === root.spanId :
      team?.members.some(m => m.traceId === agent.traceId && !agent.parentSpanId)) &&
      (a['openjiuwen.execution.subject.parent_id'] == null || a['openjiuwen.execution.subject.parent_id'] === root.attributes[subject]) &&
      (a['agentteam.team.id'] == null || a['agentteam.team.id'] === root.attributes['agentteam.team.id']);
    const unique = agents.filter(s => s.attributes[subject] === owner).length === 1;
    const calls = all.filter(s => isJiuwenSkillLoader(s) && belongs(s, agent));
    const names = new Set(calls.map(s => s.attributes['skill.name']));
    // A swarm leader may inspect the member dependencies before delegation. Its
    // delivery contract belongs to the recorded team asset, not those previews.
    const teamAsset = leader && a['evaluation.team.source'] === 'swarm_skill'
      ? a['evaluation.team.asset'] : undefined;
    for (const name of names) {
      if (typeof name !== 'string' || !name || name.length > 200) continue;
      if (teamAsset !== undefined && name !== teamAsset) continue;
      const loads = calls.filter(s => s.attributes['skill.name'] === name);
      const primary = loads.filter(s => !object(s.attributes['gen_ai.tool.call.arguments']).relative_file_path);
      const load = primary[0] ?? loads[0];
      const row: TeamSkillObservation = { name, agent: String(a['gen_ai.agent.name'] || owner), leader,
        traceId: agent.traceId, executionSpanId: agent.spanId, subjectId: owner, spanId: load.spanId, checks: [] };
      rows.push(row);
      if (!complete || !direct || !unique || primary.length !== 1 ||
          loads.some(s => !s.endTimeUnixNano || isFailedJiuwenSkillLoad(s) || s.attributes['agent_insight.skill.owner_unresolved'])) continue;
      const pin = recordedSkill(load);
      const files = a['agent_insight.team.coverage'] === 'native' && loads.every(s =>
        s.attributes['evaluation.team.evidence'] === 'team.history.get') ? loadedFiles(loads, name) : undefined;
      const baseline = files && resolve ? await resolve(context, name, Number(BigInt(load.startTimeUnixNano) / 1000000n), files)
        : pin && skills.find(s => s.digest && identity(s) === identity(pin));
      if (!baseline?.digest || baseline.name !== name || pin && (pin.version !== baseline.version ||
          pin.digest && pin.digest !== baseline.digest) || loads.some(s => {
            const digest = s.attributes['evaluation.team.package_digest'];
            return digest && digest !== baseline.digest;
          })) continue;
      row.baseline = baseline;
      if (!skills.some(s => identity(s) === identity(baseline))) skills.push(baseline);
      for (const point of points) {
        const proof = object(object(point.evidence).json);
        const check = object(proof.check);
        const delivery = check.tool === 'delivery';
        if (!check.validIds || proof.subjectId !== owner || proof.traceId !== agent.traceId ||
            (proof.executionSpanId !== undefined && proof.executionSpanId !== agent.spanId) ||
            typeof proof.spanId !== 'string' || proof.teamRevision !== team?.revision ||
            proof.traceRevision !== (leader || agent.traceId === root.traceId ? team?.traceRevision :
              team?.members.find(m => m.traceId === agent.traceId)?.revision) || proof.rootTraceId !== root.traceId) continue;
        const event = byId.get(teamSpanKey(agent, proof.spanId));
        if (!event?.endTimeUnixNano || (delivery ? !leader || event !== root : leader || !belongs(event, agent) ||
            event.attributes['gen_ai.tool.name'] !== 'send_message')) continue;
        const label = String(point.label);
        const detail = JSON.stringify({ expected: proof.expected, actual: proof.actual });
        const item: TeamSkillObservation['checks'][number] = { label, detail, spanId: event.spanId,
          status: point.score === 100 ? 'passed' : point.score === 0 ? 'failed' : 'unknown' };
        row.checks.push(item);
        // A score alone does not demonstrate a rule defect. Check the exact clause in the
        // executed body and ensure the failing action occurred after loading the rule.
        if (point.score !== 0 || (names.size !== 1 && teamAsset !== name) ||
            typeof check.rule !== 'string' || !check.rule.trim() ||
            !files?.get('SKILL.md')?.split(/\r?\n/).some(line => line.trim() === check.rule) ||
            !Array.isArray(proof.expected) || !Array.isArray(proof.actual) ||
            BigInt(load.endTimeUnixNano!) > BigInt(delivery ? event.endTimeUnixNano : event.startTimeUnixNano)) continue;
        item.finding = findings.length;
        findings.push({ code: 'TEAM_RULE_' + (item.finding + 1), skill: baseline, evidence,
          explanation: [label, check.rule, detail, agent.traceId + ' / ' + event.spanId].join('\n') });
      }
    }
  }
  return rows;
}
