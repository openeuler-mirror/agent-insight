import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createCustomEvaluatorMock } from '../../../../packages/core/evaluation/adapters/custom-evaluator-mock';
import { parseCustomEvaluator } from '../../../../packages/core/evaluation/validation/custom-evaluator-input';
import { ApplicationError } from '../../../../packages/core/foundation/common/errors/runtime';

const actor = { projectId: 'p', principalId: 'author', requestId: 'request' };
const code = (value: string) => (error: unknown) => error instanceof ApplicationError && error.definition.code === value;
const evaluator = parseCustomEvaluator({
  id: 'sample-id', name: 'sample_evaluator', description: '', category: 'traj', status: 'draft',
  evaluatorType: 'LLM', llmConfig: { systemPrompt: 'Check each step', skills: [{ kind: 'library', name: 'sample', version: 1 }] },
});

test('custom evaluators require the latest collection revision and preserve published history', async () => {
  const service = createCustomEvaluatorMock();
  const empty = await service.list(actor);
  assert.deepEqual(empty.evaluators, []);
  const written = await service.replace(actor, [evaluator], empty.revision);
  await assert.rejects(service.replace(actor, [], empty.revision), code('CUSTOM_EVALUATOR_REVISION_CONFLICT'));
  assert.equal((await service.list({ ...actor, principalId: 'someone-else' })).evaluators.length, 0);
  const draft = await service.versions(actor, evaluator.id);
  const published = await service.publish(actor, evaluator.id, {
    evaluator, baseVersion: draft.selected.version, note: 'first public revision',
  }, written.revision);
  assert.equal(published.publishedVersion, 2);
  assert.equal(published.selected.evaluator.status, 'ready');
  const previous = await service.versions(actor, evaluator.id, draft.selected.id);
  assert.equal(previous.readOnly, true);
  assert.equal(previous.selected.evaluator.status, 'draft');
  await assert.rejects(service.publish(actor, evaluator.id, {
    evaluator, baseVersion: draft.selected.version,
  }, published.revision), code('CUSTOM_EVALUATOR_REVISION_CONFLICT'));
  await service.replace(actor, [], published.revision);
  await assert.rejects(service.versions(actor, evaluator.id), code('CUSTOM_EVALUATOR_NOT_FOUND'));
});


test('local Skill attachments preserve versioned previews and reject invalid paths', async () => {
  const app = createCustomEvaluatorMock();
  const owner = { projectId: 'skill-upload', principalId: 'u1', requestId: 'r1' };
  const other = { ...owner, principalId: 'u2' };
  const bytes = new TextEncoder().encode('---\nname: order-agent\n---\n# Safe preview\n');
  await assert.rejects(app.stageSkill(owner, [{ path: 'safe/../SKILL.md', bytes }]), { name: 'ApplicationError' });
  const staged = await app.stageSkill(owner, [
    { path: 'safe/SKILL.md', bytes },
    { path: 'safe/asset.bin', bytes: new Uint8Array([0, 3, 0, 250]) },
  ]);
  assert.equal(staged.name, 'order-agent');
  assert.equal(staged.files[1].text, false);
  assert.equal((await app.readStagedSkill(owner, staged.importToken, 'SKILL.md')).file?.content, new TextDecoder().decode(bytes));
  await assert.rejects(app.readStagedSkill(other, staged.importToken), { name: 'ApplicationError' });
  await assert.rejects(app.readStagedSkill(owner, staged.importToken, '../SKILL.md'), { name: 'ApplicationError' });

  const evaluator = {
    id: 'fixture', name: 'ScoreOrders', description: '', category: 'res' as const, status: 'draft' as const,
    evaluatorType: 'LLM' as const, llmConfig: { systemPrompt: 'Grade answer', skills: [
      { kind: 'local' as const, name: staged.name, importToken: staged.importToken },
    ] },
  };
  await app.replace(owner, [evaluator], '0');
  const saved = await app.publish(owner, evaluator.id, { evaluator, baseVersion: 1 }, '1');
  assert.equal(saved.selected.evaluator.evaluatorType, 'LLM');
  if (saved.selected.evaluator.evaluatorType === 'LLM') {
    assert.equal(saved.selected.evaluator.llmConfig.skills?.[0].kind, 'snapshot');
  }
  assert.equal((await app.readSavedSkill(owner, evaluator.id, staged.name, 'v2', 'asset.bin')).file?.isText, false);
  await assert.rejects(app.readSavedSkill(other, evaluator.id, staged.name, 'v2'), { name: 'ApplicationError' });
});
