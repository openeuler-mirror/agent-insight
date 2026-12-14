import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createSpecializedEvaluationMock } from '../../../../packages/core/evaluation/adapters/specialized-evaluation-mock';

test('Skill evaluation projects verified versions, pins trigger samples and scopes running results', async () => {
  let now = 1_000;
  const scope = { projectId: 'p', principalId: 'owner', requestId: 'req' };
  const skillName = 'sample-orders';
  const mock = createSpecializedEvaluationMock({
    now: () => now,
    async readSkill(_context, name, version) {
      assert.equal(name, skillName);
      assert.ok(version === 1 || version === undefined);
      return { content: 'name: sample-orders\ndescription: Manage status queries' };
    },
  });
  assert.equal((await mock.readStatic(scope, skillName, 1)).latest, null);
  const staticRun = await mock.runStatic(scope, skillName, 1, 'static-one');
  assert.deepEqual(await mock.runStatic(scope, skillName, 1, 'static-one'), staticRun);
  assert.equal((await mock.readStatic(scope, skillName, 1)).latest?.evaluationId, staticRun.evaluationId);

  const set = await mock.draftTriggerSet(scope, skillName, undefined, 'draft-one');
  assert.equal(set.status, 'drafting');
  const command = { triggerSetId: set.id, skillVersion: 1, runsPerQuery: 3, triggerThreshold: 0.5 };
  await assert.rejects(mock.startTrigger(scope, skillName, command, 'first-run'), { name: 'ApplicationError' });
  now += 500;
  assert.equal((await mock.readTriggerSets(scope, skillName)).set?.status, 'ready');
  const accepted = await mock.startTrigger(scope, skillName, command, 'first-run');
  assert.equal(accepted.status, 'running');
  assert.equal((await mock.listTriggerRuns({ ...scope, principalId: 'another' }, skillName)).length, 0);
  now += 1_000;
  const [done] = await mock.listTriggerRuns(scope, skillName);
  assert.equal(done.status, 'done');
  assert.equal(done.passRate, 1);
  assert.equal(done.results[0].runsTotal, 3);

  const uploaded = await mock.uploadTriggerSet(scope, skillName, [{ query: 'An unrelated prompt', shouldTrigger: true }], 'test', 'upload-one');
  assert.equal(uploaded.version, 2);
  await assert.rejects(mock.saveTriggerSet(scope, skillName, { versionId: set.id, items: [] }, 'old-set-key'), { name: 'ApplicationError' });
  const another = await mock.startTrigger(scope, skillName, { ...command, triggerSetId: uploaded.id }, 'another-run');
  assert.equal((await mock.cancelTrigger(scope, skillName, another.id)).status, 'cancelled');
  await mock.deleteTriggerSets(scope, skillName);
  assert.equal((await mock.readTriggerSets(scope, skillName)).set, null);
});
