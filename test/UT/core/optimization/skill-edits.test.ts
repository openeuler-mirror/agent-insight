import { strict as assert } from 'node:assert';
import test from 'node:test';
import { skillEdits } from '../../../../packages/core/optimization/application/skill-edits';
import { checkModelFinish } from '../../../../packages/core/foundation/model-config/model-configuration-input';
import type { SkillEditRequest } from '../../../../packages/core/optimization/interfaces/skill-edit-service';

const path = 'SKILL.md';
const source = '---\r\nname: disk\r\n---\r\n设备 DEV\r\n检查\r\n限制时间\r\n检查\r\n';
const files = Object.freeze({ [path]: source, 'references/a.md': 'Unchanged.' });
const targets = [{ id: 'variable', path, summary: 'Define DEV' }, { id: 'timeout', path, summary: 'Set timeout' }];
const first = { path, operation: 'replace', oldText: '设备 DEV', newText: '设备 FS_DEV 和 PHYSICAL_DEV', issueIds: ['F1'] };
const last = { path, operation: 'insert_after', oldText: '限制时间', newText: ' 30 秒', issueIds: ['F2'] };
const reply = (...edits: unknown[]) => JSON.stringify({ summary: '更新设备和时间限制', edits });
const propose = (complete: SkillEditRequest['complete']) => skillEdits.propose({ mode: 'repair', files, targets, complete });

test('incremental edits preserve unrelated Unicode, line endings and original offsets through a single split recovery', async () => {
  const calls: number[] = [];
  const draft = await propose(async (prompt, step) => {
    calls.push(step.attempt);
    assert.equal(JSON.parse(prompt.split('\n').at(-1)!).files[path], source);
    if (step.attempt === 1) checkModelFinish('length', 16384);
    assert.equal(step.recovery, 'length');
    assert.equal(step.batches, 2);
    return reply(step.batch === 1 ? first : { ...last, issueIds: ['F1'] });
  });
  assert.deepEqual(calls, [1, 2, 3]);
  assert.deepEqual(draft.files, { ...files, [path]: source.replace(first.oldText, first.newText).replace(last.oldText, last.oldText + last.newText) });
  assert.deepEqual(draft.appliedPlanItemIds, targets.map(item => item.id));
  assert.equal(files[path], source);
});

test('repair rejects ambiguous, overlapping, invalid and unauthorized edits atomically', async () => {
  for (const invalid of [
    { ...last, oldText: '检查' }, { ...last, oldText: 'missing' }, { ...last, oldText: 'DEV', operation: 'replace' },
    { ...last, path: 'references/a.md' }, { ...last, path: '../a' }, { ...last, issueIds: ['F3'] },
    { ...last, newText: '[REDACTED_CREDENTIAL]' }, { ...last, oldText: source, operation: 'replace' },
    { ...last, operation: 'create_file', path: 'new.md', oldText: '' },
  ]) {
    await assert.rejects(propose(async () => reply(first, invalid)), /safely/);
  }
  assert.equal(files[path], source);
});

test('retry budget is shared and cancellation prevents a second call', async () => {
  let attempts = 0;
  await assert.rejects(propose(async () => {
    attempts++;
    if (attempts === 1) return '{';
    checkModelFinish('length', 8192);
    return '';
  }), /stopped before/);
  assert.equal(attempts, 2);
  const controller = new AbortController();
  let calls = 0;
  await assert.rejects(skillEdits.propose({ mode: 'repair', files, targets, signal: controller.signal, async complete() {
    calls++;
    controller.abort();
    checkModelFinish('length', 8192);
    return '';
  } }), { name: 'AbortError' });
  assert.equal(calls, 1);
});

test('manual edits can insert, delete and add files but cannot overwrite paths via create_file', async () => {
  const feedback = '  按原要求添加说明\n';
  const addition = { operation: 'create_file', path: 'references/help.md', oldText: '', newText: '# Help' };
  const changes = [{ ...first, operation: 'insert_before', issueIds: [] }, { ...last, operation: 'delete', newText: '', issueIds: [] }];
  const manual = (newPath: string) => skillEdits.propose({ mode: 'optimization', files, feedback, targets: [], async complete(prompt) {
    assert.equal(JSON.parse(prompt.split('\n').at(-1)!).feedback, feedback);
    return reply(...changes, { ...addition, path: newPath });
  } });
  const result = await manual(addition.path);
  assert.equal(result.files[addition.path], addition.newText);
  assert.equal(result.files[path], source.replace(first.oldText, first.newText + first.oldText).replace(last.oldText, ''));
  await assert.rejects(manual('references/a.md'));
  await assert.rejects(manual('../test'));

  const reference = [{ id: 'reference', path: 'references/a.md', summary: 'Change reference' }];
  await assert.rejects(skillEdits.propose({ mode: 'optimization', files, targets: reference,
    async complete() { return reply(first); } }), /safely/);
  const correct = await skillEdits.propose({ mode: 'optimization', files, targets: reference,
    async complete() { return reply({ ...first, path: reference[0].path, oldText: 'Unchanged', newText: 'Changed' }); } });
  assert.deepEqual(correct.appliedPlanItemIds, ['reference']);
  const recover = (changed: boolean) => skillEdits.propose({ mode: 'optimization', files, targets: [],
    async complete(prompt, step) {
      if (step.attempt === 1) checkModelFinish('length', 4096);
      assert.equal(step.batches, 2);
      assert.match(prompt, /edits: \[\]/);
      return changed && step.batch === 1 ? reply({ ...first, issueIds: [] }) : JSON.stringify({ summary: 'No changes', edits: [] });
    } });
  const recovered = await recover(true);
  assert.deepEqual(recovered.files, { ...files, [path]: source.replace(first.oldText, first.newText) });
  assert.equal(recovered.summary, '更新设备和时间限制');
  await assert.rejects(recover(false), /safely/);
  await assert.rejects(skillEdits.propose({ mode: 'optimization', files, targets: [], async complete() { return reply(); } }), /safely/);
});

test('four-call budget covers all findings and never commits a partially recovered draft', async () => {
  const items = Array.from({ length: 6 }, (_, i) => ({ id: String(i), path, summary: 'slot' + i }));
  const original = items.map(target => target.summary).join('\n');
  const base = { [path]: original };
  let attempts = 0;
  const run = () => skillEdits.propose({
    mode: 'repair', files: base, targets: items, async complete(prompt, step) {
      attempts++;
      if (step.attempt === 1 || attempts === 8) checkModelFinish('length', 16384);
      const findings = JSON.parse(prompt.split('\n').at(-1)!).findings;
      return reply(...findings.map((item: { summary: string; id: string }) => ({
        ...first, oldText: item.summary, newText: item.summary.toUpperCase(), issueIds: [item.id],
      })));
    },
  });
  const draft = await run();
  assert.equal(attempts, 4);
  assert.equal(draft.files[path], original.toUpperCase());
  await assert.rejects(run(), /stopped before/);
  assert.equal(attempts, 8);
  assert.equal(base[path], original);
});
