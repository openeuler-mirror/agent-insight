import assert from 'node:assert/strict';
import { test } from 'node:test';
import { qualityBucketRange, qualityTrendSegments } from '../../../../../apps/web/src/lib/modules/evaluation/quality-trend';

const start = '2026-12-01T00:00:00.000Z';
const bucket = (n_traces: number, composite: number, cost?: number) => ({
  bucket_ts: start, n_traces, composite, errorCount: 0, ...(cost !== undefined && { ratios: { cost } }),
});

test('trend gaps separate real zero scores from empty buckets and absent metrics', () => {
  const buckets = [bucket(1, 0, 0), bucket(0, 0, 0), bucket(1, 45), bucket(1, 50, 10)];
  assert.deepEqual(qualityTrendSegments(buckets, 'composite'), [[{ index: 0, score: 0 }], [
    { index: 2, score: 45 }, { index: 3, score: 50 },
  ]]);
  assert.deepEqual(qualityTrendSegments(buckets, 'cost'), [[{ index: 0, score: 0 }], [{ index: 3, score: 10 }]]);
});

test('drilldown clips the selected bucket to the actual report window', () => {
  const from = '2026-12-01T00:15:00.000Z';
  const to = '2026-12-01T00:45:00.000Z';
  assert.deepEqual(qualityBucketRange(start, 'hour', { from, to }), { from, to });
  assert.equal(qualityBucketRange('2026-12-01T01:00:00.000Z', 'hour', { from, to }), undefined);
  assert.equal(qualityBucketRange('not-a-timestamp', 'hour', { from, to }), undefined);
});

test('the process trend uses tool correctness even when completion differs', () => {
  assert.deepEqual(qualityTrendSegments([
    { ...bucket(2, 90), ratios: { completion: 100, toolCorrect: 50 } },
  ], 'process'), [[{ index: 0, score: 50 }]]);
});
