import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createBuiltinEvaluatorRegistry } from '../../../../extensions/evaluation/evaluators';

test('task completion scores captured input and output without requiring a reference', async () => {
  const context = { projectId: 'project', workspaceId: 'project', principalId: 'member', requestId: 'request' };
  const ref = { key: 'preset-agent-task-completion', version: '1.0.0' };
  const registry = createBuiltinEvaluatorRegistry(async (scope, request) => {
    assert.deepEqual(scope, context);
    assert.deepEqual(request, { input: 'Check order A', output: 'Shipped', reference: undefined });
    return { score: 0, reason: 'Recorded result' };
  });
  const evaluator = registry.get(ref);
  assert.ok(evaluator);
  assert.deepEqual(evaluator.required, ['output']);
  const result = await evaluator.evaluate(context, { caseId: 'a', taskInput: 'Check order A', output: 'Shipped' },
    { async read() { throw new Error('No trajectory requested'); } });
  assert.deepEqual(result, { caseId: 'a', evaluator: ref, status: 'scored', score: 0, minimum: 0, maximum: 100,
    evidence: { reasonText: 'Recorded result' } });
});
