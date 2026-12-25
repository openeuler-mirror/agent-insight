import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createTranslator } from '../../../../../apps/web/src/i18n/messages';
import {
  composeSkillGeneratorMessage, skillFileReference, skillFileReferenceLines, skillGeneratorMessageParts, skillGeneratorReferenceMarker,
} from '../../../../../apps/web/src/lib/modules/optimization/skill-file-references';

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

test('reconstructs inline file references in stored Chinese and English messages', () => {
  const a = { path, start: 7, end: 7, text: 'First source' };
  const b = { path: '/workspace/demo/references/`notes`.md', start: 2, end: 4, text: 'Second\nsource' };
  for (const lang of ['zh', 'en'] as const) {
    const t = createTranslator(lang);
    const message = 'Before ' + skillGeneratorReferenceMarker(1, t) + '\nthen ' + skillGeneratorReferenceMarker(2, t) + ' after';
    assert.deepEqual(skillGeneratorMessageParts(composeSkillGeneratorMessage(message, [a, b], t)), [
      'Before ', { path, lines: '7', text: 'First source' },
      '\nthen ', { path: b.path, lines: '2–4', text: 'Second\nsource' }, ' after',
    ]);
  }
});

test('renders refs-only history and preserves ordinary text if the footer is invalid', () => {
  const t = createTranslator('zh');
  const ref = { path, start: 2, end: 2, text: 'quoted source' };
  const previous = composeSkillGeneratorMessage('', [ref], t).trim();
  assert.deepEqual(skillGeneratorMessageParts(previous), [{ path, lines: '2', text: 'quoted source' }]);
  const legacy = 'Compare [引用1] now.\n\n---\nReferences (line numbers are hints):\n\n[Ref 1] `SKILL.md` line 2\n> quoted source';
  assert.deepEqual(skillGeneratorMessageParts(legacy), [
    'Compare ', { path: 'SKILL.md', lines: '2', text: 'quoted source' }, ' now.',
  ]);
  const malformed = legacy + '\nAn unquoted line that needs to remain visible';
  assert.deepEqual(skillGeneratorMessageParts(malformed), [malformed]);
});
