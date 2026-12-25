import type { TraceSourceRef, TraceEvent, DispositionStatus, Candidate, CandidateProgress, Evidence, FindingEvidence, DevelopmentPoint, DevelopmentNode, FaultDevelopment, DevelopmentCatalog, FaultImpact, Finding, StoredFinding, Artifacts, ModeNames, RunStatus, RunSummary, RunActivity } from '../../../../../../packages/core/diagnosis/interfaces/diagnosis-report';
export type { TraceSourceRef, TraceEvent, DispositionStatus, Candidate, CandidateProgress, Evidence, FindingEvidence, DevelopmentPoint, DevelopmentNode, FaultDevelopment, DevelopmentCatalog, Finding, Artifacts, ModeNames, RunStatus, RunSummary, RunActivity } from '../../../../../../packages/core/diagnosis/interfaces/diagnosis-report';
import signalNames from './assets/signal-names.json';
export { signalNames };
import faultDimensions from './assets/fault-dimensions.json';
import fixDimensionLabels from './assets/fix-dimensions.json';

export { fixDimensionLabels };





export function splitToolOutput(event: TraceEvent) {
  const output = event.output ?? '';
  const delimiter = output.indexOf('\n->');
  return delimiter === -1 ? { command: event.input || output } :
    { command: output.slice(0, delimiter), result: output.slice(delimiter + 3).trim() };
}

export const dispositionLabels: Record<DispositionStatus, string> = {
  reported: '纳入报告', repaired: '已修复', duplicate: '合并到主候选', excluded: '排除',
};


export const earlyExclusionLevel = '初筛排除';

export function isEarlyExcluded(candidate: Pick<Candidate, 'level'>) {
  return candidate.level === earlyExclusionLevel;
}

export function candidateKey(candidate: Candidate) {
  return candidate.candidate_id ?? `${candidate.step_index}:${candidate.fm_id}`;
}

















const modeCategories = new Map(Object.entries({
  ctx: { label: '上下文', group: '外部故障' },
  exec: { label: '执行', group: '内部故障' },
  input: { label: '输入', group: '外部故障' },
  judge: { label: '判断', group: '内部故障' },
  mem: { label: '记忆', group: '外部故障' },
  plan: { label: '规划', group: '内部故障' },
  sense: { label: '感知', group: '内部故障' },
  tool: { label: '工具', group: '外部故障' },
}));

export const faultDimensionNames = Object.values(faultDimensions).map(({ label }) => label);
const dimensionsBySubcategory = new Map(Object.values(faultDimensions)
  .flatMap(dimension => dimension.subcategories.map(subcategory => [subcategory, dimension.label] as const)));

export function modeCategory(id: string) {
  return dimensionsBySubcategory.get(id.split('.')[0]) ?? '其他';
}

export function modeLabel(id: string, names: ModeNames): string {
  if (Object.hasOwn(names, id) && names[id]) return names[id];
  if (id.startsWith('custom.')) return `自定义故障模式（${id.slice(7)}）`;
  return `未收录故障模式（${id}）`;
}

export function modePath(id: string, names: ModeNames) {
  const category = modeCategories.get(id.split('.')[0]);
  const name = modeLabel(id, names);
  return category ? [category.group, `${modeCategory(id)}维度`, `${category.label}类`, name] : ['其他', name];
}

export function countFaultCategories(modeIds: readonly string[]) {
  const counts = new Map(faultDimensionNames.map(label => [label, 0]));
  for (const id of modeIds) {
    const category = modeCategory(id);
    counts.set(category, (counts.get(category) ?? 0) + 1);
  }
  return [...counts].map(([category, count]) => ({ category, count }));
}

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

export const diagnosisSeverities = ['高', '中', '低'] as const;
const severityRank = new Map<string, number>(diagnosisSeverities.map((level, index) => [level, index]));

export function summarizeCandidates(scan: Candidate[], review: Candidate[] | undefined,
  findings: { step: number; f: Pick<Finding, 'fm_type'> }[], finalized: boolean, progress?: CandidateProgress[]) {
  const initial = new Map(scan.map(candidate => [candidateKey(candidate), candidate]));
  const reviewed = new Map(review?.map(candidate => [candidateKey(candidate), candidate]));
  const provisional = new Map(progress?.map(({ candidateId, confirmed }) => [candidateId, confirmed]));
  const candidates = new Map([...initial, ...reviewed]);
  const findingsByKey = new Map(findings.map(({ step, f }, index) => [step + ':' + f.fm_type, index]));
  return [...candidates].map(([id, reviewedCandidate]) => {
    const original = initial.get(id);
    const earlyExcluded = isEarlyExcluded(original ?? reviewedCandidate);
    const candidate = earlyExcluded && original ? original : reviewedCandidate;
    const suspicion = original?.level ?? candidate.level;
    const findingIndex = !earlyExcluded && finalized && (!candidate.disposition || candidate.disposition.status === 'reported')
      ? findingsByKey.get(candidate.step_index + ':' + candidate.fm_id) : undefined;
    const disposition = reviewed.get(id)?.disposition?.status;
    const confirmed = reviewed.get(id)?.confirmed ?? provisional.get(id);
    const group = earlyExcluded ? 'excluded' : finalized ? (findingIndex === undefined ? 'excluded' : 'confirmed') :
      (disposition === 'reported' || (!disposition && confirmed === true)) ? 'confirmed' :
        (disposition || confirmed === false) ? 'excluded' : 'pending';
    return { id, candidate, suspicion, group, findingIndex } as const;
  }).sort((a, b) => (severityRank.get(a.suspicion) ?? 3) - (severityRank.get(b.suspicion) ?? 3) ||
    a.candidate.step_index - b.candidate.step_index);
}



export function reusableTraceRunId(history: readonly {
  runId: string; status: RunStatus; anchors: readonly number[]; evaluation?: object; ready: readonly string[];
}[]) {
  return history.find(run => run.anchors.length === 0 && !run.evaluation &&
    (run.status === 'queued' || run.status === 'running' || run.status === 'stopping' ||
      (run.status === 'done' && run.ready.includes('output'))))?.runId;
}



export function latestRunsByTrace(runs: RunSummary[]) {
  const latest = new Map<string, RunSummary>();
  for (const run of runs) {
    // Artifact diagnoses have no execution. Each has its own independently addressable report.
    const key = run.executionId ? 'trace:' + run.executionId : 'run:' + run.runId;
    const existing = latest.get(key);
    if (!existing || run.createdAt > existing.createdAt ||
        (run.createdAt === existing.createdAt && run.runId > existing.runId)) latest.set(key, run);
  }
  return [...latest.values()].sort((a, b) =>
    (b.trace?.timestamp ?? b.createdAt).localeCompare(a.trace?.timestamp ?? a.createdAt) || a.executionId.localeCompare(b.executionId));
}
