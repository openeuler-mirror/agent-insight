import type { CaseDiagnosisSnapshot } from './case-diagnosis-service';
import type { DiagnosisContextSnapshot, DiagnosisRun } from './diagnosis-service';

export const caseDiagnosisContextSchema = { type: 'experiment-case', version: '1' } as const;

/** Only the source adapter builds this snapshot; consumers opt into its versioned contract. */
export function caseDiagnosisContext(snapshot: CaseDiagnosisSnapshot): DiagnosisContextSnapshot {
  return { schema: caseDiagnosisContextSchema, value: JSON.parse(JSON.stringify(snapshot)) };
}

export function readCaseDiagnosisContext(run: Pick<DiagnosisRun, 'contexts'>): CaseDiagnosisSnapshot | undefined {
  const context = run.contexts?.find(item => item.schema.type === caseDiagnosisContextSchema.type && item.schema.version === caseDiagnosisContextSchema.version);
  if (!context) return undefined;
  const value = context.value;
  const trigger = value.trigger;
  if (trigger !== undefined && (!trigger || typeof trigger !== 'object' || Array.isArray(trigger) ||
      typeof trigger.description !== 'string' || !trigger.description.trim())) return undefined;
  const skill = value.skill;
  if (skill !== undefined && (!skill || typeof skill !== 'object' || Array.isArray(skill) ||
      typeof skill.name !== 'string' || !skill.name.trim() || typeof skill.version !== 'number' ||
      !Number.isSafeInteger(skill.version) || skill.version <= 0 ||
      typeof skill.digest !== 'string' || !/^sha256:[0-9a-f]{64}$/.test(skill.digest))) return undefined;
  if (typeof value.experimentId !== 'string' || typeof value.caseId !== 'string' || typeof value.inputHash !== 'string' ||
      typeof value.input !== 'string' || typeof value.actualOutput !== 'string' ||
      !(value.referenceOutput === null || typeof value.referenceOutput === 'string') ||
      typeof value.interactionCount !== 'number' || !Array.isArray(value.results) ||
      value.results.some(result => !result || Array.isArray(result) || typeof result !== 'object' || typeof result.id !== 'string' || typeof result.evaluator !== 'string' || !(result.score === null || typeof result.score === 'number'))) return undefined;
  return value as unknown as CaseDiagnosisSnapshot;
}

export function isTeamDiagnosis(run: Pick<DiagnosisRun, 'protocol' | 'contexts'>) {
  return run.protocol?.binding.descriptor.ref.key === 'team-evidence' ||
    run.protocol?.stages.some(stage => stage.details?.executionScope === 'team') ||
    Array.isArray(run.protocol?.result?.report.payload?.teamSkills) ||
    !!readCaseDiagnosisContext(run)?.results.some(r => ['preset-team-valid-ids', 'preset-team-checks'].includes(r.evaluator));
}

/** Source links for team rows in the existing diagnosis report payload. */
export interface TeamSkillObservation {
  name: string;
  agent: string;
  executionSpanId?: string;
  subjectId?: string;
  leader: boolean;
  traceId: string;
  spanId: string;
  baseline?: import('./diagnosis-service').DiagnosisSkillBaseline;
  checks: { label: string; spanId: string; status: 'passed' | 'failed' | 'unknown'; detail: string; finding?: number }[];
}

export type ResolveTeamSkill = (context: import('../../foundation/common/context/call-context').WorkspaceContext,
  name: string, loadedAt: number, files: ReadonlyMap<string, string>) =>
  Promise<import('./diagnosis-service').DiagnosisSkillBaseline | undefined>;

/** Older reports can only use an unambiguous pinned load. Never infer ownership from a display name. */
export function teamFindingOwner(run: DiagnosisRun, index: number) {
  const skill = run.findings?.[index]?.skill;
  const rows = run.protocol?.result?.report.payload?.teamSkills;
  if (!skill?.digest || !Array.isArray(rows)) return;
  const candidates = (rows as unknown as TeamSkillObservation[]).filter(row =>
    row?.name === skill.name && row.baseline?.name === skill.name && row.baseline.version === skill.version &&
    row.baseline.digest === skill.digest && Array.isArray(row.checks));
  const linked = candidates.filter(row => row.checks.some(check => check?.finding === index && check.status === 'failed'));
  const matches = linked.length ? linked : candidates;
  if (matches.length !== 1) return;
  const { agent, leader, traceId, spanId, executionSpanId, subjectId } = matches[0];
  if (![agent, traceId, spanId].every(value => typeof value === 'string' && value.trim()) ||
      typeof leader !== 'boolean' || run.findings?.[index]?.code.startsWith('TEAM_RULE_') && !linked.length) return;
  return { member: leader ? 'leader' : agent, traceId, spanId, ...(executionSpanId && { executionSpanId }),
    ...(subjectId && { subjectId }) };
}
