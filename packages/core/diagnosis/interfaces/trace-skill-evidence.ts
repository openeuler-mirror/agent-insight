import { isFailedJiuwenSkillLoad, isJiuwenSkillLoader, matchesJiuwenSkillLoad, type ObservationSpan } from '../../observation/interfaces/trace-service';
import type { DiagnosisSkillBaseline } from './diagnosis-service';
export { jiuwenVersionLoads } from '../application/trace-diagnosis-source';

export interface RecordedDiagnosisSkill extends DiagnosisSkillBaseline {
  contentSha256?: string;
}

export function recordedSkill(span: ObservationSpan): RecordedDiagnosisSkill | undefined {
  const attrs = span.attributes;
  if (attrs['agent_insight.skill.binding_unverified'] === true || attrs['agent_insight.skill.owner_unresolved'] === true) return;
  const name = attrs['skill.name'] ?? attrs.skillName ?? attrs.skill;
  const rawVersion = attrs['skill.version'] ?? attrs.skillVersion;
  const version = typeof rawVersion === 'number' ? rawVersion : typeof rawVersion === 'string' && /^v?\d+$/.test(rawVersion)
    ? Number(rawVersion.replace(/^v/, '')) : 0;
  if (typeof name !== 'string' || !name.trim() || name.length > 200 || !Number.isSafeInteger(version) || version <= 0) return;
  const rawDigest = attrs['skill.digest'] ?? attrs['agent_insight.skill.digest'];
  const digest = typeof rawDigest === 'string' && /^sha256:[a-f0-9]{64}$/.test(rawDigest) ? rawDigest : undefined;
  const contentSha256 = attrs['agent_insight.skill.content_sha256'];
  return { name, version, digest, ...(contentSha256 !== undefined && { contentSha256: typeof contentSha256 === 'string' ? contentSha256 : '' }) };
}

export function collectDiagnosisSkills(spans: readonly ObservationSpan[]): RecordedDiagnosisSkill[] {
  const skills = new Map<string, RecordedDiagnosisSkill>();
  for (const span of spans) {
    const skill = recordedSkill(span);
    if (skill) skills.set(JSON.stringify(skill), skill);
  }
  return [...skills.values()];
}

export function identifySkill(spans: readonly ObservationSpan[]) {
  const skills = collectDiagnosisSkills(spans);
  const [first] = skills;
  if (!first || !skills.every(skill => skill.name === first.name && skill.version === first.version)) return;
  const digests = [...new Set(skills.flatMap(skill => skill.digest ? [skill.digest] : []))];
  const contentHashes = [...new Set(skills.flatMap(skill => skill.contentSha256 === undefined ? [] : [skill.contentSha256]))];
  if (contentHashes.length > 1 || (digests.length > 1 && (contentHashes.length || spans.some(isJiuwenSkillLoader)))) return;
  return { name: first.name, version: first.version, ...(digests.length === 1 && { digest: digests[0] }),
    ...(contentHashes.length === 1 && { contentSha256: contentHashes[0] }) };
}

export function executionSkillEvidence(root: ObservationSpan, owned: readonly ObservationSpan[]) {
  if (root.attributes['agent_insight.skill.binding_unverified'] === true) return;
  const loads = owned.filter(isJiuwenSkillLoader);
  const loaded = loads.filter(span => !isFailedJiuwenSkillLoad(span));
  if (loads.length && !loaded.length) return;
  const sources = [root, ...loaded];
  const skill = identifySkill(sources);
  if (!skill || !loaded.every(span => recordedSkill(span) && matchesJiuwenSkillLoad(span, skill))) return;
  // Verify the full body first. With only a version and a pinned retry, check the version against that pin.
  const lookup = sources.find(span => recordedSkill(span)?.contentSha256 !== undefined)
    ?? sources.find(span => {
      const record = recordedSkill(span);
      return record && !record.digest;
    }) ?? sources.find(span => recordedSkill(span));
  if (lookup) return { skill, lookup };
}
