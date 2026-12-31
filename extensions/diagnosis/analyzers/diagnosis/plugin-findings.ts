import type { TeamSkillObservation } from '../../../../packages/core/diagnosis/interfaces/case-diagnosis-context';
import type { DiagnosisPluginResult } from '../../../../packages/core/diagnosis/interfaces/diagnosis-plugin-service';
interface DiagnosisOptimizationFinding { id: string; severity: 'high' | 'medium' | 'low'; summary: string; evidence: string; correctionGuidance: string }
import type { Artifacts, Finding, DevelopmentNode, TraceSourceRef } from '../../../../packages/core/diagnosis/interfaces/diagnosis-report';
export function publishedFindings(output: Artifacts['output']): { step: number; f: Finding }[] {
  return (output ?? []).flatMap(({ step_index: step, fm_list }) => fm_list.flatMap(({ development, ...finding }) => {
    if (!Array.isArray(development)) return [{ step, f: { ...finding, development } }];
    const manifestation = development.find(point => point.kind === 'manifestation');
    if (!manifestation) return [];
    const root = development.find(point => point.kind === 'root_cause');
    const anchor = ({ step_index, event_id, note }: DevelopmentNode) => ({ step_index, event_id, note });
    const additional_points = development.filter(point => point.kind !== 'manifestation' && point.kind !== 'root_cause');
    return [{ step, f: { ...finding, development: {
      manifestation: anchor(manifestation), root_cause: root ? anchor(root) : null, additional_points,
    } } }];
  }));
}



type PublishedFinding = DiagnosisOptimizationFinding & {
  mode: string;
  step: number;
  rootStep: number | null;
  confidence: Finding['confidence'];
  sources: TraceSourceRef[][];
  actions: Finding['fix']['actions'];
};

export function optimizationFindings(data: Artifacts) {
  const findings = publishedFindings(data.output);
  const events = new Map(data.trajectory?.events.map(event => [event.event_id, event]));
  const roots = new Set(data.trajectory?.events.map(event => event.step_index));
  const eligibility: Record<string, string | null> = {};
  const entries = findings.map(({ step, f }): PublishedFinding => {
    const root = f.development.root_cause;
    const id = `${step}:${f.fm_type}`;
    const severity = f.level === '高' ? 'high' : f.level === '中' ? 'medium' : 'low';
    const quotes = f.evidence.flatMap(ref => {
      const event = events.get(ref.event_id);
      return event && ref.quote.trim() ? [`[步骤 ${event.step_index}] ${ref.quote}`] : [];
    });
    const skillActions = (f.fix.actions ?? []).filter(item => item.dimension === 'skill').map(item => item.action);
    const noEvidence = !root || !roots.has(root.step_index) || !quotes.length || !root.note.trim();
    eligibility[id] = noEvidence ? '缺少可追溯的根因证据'
      : f.fm_type.startsWith('tool.') ? '外部工具故障不直接进入 Skill 修改'
      : !skillActions.length ? '没有 Skill 修复建议' : null;
    if (root) quotes.unshift(`[步骤 ${root.step_index}] ${root.note}`);
    const anchors = new Set([root?.event_id, f.development.manifestation.event_id, ...f.evidence.map(ref => ref.event_id)]);
    return {
      id, severity, actions: f.fix.actions ?? [], summary: f.name, mode: f.fm_type, step, rootStep: root?.step_index ?? null, confidence: f.confidence,
      sources: [...anchors].map(eventId => eventId ? events.get(eventId)?.meta?.source_refs ?? [] : []),
      evidence: quotes.join('\n'),
      correctionGuidance: skillActions.length ? [...skillActions, f.fix.verification].join('\n') : '',
    };
  });
  return { findings: entries, eligibility };
}

// A name in model prose can select a cited load, but can never establish ownership.
// Linked member traces have both the execution and load scoped by linkedDiagnosisSpans.
function namedSkills(action: string, rows: TeamSkillObservation[]) {
  const names = new Set(action.match(/[A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+)*/g));
  return rows.filter(row => names.has(row.name));
}

function citedOwner(action: string, rows: TeamSkillObservation[], root: string, sources: TraceSourceRef[][]) {
  const matches = namedSkills(action, rows);
  if (matches.length !== 1) return;
  const row = matches[0];
  const { baseline, subjectId, executionSpanId, traceId, spanId, agent } = row;
  if (!subjectId || !executionSpanId || !traceId || !spanId || !agent || !baseline?.digest || !/^sha256:[a-f0-9]{64}$/.test(baseline.digest) ||
      baseline.name !== row.name || !Number.isSafeInteger(baseline.version) || baseline.version < 1 ||
      rows.some(other => (other.subjectId === subjectId || other.agent === agent) &&
        (other.traceId !== traceId || other.executionSpanId !== executionSpanId))) return;
  const prefix = traceId === root ? '' : traceId + ':';
  const executionId = root + ':' + prefix + executionSpanId;
  if (sources.some(refs => refs.length === 1 && refs[0].executionId === executionId &&
      refs[0].spanId === prefix + spanId)) return row;
}

/** Preserve all source indexes (including TEAM_RULE_*). Append one optimization point
 * per verified target under its original fault, keeping unrelated instructions separate. */
export function linkTeamActions(result: DiagnosisPluginResult, output: ReturnType<typeof optimizationFindings>) {
  const payload = result.report.payload;
  if (!Array.isArray(payload?.teamSkills) || payload.teamActions !== undefined) return result;
  const rows = payload.teamSkills as unknown as TeamSkillObservation[];
  const findings = [...result.findings];
  const teamActions: { source: number; finding: number; actions: number[] }[] = [];
  output.findings.forEach((issue, source) => {
    const original = result.findings[source];
    if (!original || original.code !== issue.id || output.eligibility[issue.id] !== null ||
        !original.evidence.length) return;
    // A single execution may be the only quoted source even though the model also
    // recommends changing another member. Never send both instructions to one Skill.
    if (original.skill) {
      const mixed = issue.actions.some(({ dimension, action }) => dimension === 'skill' &&
        namedSkills(action, rows).some(row => row.name !== original.skill?.name));
      if (!mixed) return;
      const { skill: _ambiguous, ...unbound } = original;
      findings[source] = unbound;
    }
    const traces = new Set(original.evidence.flatMap(e => e.traceId ? [e.traceId] : []));
    const [root] = traces;
    if (traces.size !== 1 || !root) return;
    const grouped = new Map<TeamSkillObservation, number[]>();
    issue.actions.forEach(({ dimension, action }, index) => {
      if (dimension !== 'skill') return;
      const owner = citedOwner(action, rows, root, issue.sources);
      if (!owner) return;
      const indexes = grouped.get(owner) ?? [];
      indexes.push(index);
      grouped.set(owner, indexes);
    });
    for (const [owner, actions] of grouped) {
      const guidance = actions.map(index => issue.actions[index].action).join('\n');
      const finding = findings.length;
      teamActions.push({ source, finding, actions });
      findings.push({
        code: 'TEAM_ACTION_' + source + '_' + actions[0], skill: owner.baseline,
        explanation: issue.summary + ' · ' + owner.name + '\n' + guidance,
        correctionGuidance: guidance, evidence: original.evidence,
      });
    }
  });
  return { ...result, findings, report: { ...result.report, payload: { ...payload, teamActions } } };
}
