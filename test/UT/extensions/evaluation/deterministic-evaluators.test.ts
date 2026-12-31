import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createBuiltinEvaluatorRegistry } from '../../../../extensions/evaluation/evaluators';
import type { EvaluationEvidenceReader, EvaluationValue } from '../../../../packages/core/evaluation/interfaces/evaluation-service';

const context = { projectId: 'test', principalId: 'test', requestId: 'metrics' };
const reader: EvaluationEvidenceReader = {
  async read() { throw new Error('Result-only presets must not read trace evidence'); },
};

function evaluate(key: string, output: EvaluationValue, reference?: EvaluationValue) {
  const evaluator = createBuiltinEvaluatorRegistry().get({ key, version: '1.0.0' });
  assert.ok(evaluator);
  return evaluator.evaluate(context, { caseId: 'case', output, reference }, reader);
}

test('builtin manifest registers the three legacy deterministic text preset IDs at a pinned version', () => {
  const registry = createBuiltinEvaluatorRegistry();
  assert.deepEqual(registry.list().filter(item => item.key.startsWith('preset-text-')).map(item => item.key), [
    'preset-text-rouge', 'preset-text-exact-match', 'preset-text-entity-f1',
  ]);
  assert.equal(registry.get({ key: 'preset-text-rouge', version: '999.0.0' }), undefined);
  assert.deepEqual(registry.get({ key: 'preset-text-rouge', version: '1.0.0' })?.required, ['output', 'reference']);
});

test('legacy ROUGE preserves 0–100 rounding and three overlap metrics', async () => {
  const result = await evaluate('preset-text-rouge', 'the cat on the mat', 'the cat sat on the mat');
  assert.equal(result.status, 'scored');
  assert.equal(result.score, 82.8);
  assert.equal(result.caseId, 'case');
  const evidence = result.evidence as { rouge2: { overlapCount: number } };
  assert.equal(evidence.rouge2.overlapCount, 3);
  const cjk = await evaluate('preset-text-rouge', '人工智能改变世界', '人工智能正在改变整个世界');
  assert.equal(cjk.score, 71.9);
  assert.equal(cjk.evidence?.tokenizer, 'unicode-char(cjk)');
  assert.equal(cjk.evidence?.truncated, undefined);
  const long = await evaluate('preset-text-rouge', '订单'.repeat(2200), '订单');
  assert.equal(long.evidence?.generatedTokenCount, 4000);
  assert.equal(long.evidence?.truncated, true);
  assert.match(String(long.evidence?.summary), /截断/);
  const single = await evaluate('preset-text-rouge', 'word', 'a'.repeat(12001));
  assert.equal(single.evidence?.truncated, true);
});

test('exact match is case-sensitive and supports legacy JSON candidate text', async () => {
  const result = await evaluate('preset-text-exact-match', 'yes', '["YES", "yes"]');
  assert.equal(result.score, 100);
  assert.deepEqual(result.evidence?.matchedCandidateIndices, [1]);
  assert.equal((await evaluate('preset-text-exact-match', 'yes', 'YES')).score, 0);
  assert.equal((await evaluate('preset-text-exact-match', 'yes')).status, 'unscored');
});

test('entity matching preserves one-to-one F1 and distinguishes bad output from bad reference', async () => {
  const result = await evaluate('preset-text-entity-f1', '["北京","北京","上海"]', '["北京","广州"]');
  assert.equal(result.score, 50);
  assert.deepEqual(result.evidence?.falsePositives, ['上海']);
  assert.equal((await evaluate('preset-text-entity-f1', 'not JSON', '["北京"]')).score, 0);
  assert.equal((await evaluate('preset-text-entity-f1', '["北京"]', 'not JSON')).status, 'unscored');
  assert.equal((await evaluate('preset-text-entity-f1', [], [])).score, 100);
});

test('team delivery F1 uses the leader output alone across six invoice cases', async () => {
  const ids = (n: number) => ({ validIds: Array.from({ length: n }, (_, i) => 'INV-' + (101 + i)) });
  for (const [actual, expected, score] of [
    [ids(4), ids(10), 57.1], [ids(5), ids(10), 66.7], [ids(6), ids(10), 75],
    [ids(0), ids(0), 100], [{ validIds: ['INV-101', 'INV-101'] }, ids(1), 0],
    [{ validIds: ['INV-999'] }, ids(1), 0],
  ] as const) {
    assert.equal((await evaluate('preset-team-valid-ids', JSON.stringify(actual), JSON.stringify(expected))).score, score);
  }
  assert.equal((await evaluate('preset-team-valid-ids', ids(1), 'invalid')).status, 'unscored');
});
