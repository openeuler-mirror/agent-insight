import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createIndexedExecutionArchive } from '../../../../packages/core/observation/application/indexed-execution-archive';
import { createObservationRasMock } from '../../../../packages/core/observation/adapters/observation-ras-mock';

test('RAS deduplicates scoped deliveries, forbids conflicts atomically and computes lifecycle summaries', async () => {
  const context = { projectId: 'project', workspaceId: 'work', principalId: 'user', requestId: 'ingest' };
  const app = createObservationRasMock({ now: () => Date.parse('2026-11-28T08:00:00Z') });
  const first = { taskId: 'task-1', deliveryId: 'delivery-1', type: 'anomaly', anomalyKind: 'pipeline', severity: 'high' };
  const recorded = await app.recordEvents(context, [first]);
  const repeat = await app.recordEvents(context, [first]);
  assert.equal(recorded.written, 1);
  assert.equal(repeat.written, 0);
  assert.deepEqual(repeat.ids, recorded.ids);
  const action = { taskId: first.taskId, deliveryId: 'action', type: 'actions', actionTypes: 'retry' };
  await assert.rejects(app.recordEvents(context, [action, { ...first, severity: 'low' }]), error => {
    return error instanceof Error && 'definition' in error && (error.definition as { code: string }).code === 'OBSERVATION_RAS_DELIVERY_CONFLICT';
  });
  const list = await app.listEvents(context, { taskIds: [first.taskId], limit: 20 });
  assert.equal(list.events.length, 1);
  await app.recordEvents(context, [action, { ...action, deliveryId: 'result', type: 'action_result', payload: { ok: true } }]);
  const summary = (await app.summarizeTasks(context, [first.taskId]))[first.taskId];
  assert.equal(summary.count, 3);
  assert.equal(summary.recoveryOutcome, 'success');
  assert.equal(summary.maxSeverity, 'high');
  assert.equal((await app.listEvents({ ...context, principalId: 'other' }, { taskIds: [first.taskId], limit: 20 })).events.length, 0);
  assert.equal((await app.deleteTasks(context, [first.taskId])).deleted.ras, 3);
  assert.equal((await app.listEvents(context, { taskIds: [first.taskId], limit: 20 })).events.length, 0);
});

test('the execution readback keeps recorded anchors and links only results for the same anomaly window', async () => {
  const context = { projectId: 'project', workspaceId: 'project', principalId: 'owner', requestId: 'ras-test' };
  const traceId = 'ab'.repeat(16);
  const taskId = 'trace-test';
  const time = (seconds: number) => new Date(Date.UTC(2026, 11, 1, 10, 0, seconds)).toISOString();
  const traceAnchor = { call_id: 'read-1', channel: 'tool_call' };
  const app = createObservationRasMock();
  const archive = createIndexedExecutionArchive(
    { async getTraceDetail() { throw new Error('Reliability readback must not load Trace spans'); },
      async getTraceSpanPage() { throw new Error('Indexed reliability readback must not query detail pages'); } },
    { async listExecutions() {
      return { items: [{ id: traceId, executionId: traceId, taskId, timestamp: time(0),
        traceStatus: 'success', status: 'unscored', ownership: 'user', isSubagent: false, anomaly: 'abnormal' }] };
    } }, app);
  await app.recordEvents(context, [
    { taskId, deliveryId: 'terminating', type: 'action_result', ts: time(0), payload: { trace_anchor: traceAnchor, phase: 'terminating', action: 'abort_stream' } },
    { taskId, deliveryId: 'first', type: 'anomaly', ts: time(1), anomalyKind: 'repeat_tool_call', severity: 'high',
      payload: { trace_anchor: traceAnchor, actions: [{ type: 'abort_stream', message: 'Stop repeating.' }] } },
    { taskId, deliveryId: 'same-anchor', type: 'action_result', ts: time(2),
      payload: { trace_anchor: traceAnchor, action: 'abort_stream', ok: true, channel: 'session.abort', message: 'Recorded action result.', delivery_anchor: { message_id: 'notice-1' } } },
    { taskId, deliveryId: 'other-call', type: 'action_result', ts: time(3),
      payload: { trace_anchor: { call_id: 'read-2', channel: 'tool_call' }, action: 'abort_stream', ok: true } },
    { taskId, deliveryId: 'second', type: 'anomaly', ts: time(4), anomalyKind: 'repeat_tool_call', severity: 'medium',
      payload: { trace_anchor: traceAnchor } },
    { taskId, deliveryId: 'failed', type: 'action_result', ts: time(5),
      payload: { trace_anchor: traceAnchor, action: 'abort_stream', phase: 'failed', error: 'Local runtime closed' } },
    { taskId, deliveryId: 'execution-only', type: 'anomaly', ts: time(6), anomalyKind: 'system' },
  ]);
  const result = await archive.reliability(context, traceId);
  assert.equal(result.anomalyCount, 3);
  assert.equal(result.markers?.[0].results[1].deliveryMessageId, 'notice-1');
  assert.equal(result.markers?.[0].results[1].message, 'Recorded action result.');
  assert.deepEqual(result.markers?.map(marker => [
    marker.anchor?.callId, marker.actions, marker.results.map(item => [item.phase, item.ok, item.channel, item.error]),
  ]), [
    ['read-1', [{ type: 'abort_stream', message: 'Stop repeating.' }], [['terminating', false, undefined, undefined], [undefined, true, 'session.abort', undefined]]],
    ['read-1', [], [['failed', false, undefined, 'Local runtime closed']]],
    [undefined, [], []],
  ]);
});

import { executionReliabilityMarkers } from '../../../../packages/core/observation/application/execution-reliability-markers';

test('terminal actions correlate by anomaly even when delivery is inverted on a reused part', () => {
  const row = (id: string, type: string, ms: number, anomaly?: string) => ({
    row: { id, type, taskId: 's', ts: new Date(ms).toISOString() } as any,
    payload: { anomaly_id: anomaly, message: 'm', part: '0', channel: 'llm_output', level: 'L1',
      phase: type === 'anomaly' ? 'anomaly' : 'notified', action: id, ok: true },
  });
  const markers = executionReliabilityMarkers([row('a','anomaly',100,'x'), row('b','anomaly',200,'y'),
    row('late','action_result',300,'x'), row('early','action_result',10,'y')]);
  assert.deepEqual(markers.map(m => m.results.map(r => r.action)), [['late'], ['early']]);
  const [legacy] = executionReliabilityMarkers([row('a','anomaly',100), row('early','action_result',30)]);
  assert.equal(legacy.anchor?.partId, 'm:text:0');
  assert.equal(legacy.results.length, 1);
});

test('notification failures remain visible without deciding terminal recovery', async () => {
  const context = { projectId: 'project', workspaceId: 'project', principalId: 'owner', requestId: 'summary' };
  const app = createObservationRasMock();
  const record = (phase: string, action: string, ok: boolean) => app.recordEvents(context, [{
    taskId: 'terminal', deliveryId: phase, type: 'action_result', actionTypes: action, payload: { phase, action, ok },
  }]);
  const summary = async () => (await app.summarizeTasks(context, ['terminal'])).terminal;
  await record('notify_failed', 'notify_user', false);
  await record('interrupted', 'abort_stream', true);
  await record('recovery_sent', 'push_steering', true);
  assert.equal((await summary()).count, 3);
  assert.equal((await summary()).recoveryOutcome, 'unknown');
  await record('recovery_failed', 'push_steering', false);
  assert.equal((await summary()).recoveryOutcome, 'failed');
});
