import type { SkillDraftVerification, SkillFiles } from '../interfaces/skill-optimization-service';
import { invalid, skillFiles } from '../validation/skill-workspace-input';

export function restoreDraftFiles(value: SkillFiles, base: SkillFiles) {
  if (!value || typeof value !== 'object' || Array.isArray(value) || !Object.keys(value).length) throw invalid('model draft files');
  const restoredPaths = Object.keys(base).filter(path => !Object.hasOwn(value, path)).sort();
  const files = skillFiles({ ...base, ...value });
  for (const path of Object.keys(files)) {
    const segments = path.split('/');
    for (let i = 1; i < segments.length; i++) {
      if (Object.hasOwn(files, segments.slice(0, i).join('/'))) throw invalid('model draft file paths');
    }
  }
  return { files, restoredPaths };
}

export function verifyDraftFiles(files: SkillFiles, blockingFindings: number, restoredPaths: string[] = []): SkillDraftVerification {
  const references = Array.from(files['SKILL.md'].matchAll(/(?:scripts|references|assets)\/[A-Za-z0-9_.\/-]+\.[A-Za-z0-9_]+/g), match => match[0]);
  const missingReferences = [...new Set(references)].filter(path => !Object.hasOwn(files, path)).sort();
  return { restoredPaths, missingReferences, blockingFindings };
}
