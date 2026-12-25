import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createSpecializedEvaluationApi } from '../../../../../apps/web/src/lib/api/modules/evaluation/specialized-evaluation';

test('starts trigger evaluation for the selected skill and data set using an idempotency key', async () => {
  const api = createSpecializedEvaluationApi(async (input, init) => {
    assert.equal(String(input), '/v1/projects/test/evaluation/skill-eval/trigger/skill%2Fa/run');
    assert.equal(init?.method, 'POST');
    assert.equal(init?.credentials, 'same-origin');
    assert.equal(new Headers(init?.headers).get('Idempotency-Key'), 'run-one');
    assert.deepEqual(JSON.parse(String(init?.body)), { skillVersion: 4, triggerSetId: 'set-2', runsPerQuery: 1, triggerThreshold: 0.5 });
    return Response.json({ run: { id: 'run' } });
  });
  assert.equal((await api.startTrigger('test', 'skill/a', {
    skillVersion: 4, triggerSetId: 'set-2', runsPerQuery: 1, triggerThreshold: 0.5,
  }, 'run-one')).run.id, 'run');
});

test('lists grayscale tasks using the consolidated diagnosis endpoint', async () => {
  const api = createSpecializedEvaluationApi(async input => {
    assert.equal(String(input), '/v1/projects/test/diagnosis/debug-tasks?kind=grayscale');
    return Response.json({ items: [] });
  });
  assert.deepEqual((await api.grayscaleTasks('test')).items, []);
});
