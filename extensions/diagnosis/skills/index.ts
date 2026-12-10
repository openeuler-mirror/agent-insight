import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const defaultRegistry = resolve(dirname(fileURLToPath(import.meta.url)), 'registry.json');
/** Read the full Skill bundle; platform review instructions use the same registry. */
export function loadDiagnosisSkill(key: string, registryPath = defaultRegistry) {
  const registrations: unknown = JSON.parse(readFileSync(registryPath, 'utf8'));
  if (!registrations || typeof registrations !== 'object' || Array.isArray(registrations) ||
      Object.entries(registrations).some(([name, entry]) => !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(name) ||
        typeof entry !== 'string' || !/^(?:[A-Za-z0-9_-]+\/)*[A-Za-z0-9_-]+\.md$/.test(entry))) {
    throw new Error('Invalid diagnosis Skill registration.');
  }
  if (!Object.hasOwn(registrations, key)) throw new Error('The diagnosis Skill is not registered.');
  const directory = resolve(dirname(registryPath), key);
  const content = readFileSync(resolve(directory, 'SKILL.md'), 'utf8');
  if (!content.trim()) throw new Error('The diagnosis Skill is empty.');
  return { key, directory, content };
}
