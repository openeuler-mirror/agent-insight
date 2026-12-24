import assert from 'node:assert/strict';
import { test } from 'node:test';
import { skillVersionFileTree } from '../../../../../apps/web/src/lib/modules/optimization/skill-version-file-tree';

test('version files keep the real nested paths with folders ordered before files', () => {
  assert.deepEqual(skillVersionFileTree([
    'SKILL.md', 'references/nested/read me.txt', 'scripts/check.py', 'references/root.txt',
    'references/nested/read me.txt',
  ]), [
    { name: 'references', path: 'references', children: [
      { name: 'nested', path: 'references/nested', children: [
        { name: 'read me.txt', path: 'references/nested/read me.txt' },
      ] },
      { name: 'root.txt', path: 'references/root.txt' },
    ] },
    { name: 'scripts', path: 'scripts', children: [{ name: 'check.py', path: 'scripts/check.py' }] },
    { name: 'SKILL.md', path: 'SKILL.md' },
  ]);
});
