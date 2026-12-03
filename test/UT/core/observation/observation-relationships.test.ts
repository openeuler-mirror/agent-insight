import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createObservationRelationshipsMock } from '../../../../packages/core/observation/adapters/observation-relationships-mock';

test('collaboration graphs retain scope, pagination and relinking', async () => {
  const timestamp = '2026-11-26T03:20:00.000Z';
  let available = false;
  const traceId = '1b'.repeat(16);
  const trace = { traceId, id: traceId, revision: '1', timestamp, startedAt: timestamp, name: 'Reference trace', spanCount: 1, status: 'success' as const };
  const service = createObservationRelationshipsMock({ observation: { async listTraces() {
    return { items: available ? [trace] : [] };
  } }, now: () => Date.parse(timestamp) });
  const context = { principalId: 'tester', workspaceId: 'work', projectId: 'project', requestId: 'request' };
  const unrelated = { ...context, projectId: 'other' };
  const [entry] = (await service.listCollaborations(context, { limit: 50 })).items;
  const page = await service.getCollaboration(context, entry.collaborationId, { offset: 0, limit: 1 });
  assert.equal(page.events.length, 1);
  assert.ok(page.nextOffset);
  assert.equal(page.resolutionComplete, false);
  available = true;
  assert.equal((await service.relinkCollaboration(context, entry.collaborationId)).status, 'resolved');
  const linked = await service.getCollaboration(context, entry.collaborationId, { offset: 0, limit: 20 });
  assert.equal(linked.resolutionComplete, true);
  assert.equal(linked.nodes[0].traceId, traceId);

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

});
