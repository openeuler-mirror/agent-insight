import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createObservationRelationshipsMock } from '../../../../packages/core/observation/adapters/observation-relationships-mock';

test('goal and collaboration relationships use a shared scoped projection, with pagination and relinking', async () => {
  const timestamp = '2026-11-26T03:20:00.000Z';
  let available = false;
  const traceId = '1b'.repeat(16);
  const trace = { traceId, id: traceId, revision: '1', timestamp, startedAt: timestamp, name: 'Reference trace', spanCount: 1, status: 'success' as const };
  const service = createObservationRelationshipsMock({ observation: { async listTraces() {
    return { items: available ? [trace] : [] };
  } }, now: () => Date.parse(timestamp) });
  const context = { principalId: 'tester', workspaceId: 'work', projectId: 'project', requestId: 'request' };
  const unrelated = { ...context, projectId: 'other' };
  const [source] = await service.listSources(context);
  const [summary] = await service.listGoals(context, source.sourceId);
  assert.equal(summary.completeness.status, 'partial');
  const runId = summary.runs[0].runId;
  assert.equal((await service.getRunTrace(context, source.sourceId, runId)).executions.length, 0);
  const [entry] = (await service.listCollaborations(context, { limit: 50 })).items;
  const page = await service.getCollaboration(context, entry.collaborationId, { offset: 0, limit: 1 });
  assert.equal(page.events.length, 1);
  assert.ok(page.nextOffset);
  assert.equal(page.resolutionComplete, false);
  available = true;
  assert.equal((await service.relinkGoalSource(context, source.sourceId)).correlation.linked, 1);
  assert.equal((await service.getGoal(context, source.sourceId, summary.goalPlusId)).completeness.status, 'complete');
  assert.equal((await service.getRunTrace(context, source.sourceId, runId)).executions[0].execution.traceId, traceId);
  assert.equal((await service.relinkCollaboration(context, entry.collaborationId)).status, 'resolved');
  const linked = await service.getCollaboration(context, entry.collaborationId, { offset: 0, limit: 20 });
  assert.equal(linked.resolutionComplete, true);
  assert.equal(linked.nodes[0].traceId, traceId);
  assert.equal((await service.getGoal(unrelated, source.sourceId, summary.goalPlusId)).completeness.status, 'partial');
  await assert.rejects(service.getGoal(context, 'unknown-source', summary.goalPlusId));

  const event = { collaborationId: 'reported-collab', eventId: 'reported-event',
    fromSessionId: 'reported-parent', toSessionId: 'reported-worker', description: 'Compare fixture release logs' };
  assert.equal((await service.recordCollaboration(context, event)).result, 'created');
  assert.equal((await service.recordCollaboration(context, event)).result, 'duplicate');
  await assert.rejects(service.recordCollaboration(context, { ...event, description: 'Different message' }));
  await service.bindCollaboration(context, { collaborationId: event.collaborationId, sessionId: event.fromSessionId, traceSessionId: traceId });
  const reported = await service.getCollaboration(context, event.collaborationId, { offset: 0, limit: 20 });
  assert.equal(reported.events[0].description, event.description);
  assert.equal(reported.nodes.find(node => node.sessionId === event.fromSessionId)?.traceId, traceId);
  await assert.rejects(service.getCollaboration(unrelated, event.collaborationId, { offset: 0, limit: 20 }));

  const base = { sourceId: 'reported-goal-source', observedAt: timestamp, contentHash: 'sha256:' + '1'.repeat(64) };
  const batch = {
    source: { sourceId: base.sourceId, lastSeenAt: timestamp },
    snapshots: [
      { ...base, snapshotId: 'gpsnap_' + '1'.repeat(64), kind: 'goal' as const, objectKey: 'reported-goal',
        parentKeys: {}, payload: { boundedGoal: 'Report projection evidence' } },
      { ...base, snapshotId: 'gpsnap_' + '2'.repeat(64), kind: 'run' as const, objectKey: 'reported-run',
        parentKeys: { goalId: 'reported-goal' }, payload: { state: 'running' } },
    ],
  };
  assert.equal((await service.recordSnapshots(context, batch)).accepted, 2);
  assert.equal((await service.recordSnapshots(context, batch)).duplicate, 2);
  assert.equal((await service.getGoal(context, base.sourceId, 'reported-goal')).boundedGoal, 'Report projection evidence');
  assert.equal((await service.getRunTrace(context, base.sourceId, 'reported-run')).state, 'running');
  assert.equal((await service.listGoals(unrelated, base.sourceId)).length, 0);
});
