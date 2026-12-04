import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DEFAULT_POLICY } from '../../../../packages/core/evaluation/application/quality-insights/config';
import { bucketTrends } from '../../../../packages/core/evaluation/application/quality-insights/trend-bucketer';

test('covers both partial buckets in a rolling window and preserves missing metrics', () => {
  const from = new Date('2026-12-03T12:15:00.000Z');
  const to = new Date('2026-12-04T12:15:00.000Z');
  const { granularity, buckets } = bucketTrends({
    from, to, window: '1d', policy: DEFAULT_POLICY,
    traces: [
      { executionId: 'before-range', ts: new Date(from.getTime() - 1) },
      { executionId: 'earliest', ts: from },
      { executionId: 'measured-zero', ts: new Date(to.getTime() - 10), latency: 0, toolCallCount: 1, toolCallErrorCount: 1 },
      { executionId: 'exclusive-end', ts: to },
    ],
  });
  assert.equal(granularity, 'hour');
  const populated = buckets.filter(bucket => bucket.n_traces > 0);
  assert.equal(populated.length, 2);
  assert.equal(populated[0].n_traces, 1);
  assert.equal(populated[0].ratios.cost, null);
  assert.equal(populated[0].ratios.toolCorrect, null);
  assert.equal(populated[0].percentiles.latency, undefined);
  assert.equal(populated[1].n_traces, 1);
  assert.equal(populated[1].ratios.toolCorrect, 0);
  assert.equal(populated[1].ratios.cost, 100);
  assert.deepEqual(populated[1].percentiles.latency, { p50: 0, p90: 0, p95: 0 });
});
