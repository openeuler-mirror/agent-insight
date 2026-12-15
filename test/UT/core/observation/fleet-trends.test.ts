import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildTrends } from '../../../../packages/core/observation/application/observation-fleet';
import type { ObservedExecution } from '../../../../packages/core/observation/interfaces/observation-browser-service';

test('fleet buckets expose token composition, measured model/overhead time and overlapping root execution counts', () => {
  const boundary = Date.UTC(2026, 0, 1, 12);
  const rows: ObservedExecution[] = [
    { executionId: 'previous-hour', timestamp: new Date(boundary - 1000).toISOString(),
      traceStatus: 'success', status: 'passed', ownership: 'user', isSubagent: false, latencyMs: 3000 },
    { executionId: 'present-hour', timestamp: new Date(boundary + 1000).toISOString(),
      traceStatus: 'success', status: 'passed', ownership: 'user', isSubagent: false,
      latencyMs: 2000, modelTimeMs: 1000, toolTimeMs: 500, inputTokens: 11, outputTokens: 22, tokens: 33, cost: 0.001 },
    { executionId: 'child', timestamp: new Date(boundary + 1000).toISOString(),
      traceStatus: 'success', status: 'passed', ownership: 'user', isSubagent: true, latencyMs: 2000 },
  ];
  const { buckets } = buildTrends(rows, boundary + 4000, '1d');
  const current = buckets.at(-1)!;
  assert.equal(current.inputTokens, 11);
  assert.equal(current.outputTokens, 22);
  assert.equal(current.concurrencyPeak, 2);
  assert.equal(current.concurrencyAvg, 4000 / 3600000);
  assert.equal(current.modelTimeP95, 1);
  assert.equal(current.overheadP95, .5);
  assert.equal(buckets.at(-2)!.modelTimeP95, null);
});
