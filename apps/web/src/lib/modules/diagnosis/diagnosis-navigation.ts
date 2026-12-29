import { isTeamDiagnosis, teamFindingOwner } from './team-optimization';
import { getSafeLoginReturnTo } from '../../api/modules/project-auth/login';
import type { DiagnosisRun } from '../../api/modules/diagnosis/diagnosis';

type Search = Pick<URLSearchParams, 'get'> | Readonly<Record<string, string | string[] | undefined>>;

export function diagnosisSearchValue(query: Search, key: string): string | undefined {
  const value = 'get' in query && typeof query.get === 'function' ? query.get(key)
    : (query as Readonly<Record<string, string | string[] | undefined>>)[key];
  return typeof value === 'string' && value.trim() && value.length <= 2048 ? value : undefined;
}

export function safeDiagnosisReturnTo(value: string | undefined, fallback: string): string {
  const candidate = getSafeLoginReturnTo(value);
  if (candidate === '/trace' && value !== '/trace') return fallback;
  const target = new URL(candidate, 'https://agent-insight.invalid');
  if (target.pathname === '/diagnosis' && !target.searchParams.has('runId')) return candidate;
  return /^\/trace(?:\/[a-z0-9_.-]+)?$/i.test(target.pathname)
    || /^\/experiments\/[a-z0-9_-]+(?:\/cases\/[a-z0-9_.-]+)?$/i.test(target.pathname) ? candidate : fallback;
}

export function diagnosisWorkspaceHref(executionId?: string, returnTo?: string): string {
  const query = new URLSearchParams();
  if (executionId) query.set('executionId', executionId);
  if (returnTo) query.set('returnTo', returnTo);
  return query.size ? '/diagnosis?' + query : '/diagnosis';
}

export function diagnosisReportHref(runId: string, returnTo?: string): string {
  return '/diagnosis/runs/' + encodeURIComponent(runId) + (returnTo ? '?' + new URLSearchParams({ returnTo }) : '');
}

export interface DiagnosisSkillGroup {
  name: string;
  version: number;
  digest: string;
  href: string;
  member?: string;
  suggestions: { findingIndex: number; title: string; guidance?: string }[];
}

export function diagnosisSkillGroups(run: DiagnosisRun): DiagnosisSkillGroup[] {
  const capability = run.capabilities?.skillOptimization;
  if (run.state !== 'completed' || !capability?.available) return [];
  const groups = new Map<string, DiagnosisSkillGroup>();
  for (const index of capability.eligibleFindings) {
    const finding = run.findings?.[index];
    const skill = finding?.skill;
    if (!finding || !skill?.digest || !Number.isSafeInteger(skill.version) || skill.version < 1) continue;
    const title = finding.explanation.trim().split(/\r?\n/, 1)[0].trim();
    if (!title) continue;
    const guidance = finding.correctionGuidance?.trim();
    const { name, version, digest } = skill;
    const team = isTeamDiagnosis(run);
    const owner = team && teamFindingOwner(run, index);
    if (team && !owner) continue;
    const key = JSON.stringify([name, version, digest, ...(team ? [index] : [])]);
    const group: DiagnosisSkillGroup = groups.get(key) ?? {
      name, version, digest, suggestions: [],
      ...(owner && { member: owner.member }),
      href: '/skill-opt/' + encodeURIComponent(name) + '/' + version + '?' +
        new URLSearchParams({ diagnosis: run.id, ...(team && { finding: String(index) }) }),
    };
    group.suggestions.push({ findingIndex: index, title, ...(guidance && guidance !== title && { guidance }) });
    groups.set(key, group);
  }
  return [...groups.values()];
}
