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
      id, severity, summary: f.name, mode: f.fm_type, step, rootStep: root?.step_index ?? null, confidence: f.confidence,
      sources: [...anchors].map(eventId => eventId ? events.get(eventId)?.meta?.source_refs ?? [] : []),
      evidence: quotes.join('\n'),
      correctionGuidance: skillActions.length ? [...skillActions, f.fix.verification].join('\n') : '',
    };
  });
  return { findings: entries, eligibility };
}
