import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createBuiltinEvaluatorRegistry } from '../../../../extensions/evaluation/evaluators';

test('task completion grades frozen reference points and derives its total independently of the proposed model score', async () => {
  const context = { projectId: 'project', principalId: 'member', requestId: 'request' };
  const ref = { key: 'preset-agent-task-completion', version: '1.0.0' };
  const calls: string[] = [];
  const cache = new Map<string, readonly string[]>();
  const registry = createBuiltinEvaluatorRegistry({ async judge(scope, request) {
    assert.deepEqual(scope, context);
    calls.push(request.sessionTitle!);
    if (request.sessionTitle === 'task-completion-key-points') return '{"root_causes":[{"content":"Address"}]}';
    assert.match(request.user, /Address/);
    return JSON.stringify({ score: 1, reason: 'One partial', key_point_findings: [
      { content: 'Address', score: 0.5, coverage_status: 'partial', missing_reason: 'Missing city', is_skill_attributable: true },
    ] });
  }, referencePointCache: {
    async read(_ctx, dataset, id, answer) { return cache.get(JSON.stringify([dataset, id, answer])); },
    async record(_ctx, dataset, id, answer, points) { cache.set(JSON.stringify([dataset, id, answer]), points); return points; },
  } });
  const evaluator = registry.get(ref)!;
  const input = { caseId: 'a', taskInput: 'Get address', output: 'Street' };
  const reader = { async read(): Promise<never> { throw new Error('Unexpected trace read'); } };
  assert.deepEqual(evaluator.required, ['output', 'reference']);
  assert.equal((await evaluator.evaluate(context, input, reader)).status, 'unscored');
  assert.equal(calls.length, 0);
  const graded = await evaluator.evaluate(context, { ...input, reference: 'Address and city', referencePoints: ['Address'] }, reader);
  assert.equal(graded.score, 50);
  assert.equal(graded.evidence?.verdict, 'fail');
  assert.deepEqual(graded.evidence?.points, [{ label: 'Address', score: 50, status: 'partial', skillAttributable: false,
    evidence: { md: 'Missing city' } }]);
  const published = { ...input, reference: 'Address and city', referenceDatasetId: 'dataset' };
  await evaluator.evaluate(context, published, reader);
  await evaluator.evaluate(context, published, reader);
  assert.equal(cache.size, 1);
  assert.deepEqual(calls, ['exp-judge-preset-agent-task-completion', 'task-completion-key-points', 'exp-judge-preset-agent-task-completion', 'exp-judge-preset-agent-task-completion']);
});

test('task completion rejects stale cached points and distinguishes a verified empty cache', async () => {
  const { readExperimentCaseInputs } = await import('../../../../packages/core/evaluation/application/experiment-case-context');
  const { createHash } = await import('node:crypto');
  const hash = createHash('sha256').update('new answer').digest('hex').slice(0, 16);
  const read = (status: string, expectedOutputHash: string, roots: string[]) => readExperimentCaseInputs({
    id: 'row', input: 'question', tags: [], evaluationFocus: '', trajectory: '', expectedOutput: 'new answer',
    values: { rootCauses: roots, rootCauseMeta: { status, expectedOutputHash } },
  }).referencePoints;
  assert.equal(read('ready', 'old', ['old point']), undefined);
  assert.equal(read('failed', hash, ['partial extraction']), undefined);
  assert.deepEqual(read('ready', hash, ['current point']), ['current point']);
  assert.deepEqual(read('empty', hash, []), []);
});

test('task completion falls back on direct judge failure or invalid JSON, but never on cancellation or a managed retry', async () => {
  const ctx = { projectId: 'p', principalId: 'actor', requestId: 'unit' };
  const ref = { key: 'preset-agent-task-completion', version: '1.0.0' };
  const input = { caseId: 'case', taskInput: 'Q', reference: 'A', output: 'A', referencePoints: ['A'] };
  const reader = { async read() { return { items: [] }; } };
  for (const failure of ['transport', 'invalid', 'cancelled']) {
    const controller = new AbortController();
    let fallbackCalls = 0;
    const directTimeouts: (number | undefined)[] = [];
    const evaluator = createBuiltinEvaluatorRegistry({
      async judge(_scope, request) {
        assert.equal(request.directOnly, true);
        directTimeouts.push(request.timeoutMs);
        if (failure === 'cancelled') controller.abort();
        if (failure === 'invalid') return '{}';
        throw new Error('direct transport failed');
      },
      async taskCompletionFallback(_context, request) {
        fallbackCalls++;
        assert.match(request.user, /1\. A/);
        return JSON.stringify({ reason: 'Covered', key_point_findings: [{ content: 'A', score: 1 }],
          result_issues: [{ summary: 'Invented tracking ID', kind: 'extra_content', severity: 'high' }] });
      },
    }).get(ref)!;
    if (failure === 'cancelled') {
      await assert.rejects(evaluator.evaluate({ ...ctx, signal: controller.signal }, input, reader));
      assert.equal(fallbackCalls, 0);
    } else {
      const result = await evaluator.evaluate(ctx, input, reader);
      assert.equal(result.score, 100);
      assert.equal((result.rawAnalysis?.result_issues as { summary: string }[])[0].summary, 'Invented tracking ID');
      await assert.rejects(evaluator.evaluate(ctx, { ...input, retry: {} }, reader));
      assert.equal(fallbackCalls, 1);
      assert.deepEqual(directTimeouts, [180_000, undefined]);
    }
  }
});
