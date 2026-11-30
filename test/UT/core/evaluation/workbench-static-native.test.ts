import { strict as assert } from 'node:assert';
import test from 'node:test';
import { scanWorkbenchStatic } from '../../../../packages/core/evaluation/application/workbench-static-check';

test('native static checks derive scores from recorded Skill metadata and report precise locations', () => {
  const initial = scanWorkbenchStatic({ 'SKILL.md': '---\nname: order-helper\n---\n# Report order status\n' });
  assert.deepEqual(initial.scores, { structure: 75, security: 100 });
  assert.equal(initial.highIssueCount, 1);
  assert.equal(initial.issues[0].id, 'frontmatter-missing-description:SKILL.md:1');
  const repaired = scanWorkbenchStatic({ 'SKILL.md': '---\nname: order-helper\ndescription: >\n  Report actual status and\n  explain when the order is missing.\n---\n# Status\n' });
  assert.deepEqual(repaired.scores, { structure: 100, security: 100 });
  assert.equal(repaired.highIssueCount, 0);
  assert.equal(repaired.declaredName, 'order-helper');
});

test('native static checks mask every matching credential in model material and do not expose the value in findings', () => {
  const credentials = Array.from({ length: 25 }, (_, index) => 'fixture-secret-value-' + index.toString().padStart(2, '0'));
  const guide = credentials.map(value => 'password = "' + value + '"').join('\n');
  const scan = scanWorkbenchStatic({
    'SKILL.md': '---\nname: order-helper\ndescription: Report the order status.\n---\n',
    'references/example.txt': guide,
  });
  assert.equal(scan.highIssueCount, 20);
  assert.equal(scan.scores.security, 0);
  const modelText = scan.redacted.get('references/example.txt');
  assert.equal(modelText?.match(/\[REDACTED_CREDENTIAL\]/g)?.length, 25);
  for (const value of credentials) {
    assert.equal(modelText?.includes(value), false);
    assert.equal(JSON.stringify(scan.issues).includes(value), false);
  }
});

test('native static checks block duplicate or incorrectly typed metadata fields', () => {
  const duplicate = scanWorkbenchStatic({ 'SKILL.md': '---\nname: order\nname: another\ndescription: true\n---\n' });
  assert.deepEqual(duplicate.issues.map(issue => issue.id),
    ['frontmatter-invalid-name:SKILL.md:1', 'frontmatter-invalid-description:SKILL.md:1']);
});
