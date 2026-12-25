import assert from 'node:assert/strict';
import { test } from 'node:test';
import { diffSkillLines } from '../../../../../apps/web/src/lib/modules/optimization/skill-version-line-diff';

test('aligns unchanged Skill lines and counts replacements, insertions and removals', () => {
  const diff = diffSkillLines('title\nA\nold\nA\nend\n', 'title\nA\nnew\nA\nend\nlast\n');
  assert.deepEqual(diff, {
    added: 2,
    removed: 1,
    lines: [
      { kind: 'context', text: 'title' },
      { kind: 'context', text: 'A' },
      { kind: 'removed', text: 'old' },
      { kind: 'added', text: 'new' },
      { kind: 'context', text: 'A' },
      { kind: 'context', text: 'end' },
      { kind: 'added', text: 'last' },
    ],
  });
});

test('counts actual blank lines and preserves a final newline change', () => {
  assert.deepEqual(diffSkillLines('', '\nhello\n'), {
    added: 2,
    removed: 0,
    lines: [{ kind: 'added', text: '' }, { kind: 'added', text: 'hello' }],
  });
  const diff = diffSkillLines('line\r\nend\n', 'line\r\nend');
  assert.equal(diff?.added, 1);
  assert.equal(diff?.removed, 1);
  assert.deepEqual(diff?.lines.map(row => row.text), ['line', 'end', 'end']);
  assert.deepEqual(diffSkillLines('', ''), { lines: [], added: 0, removed: 0 });
});

test('finds the exact line totals when changes are far apart', () => {
  const original = Array.from({ length: 10_000 }, (_, index) => 'line-' + index);
  const updated = original.slice();
  updated[4] = 'first edit';
  updated[9_972] = 'second edit';
  const diff = diffSkillLines(original.join('\n'), updated.join('\n'));
  assert.equal(diff?.added, 2);
  assert.equal(diff?.removed, 2);
  assert.equal(diff?.lines.length, 10_002);
});

test('only suppresses line totals when an unusually large overlapping diff exceeds the work budget', () => {
  const original = Array.from({ length: 1500 }, (_, index) => 'old-' + index);
  const updated = Array.from({ length: 1500 }, (_, index) => 'new-' + index);
  const allNew = diffSkillLines(original.join('\n'), updated.join('\n'));
  assert.equal(allNew?.added, 1500);
  assert.equal(allNew?.removed, 1500);
  original[111] = updated[222];
  assert.equal(diffSkillLines(original.join('\n'), updated.join('\n')), undefined);
});
