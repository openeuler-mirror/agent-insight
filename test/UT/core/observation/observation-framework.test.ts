import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createObservationFrameworkMock } from '../../../../packages/core/observation/adapters/observation-framework-mock';
import { createObservationTelemetryMock } from '../../../../packages/core/observation/adapters/observation-telemetry-mock';
import { parseObservedLogs, parseObservedMetrics } from '../../../../packages/core/observation/observation-telemetry-input';
import { parseFrameworkUpload } from '../../../../packages/core/observation/observation-framework-input';
import { parseOtlp } from '../../../../packages/core/observation/application/trace-input';

const context = { projectId: 'project', workspaceId: 'workspace', principalId: 'person', requestId: 'test-request' };

test('framework interactions form a parented OTLP Trace with stable retries and an isolated completion', async () => {
  let clock = Date.parse('2026-11-28T05:00:00Z');
  const accepted = new Map<string, string>();
  const mock = createObservationFrameworkMock({ now: () => clock++, observation: { async acceptOtlp(_ctx, bytes, key) {
    assert.ok(key);
    const payload = new TextDecoder().decode(bytes);
    if (accepted.has(key)) assert.equal(accepted.get(key), payload);
    accepted.set(key, payload);
    return { receiptId: 'fixture', state: 'accepted', sha256: 'fixture' };
  } } });
  const input = parseFrameworkUpload({ task_id: 'opencode-run', framework: 'opencode', query: 'Review', interactions: [
    { role: 'assistant', content: 'Three findings.' }, { type: 'tool', data: { action: 'read' } },
  ] });
  const [left, right] = await Promise.all([mock.uploadInteractions(context, input), mock.uploadInteractions(context, input)]);
  assert.equal(left.upload_id, right.upload_id);
  assert.equal(left.in_progress, true);
  const [root, ...spans] = parseOtlp(JSON.parse([...accepted.values()][0]));
  assert.equal(root.traceId, left.upload_id);
  assert.equal(spans.length, 2);
  assert.ok(spans.every(span => span.parentSpanId === root.spanId));
  await assert.rejects(mock.completeOpenCodeSession({ ...context, principalId: 'other' }, input.taskId));
  assert.equal((await mock.completeOpenCodeSession(context, input.taskId)).success, true);
  assert.equal((await mock.uploadInteractions(context, input)).in_progress, false);
});

test('OTLP log summary deduplicates session names and counts supported metrics', async () => {
  const app = createObservationTelemetryMock();
  const attributes = [
    { key: 'service.name', value: { stringValue: 'collector' } }, { key: 'session.id', value: { stringValue: 'sample-session' } },
  ];
  const logs = parseObservedLogs({ resourceLogs: [{ resource: { attributes }, scopeLogs: [{ logRecords: [{ body: { stringValue: 'Event' } }, {}] }] }] });
  const logReceipt = await app.recordLogs(context, logs);
  assert.equal(logReceipt.received, 2);
  assert.deepEqual(logReceipt.frameworks.collector.sessions, ['sample-session']);
  const metrics = parseObservedMetrics({ resourceMetrics: [{ scopeMetrics: [{ metrics: [
    { name: 'vllm:running', gauge: { dataPoints: [{ asInt: '3' }] } },
    { name: 'vllm:tokens', sum: { dataPoints: [{ asInt: '7' }] } },
  ] }] }] });
  assert.deepEqual((await app.recordMetrics(context, metrics)).metrics, { gauges: 1, counters: 1, histograms: 0 });
  assert.throws(() => parseObservedMetrics({ resourceMetrics: [{ scopeMetrics: [{ metrics: [{}] }] }] }));
});
