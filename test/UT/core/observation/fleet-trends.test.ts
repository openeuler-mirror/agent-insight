import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildBreakdowns, buildFleetAgent, buildReliability, buildTrends } from '../../../../packages/core/observation/application/observation-fleet';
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

test('fleet trends and drilldowns count both ends of the same rolling window as their totals', () => {
  const now = Date.UTC(2026, 0, 31, 12, 30);
  for (const [window, days] of [['1d', 1], ['1w', 7], ['1m', 30]] as const) {
    const from = now - days * 86_400_000;
    const rows: ObservedExecution[] = [from - 1, from, now, now + 1].map((time, index) => ({
      executionId: String(index), timestamp: new Date(time).toISOString(), agentName: 'build',
      traceStatus: 'failed', status: 'failed', ownership: 'user', isSubagent: false, anomaly: 'abnormal',
      tokens: 2 ** index, toolCallCount: 1,
    }));
    const { buckets, kpi } = buildTrends(rows, now, window);
    assert.equal(kpi.previous.traces, 1);
    assert.equal(kpi.current.totalTokens, 6);
    assert.deepEqual(buckets.filter(bucket => bucket.traces).map(bucket => bucket.totalTokens), [2, 4], window);

    const { tool } = buildBreakdowns(rows, now, window);
    assert.equal(tool.trend.reduce((total, item) => total + item.calls, 0), kpi.current.toolCalls);
    const faults = buildReliability(rows, now, window, {});
    assert.equal(faults.trend.reduce((total, item) => total + item.faults, 0), faults.kpi.faultTraces);
    const agent = buildFleetAgent(rows, now, window, 'build');
    assert.equal(agent.trend.reduce((total, item) => total + item.calls, 0), agent.stats.traces);
  }
});

test('fleet concurrency includes only the part of an execution overlapping the rolling window', () => {
  const now = Date.UTC(2026, 0, 2, 12, 30);
  const from = now - 86_400_000;
  const rows: ObservedExecution[] = [from - 3000, from - 1000, now - 999, now + 1000].map(time => ({
    executionId: String(time), timestamp: new Date(time).toISOString(), latencyMs: 2000,
    traceStatus: 'success', status: 'passed', ownership: 'user', isSubagent: false, anomaly: 'normal',
  }));
  const { buckets } = buildTrends(rows, now, '1d');
  assert.equal(buckets[0].traces, 0);
  assert.equal(buckets[0].concurrencyPeak, 1);
  assert.equal(buckets[0].concurrencyAvg, 1000 / 3600000);
  assert.equal(buckets.at(-1)!.concurrencyPeak, 1);
  assert.equal(buckets.at(-1)!.concurrencyAvg, 1000 / 3600000);
});
