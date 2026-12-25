import type { OptimizationSkill, SkillVersionSummary } from '@/lib/api/modules/optimization/optimization';

type VersionOption = { version: number; semanticVersion?: string | null };

export function skillCatalogVersionLabel(option: VersionOption) {
  return 'v' + (option.semanticVersion || option.version);
}

export function optimizationVerificationLabel(version?: SkillVersionSummary) {
  if (version?.optimizationVerification === 'platform') return 'optimization.experiments.platformVerified';
  if (version?.optimizationVerification === 'manual') return 'optimization.experiments.manualVerified';
}

export function formatSkillVersionDate(value: string | undefined, locale: string) {
  const date = value ? new Date(value) : undefined;
  return !date || Number.isNaN(date.getTime()) ? '—' : date.toLocaleDateString(locale, {
    year: 'numeric', month: '2-digit', day: '2-digit',
  });
}

export function adjacentSkillVersions(versions: readonly VersionOption[], selected: number) {
  const index = versions.findIndex(option => option.version === selected);
  return {
    older: index < 0 ? undefined : versions[index + 1]?.version,
    newer: index > 0 ? versions[index - 1].version : undefined,
  };
}

export function toggleSkillVersionSelection(selected: number[], version: number) {
  if (selected.includes(version)) return selected.filter(value => value !== version);
  return [...selected.slice(-1), version];
}

export function compareSkillVersions(selected: number[]): [number, number] | undefined {
  const [first, second] = selected;
  if (selected.length !== 2 || first === second) return;
  return first < second ? [first, second] : [second, first];
}

export function skillVersionFileChange(before: string | undefined, after: string | undefined) {
  if (before === after) return 'unchanged';
  if (before === undefined) return 'added';
  if (after === undefined) return 'deleted';
  return 'modified';
}

export function canActivateCatalogVersion(skill: OptimizationSkill, version: number) {
  if (!skill.canManage || version === skill.activeVersion) return false;
  const target = skill.versions.find(row => row.version === version);
  return !!target && (!target.externalVerification || target.externalVerification.status === 'passed');
}
