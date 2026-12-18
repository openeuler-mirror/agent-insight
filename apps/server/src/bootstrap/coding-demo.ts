import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { archiveZip } from '../../../../packages/core/foundation/common/archives/zip';
import { codingDemoFiles } from '../../../../packages/core/foundation/device-protocol/coding-demo';

export function readCodingDemoAssets(root: string) {
  const read = (path: string) => readFileSync(join(root, path), 'utf8');
  const files = Object.fromEntries(codingDemoFiles.map(path => [path, read(path)]));
  const baselineSkill = read('skills/patchCodingAgent/v1/SKILL.md');
  const optimizedSkill = read('skills/patchCodingAgent/v2/SKILL.md');
  const fixed = { ...files, ...Object.fromEntries(['money', 'inventory', 'pagination', 'stats']
    .map(name => ['src/' + name + '.js', read('fixtures/reference/src/' + name + '.js')])) };
  const archive = (filename: string, content: Record<string, string>) => ({ filename: filename + '.zip', bytes: archiveZip(content) });
  const downloads = {
    example: archive('coding-demo', { 'README.md': read('README.md'), ...files }),
    'fixed-example': archive('coding-demo-fixed', fixed),
    skill: archive('patchCodingAgent-v1', { 'SKILL.md': baselineSkill }),
    'optimized-skill': archive('patchCodingAgent-v2', { 'SKILL.md': optimizedSkill }),
  };
  return { files, baselineSkill, optimizedSkill, downloads };
}
