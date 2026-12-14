import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ObservationTraceDetail } from '../../../../packages/core/observation/interfaces/trace-service';
import { buildModelComparison } from '../../../../packages/core/evaluation/application/experiment-model-comparison';

function trace(index: number, model: string, input: string, attributes: Record<string, string> = {}) {
  const traceId = index.toString(16).padStart(32, '0');
  const spanId = index.toString(16).padStart(16, '0');
  const startedAt = new Date(Date.UTC(2026, 0, 1, 0, index)).toISOString();
  return { traceId, startedAt, revision: 'a'.repeat(64), rootSpanId: spanId, status: 'success',
    spans: [{ traceId, spanId, name: 'build', attributes: { input, output: 'Shipped',
      'agent.name': 'build', 'gen_ai.request.model': model, 'skill.name': 'orders', 'skill.version': '1', ...attributes } }],
  } as ObservationTraceDetail;
}

test('pairs the newest permitted traces for one agent and distinguishes unavailable and incomparable inputs', () => {
  const previous = trace(1, 'model-a', 'Order A');
  const recent = trace(4, 'model-a', 'Order A');
  const matching = trace(3, 'model-b', 'Order A');
  const paired = buildModelComparison({ agentName: 'build', modelA: 'model-a', modelB: 'model-b' }, [
    previous, matching, recent, trace(5, 'model-b', 'Order A', { 'agent.name': 'other' }),
    trace(6, 'model-a', 'Unpaired'),
    trace(7, 'model-a', 'Versioned'), trace(8, 'model-b', 'Versioned', { 'skill.version': '2' }),
  ]);
  assert.deepEqual(paired.pairs.map(pair => [pair.input, pair.status, pair.reason]), [
    ['Versioned', 'incomparable', 'skill_version'], ['Unpaired', 'unpaired', undefined], ['Order A', 'paired', undefined],
  ]);
  assert.deepEqual(paired.evidence.map(row => [row.traceId, row.comparisonSide]), [[recent.traceId, 'a'], [matching.traceId, 'b']]);
  assert.equal(paired.evidence[0].comparisonCaseId, paired.pairs[2].id);
  assert.equal(paired.evidence[0].caseId, paired.pairs[2].caseA);
});

test('pairs compatible xiaoO aliases and excludes the same names under another harness', () => {
  const a = trace(1, 'model-a', 'Test', { framework: 'xiaoo', 'agent.name': 'defaultagent' });
  const b = trace(2, 'model-b', 'Test', { framework: 'xiaoo', 'agent.name': 'xiaoo' });
  const unrelated = trace(3, 'model-b', 'Test', { framework: 'opencode', 'agent.name': 'xiaoo' });
  const paired = buildModelComparison({ agentName: 'xiaoo', agentHarness: 'xiaoo', modelA: 'model-a', modelB: 'model-b' },
    [a, b, unrelated]);
  assert.deepEqual(paired.evidence.map(item => item.traceId), [a.traceId, b.traceId]);
});
