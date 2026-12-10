import { createHash } from 'node:crypto';
import { ApplicationError } from '../../foundation/common/errors/runtime';
import type { SkillFiles } from '../interfaces/skill-optimization-service';

export function skillWorkspaceError(code: string, category: 'invalid-input' | 'not-found' | 'conflict' | 'unsupported-media' |
  'payload-too-large' | 'unsupported-operation', message: string) {
  return new ApplicationError({ code: 'OPTIMIZATION_' + code, category, safeMessage: message, retryable: false });
}

export function missing() {
  return skillWorkspaceError('RESOURCE_NOT_FOUND', 'not-found', 'The Skill workspace resource was not found.');
}

export function invalid(field: string) {
  return skillWorkspaceError('INVALID_REQUEST', 'invalid-input', 'Invalid Skill workspace field: ' + field);
}

export function skillName(value: unknown): string {
  if (typeof value !== 'string' || !/^[\p{L}\p{N}][\p{L}\p{N}_. -]{0,127}$/u.test(value.trim())) throw invalid('skillName');
  return value.trim();
}

export function filePath(value: unknown): string {
  if (typeof value !== 'string' || value.length > 512 || /[\\:\x00-\x1f\x7f]/.test(value) ||
      value.split('/').some(part => !part || part === '.' || part === '..' || part.startsWith('.'))) throw invalid('path');
  return value;
}

export function skillFiles(value: SkillFiles): SkillFiles {
  const entries = Object.entries(value);
  if (!Object.hasOwn(value, 'SKILL.md') || !value['SKILL.md'].trim() || !entries.length || entries.length > 128) throw invalid('files');
  for (const [file, content] of entries) {
    filePath(file);
    if (typeof content !== 'string' || Buffer.byteLength(content) > 256 * 1024 || content.includes('\0')) throw invalid('file content');
  }
  return Object.fromEntries(entries);
}

export function filesDigest(files: SkillFiles) {
  const entries = Object.entries(files).sort(([left], [right]) => left < right ? -1 : left === right ? 0 : 1);
  return 'sha256:' + createHash('sha256').update(JSON.stringify(entries)).digest('hex');
}

export function optimizationSessionKey(value: unknown): string {
  if (typeof value !== 'string' || !value.trim() || value.length > 256 || /[\x00-\x1f\x7f]/.test(value)) throw invalid('idempotencyKey');
  return value;
}
