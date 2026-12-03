import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createTranslator } from '../../../../../apps/web/src/i18n/messages';
import {
  composeSkillGeneratorMessage, skillFileReference, skillFileReferenceLines,
} from '../../../../../apps/web/src/lib/optimization/skill-file-references';

const path = '/workspace/demo/SKILL.md';

test('selects exact source lines with CRLF and excludes a trailing selected line break', () => {
  const source = 'Title\r\nAlpha é\r\nBeta 字\r\nEnd';
  const start = source.indexOf('Alpha');
  const end = source.indexOf('End');
  const reference = skillFileReference(path, source, start, end);
  assert.deepEqual(reference, { path, start: 2, end: 3, text: 'Alpha é\r\nBeta 字\r\n' });
  assert.equal(skillFileReference(path, source, start, start), undefined);
  assert.equal(skillFileReference(path, source, 5, 7), undefined);
  assert.equal(skillFileReferenceLines(reference!, createTranslator('zh')), '第 2–3 行');
});

test('packs selected source into the existing message while bounding the quoted excerpt', () => {
  const t = createTranslator('en');
  const message = 'Keep unchanged lines.';
  const source = Array.from({ length: 12 }, (_, i) => 'snippet-' + (i + 1)).join('\n');
  const reference = skillFileReference(path, source, 0, source.length)!;
  const composed = composeSkillGeneratorMessage(message, [reference], t);
  assert.equal(composeSkillGeneratorMessage(message, [], t), message);
  assert.ok(composed.startsWith(message + '\n\n---\nReferences'));
  assert.ok(composed.includes('[' + t('optimization.parity.referenceIndex', { index: 1 }) + ']'));
  assert.match(composed, /SKILL\.md.*Lines 1–12/);
  assert.ok(composed.includes('> snippet-10\n> ... (Truncated)'));
  assert.ok(!composed.includes('snippet-11'));
});
