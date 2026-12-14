interface DiagnosisOptimizationFinding { id: string; severity: 'high' | 'medium' | 'low'; summary: string; evidence: string; correctionGuidance: string }
import { publishedFindings, type Artifacts, type Finding } from './trace-diagnosis-presentation';

type PublishedFinding = DiagnosisOptimizationFinding & {
  mode: string;
  step: number;
  rootStep: number | null;
  confidence: Finding['confidence'];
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
    return {
      id, severity, summary: f.name, mode: f.fm_type, step, rootStep: root?.step_index ?? null, confidence: f.confidence,
      evidence: quotes.join('\n'),
      correctionGuidance: skillActions.length ? [...skillActions, f.fix.verification].join('\n') : '',
    };
  });
  return { findings: entries, eligibility };
}
