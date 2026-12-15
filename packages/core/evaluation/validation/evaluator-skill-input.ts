import { extname } from 'node:path';
import type { EvaluatorSkillFile, EvaluatorSkillRun } from '../interfaces/evaluator-skill-runner';
import { trajectoryError } from './trajectory-evaluation-input';

export const skillInterpreters: Record<string, [image: string, command: string]> = {
  '.py': ['python:3.11-slim', 'python3'], '.sh': ['python:3.11-slim', '/bin/sh'],
  '.js': ['node:22-alpine', 'node'], '.mjs': ['node:22-alpine', 'node'], '.cjs': ['node:22-alpine', 'node'],
};

export const safeSkillPath = (path: string) => path.length <= 512 && !/[\\:\u0000-\u001f\u007f]/u.test(path) &&
  path.split('/').every(part => part && part !== '.' && part !== '..');

export const invalidSkillToolInput = () =>
  trajectoryError('TRAJECTORY_SKILL_TOOL_INPUT_INVALID', 'invalid-content', '评估器 Skill 文件或脚本无效。');

export function parseEvaluatorSkillFiles(value: unknown): EvaluatorSkillFile[] {
  if (!Array.isArray(value)) throw invalidSkillToolInput();
  const names = new Set<string>();
  let encodedBytes = 0;
  for (const file of value) {
    if (!file || typeof file.path !== 'string' || !safeSkillPath(file.path) ||
        typeof file.bytes !== 'string' || names.has(file.path)) throw invalidSkillToolInput();
    names.add(file.path);
    encodedBytes += file.bytes.length;
    if (encodedBytes > 90 * 1024 ** 2) throw invalidSkillToolInput();
  }
  return value;
}

export function evaluatorSkillRun(value: unknown): EvaluatorSkillRun {
  const { files, path, input } = (value ?? {}) as Partial<EvaluatorSkillRun>;
  const entries = parseEvaluatorSkillFiles(files);
  if (typeof path !== 'string' || !path.startsWith('scripts/') || !skillInterpreters[extname(path)] ||
      !entries.some(file => file.path === path) || typeof input !== 'string' || Buffer.byteLength(input) > 4 * 1024 ** 2) {
    throw invalidSkillToolInput();
  }
  return { files: entries, path, input };
}
