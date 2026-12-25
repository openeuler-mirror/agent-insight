import { readCaseDiagnosisContext, type TeamSkillObservation } from '../../../../../../packages/core/diagnosis/interfaces/case-diagnosis-context';
import type { DiagnosisRun, DiagnosisSkillBaseline } from '../../api/modules/diagnosis/diagnosis';
import type { SkillVersionFiles } from '../../api/modules/optimization/optimization';

export const baselineKey = (skill: DiagnosisSkillBaseline) => JSON.stringify([skill.name, skill.version, skill.digest]);
export const findingLimit = 30;

export function isTeamDiagnosis(run: DiagnosisRun) {
  return run.protocol?.binding.descriptor.ref.key === 'team-evidence' ||
    run.protocol?.stages.some(stage => stage.details?.executionScope === 'team') ||
    Array.isArray(run.protocol?.result?.report.payload?.teamSkills) ||
    !!readCaseDiagnosisContext(run)?.results.some(r => ['preset-team-valid-ids', 'preset-team-checks'].includes(r.evaluator));
}

export function teamPlanHref(sessionId: string, batch: readonly string[] = []) {
  const query = new URLSearchParams({ sessionId });
  if (batch.length > 1) batch.forEach(id => query.append('plan', id));
  return '/skill-workbench?' + query;
}

export function teamSkillRows(run: DiagnosisRun) {
  const observations = run.protocol?.result?.report.payload?.teamSkills;
  if (!Array.isArray(observations)) return [];
  return (observations as unknown as TeamSkillObservation[]).filter(row =>
    row && typeof row.name === 'string' && typeof row.agent === 'string' &&
    typeof row.spanId === 'string' && typeof row.traceId === 'string' && Array.isArray(row.checks));
}

export function groupTeamSkills(run: DiagnosisRun, skills: [string, DiagnosisSkillBaseline][]) {
  const eligible = new Set(run.state === 'completed' && run.capabilities?.skillOptimization.available
    ? run.capabilities.skillOptimization.eligibleFindings : []);
  const findings = (run.findings ?? []).map((f, index) => ({ ...f, index }));
  const observations = teamSkillRows(run);
  return skills.map(([id, skill]) => {
    const items = findings.filter(f => eligible.has(f.index) && f.evidence.length && f.skill?.digest && baselineKey(f.skill) === id);
    const sources = observations.filter(row => row.baseline && baselineKey(row.baseline) === id);
    return { id, skill, items, sources };
  });
}

export function matchesTeamVersion(skill: DiagnosisSkillBaseline, result: SkillVersionFiles) {
  return !!skill.digest && result.name === skill.name && result.version === skill.version &&
    result.skill?.digest === skill.digest && result.skill.revision === String(skill.version) &&
    typeof result.fileContents?.['SKILL.md'] === 'string' && !!result.fileContents['SKILL.md'].trim();
}

export type TeamDraft = { findings: number[]; constraints: string; checked: boolean };
type Group = ReturnType<typeof groupTeamSkills>[number];

export function teamPlanRow(group: Group, draft: TeamDraft | undefined, snapshot: SkillVersionFiles | string | undefined) {
  // Keep the run's original indexes even when several versions share a name.
  const items = group.items.filter(f => draft?.findings.includes(f.index));
  const indexes = items.map(f => f.index);
  const constraints = draft?.constraints.trim() ?? '';
  const verified = typeof snapshot === 'object' && matchesTeamVersion(group.skill, snapshot);
  const ready = verified && items.length > 0 && items.length <= findingLimit &&
    items.length === draft?.findings.length && constraints.length <= 8000;
  return { ...group, snapshot, verified, ready, checked: ready && !!draft?.checked,
    selected: items, selection: { findings: indexes, constraints: constraints || undefined },
    key: JSON.stringify([group.id, indexes, constraints]) };
}

export function updateTeamDraft(drafts: ReadonlyMap<string, TeamDraft>, ids: string[], patch: Partial<TeamDraft>) {
  const next = new Map(drafts);
  for (const id of ids) {
    const draft = { findings: [], constraints: '', checked: false, ...drafts.get(id), ...patch };
    if (!draft.findings.length) draft.checked = false;
    next.set(id, draft);
  }
  return next;
}
