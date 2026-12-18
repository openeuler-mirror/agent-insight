import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { loadPlatformSkills } from '../../../../../apps/server/src/bootstrap/builtin-skills';

test('loads all platform Skill instructions with their bundled resources', () => {
  const skills = loadPlatformSkills();
  assert.deepEqual(Object.keys(skills.diagnosis), ['diagnosis', 'artifact-diagnosis']);
  assert.deepEqual(Object.keys(skills.evaluation), [
    'skill-benchmark-generator', 'routing-benchmark-generator', 'outcome-benchmark-generator',
  ]);
  assert.deepEqual(Object.keys(skills.optimization), ['skill-generator', 'skill-optimizer']);
  assert.match(skills.diagnosis['diagnosis'].instructions, /原始证据/);
  assert.match(skills.evaluation['routing-benchmark-generator'].instructions, /语义上有区分度/);
  assert.match(skills.evaluation['outcome-benchmark-generator'].instructions, /标准答案/);
  assert.match(skills.optimization['skill-generator'].instructions, /YAML Frontmatter/);
  assert.match(skills.optimization['skill-optimizer'].instructions, /保留未被证据否定的/);
  assert.ok(readFileSync(new URL('scripts/validate_fault_modes.js', skills.diagnosis['diagnosis'].directory)).length);
  const generator = skills.optimization['skill-generator'].directory;
  const guide = readFileSync(new URL('references/scenarios/general.md', generator), 'utf8');
  for (const [path] of guide.matchAll(/references\/scenarios\/[\w-]+\.md/g)) {
    assert.ok(readFileSync(new URL(path, generator)).length, path);
  }
  assert.ok(readFileSync(new URL('scripts/parse_doc.py', skills.optimization['skill-generator'].directory)).length);
  assert.ok(readFileSync(new URL('scripts/opt.sh', skills.optimization['skill-optimizer'].directory)).length);
});
