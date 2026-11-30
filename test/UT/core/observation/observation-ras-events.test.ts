import assert from 'node:assert/strict';
import { test } from 'node:test';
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
