import assert from 'node:assert/strict';
import { test } from 'node:test';
import { alignCandidateDiff, candidateDiffFileStatus, changeStarts, compareSkillFiles, numberCandidateDiff } from '../../../../../apps/web/src/components/modules/optimization/candidate-line-diff';
import { diffSkillLines } from '../../../../../apps/web/src/lib/modules/optimization/skill-version-line-diff';

test('numbers each source independently and aligns replacements within their own hunk', () => {
  const diff = diffSkillLines('original\nremoved\ncommon\n', 'first\nsecond\ncommon\nadded\n');
  assert.ok(diff);
  const lines = numberCandidateDiff(diff.lines);
  assert.deepEqual(changeStarts(lines), [0, 5]);
  assert.deepEqual(changeStarts(diffSkillLines('one\ntwo', 'one\ntwo')!.lines), []);
  assert.deepEqual(lines.map(({ text, beforeNumber, afterNumber }) => [text, beforeNumber, afterNumber]), [
    ['original', 1, undefined],
    ['removed', 2, undefined],
    ['first', undefined, 1],
    ['second', undefined, 2],
    ['common', 3, 3],
    ['added', undefined, 4],
  ]);
  assert.deepEqual(alignCandidateDiff(lines).map(({ before, after }) => [before?.text, after?.text]), [
    ['original', 'first'],
    ['removed', 'second'],
    ['common', 'common'],
    [undefined, 'added'],
  ]);
});

test('keeps empty files distinct from absent versions', () => {
  assert.deepEqual(compareSkillFiles(
    { 'SKILL.md': 'old', 'references/a.md': 'same', deleted: '' },
    { 'SKILL.md': 'new', 'references/a.md': 'same', added: '', constructor: '' },
  ), { changed: ['SKILL.md', 'added', 'constructor', 'deleted'], unchanged: ['references/a.md'] });
  assert.equal(candidateDiffFileStatus(undefined, ''), 'added');
  assert.equal(candidateDiffFileStatus('', null), 'deleted');
  assert.equal(candidateDiffFileStatus('', 'changed'), 'modified');
  assert.equal(candidateDiffFileStatus(null, undefined), 'changed');
});
