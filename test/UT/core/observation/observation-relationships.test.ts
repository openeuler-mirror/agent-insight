import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { migrateSqlite } from '../../../../packages/core/foundation/storage/adapters/transactional/sqlite/maintenance';
import { createSqliteRunner } from '../../../../packages/core/foundation/storage/adapters/transactional/sqlite/session';
import { createObservationRelationshipsMock } from '../../../../packages/core/observation/adapters/observation-relationships-mock';
import { createReportedCollaborationRecords } from '../../../../packages/core/observation/adapters/reported-collaboration-records';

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

test('persisted collaboration timestamps support replay and detail reads on SQLite', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'collaboration-sqlite-'));
  const database = join(directory, 'platform.sqlite3');
  const schema = await readFile(new URL('../../../../packages/core/foundation/storage/schema/transactional/sqlite/upgrades/001-platform.sql',
    import.meta.url), 'utf8');
  const plan = [{ version: '001-platform.sql', checksum: 'collaboration-sqlite', sql: schema }];
  await migrateSqlite(database, plan);
  const first = createSqliteRunner(database, plan);
  const second = createSqliteRunner(database, plan);
  t.after(async () => {
    await Promise.all([first.close(), second.close()]);
    await rm(directory, { recursive: true, force: true });
  });
  const timestamp = '2026-12-06T08:00:00.000Z';
  const reader = { async getTraceDetail() { throw new Error('No Trace IDs were bound'); } };
  const [writer, replica] = [first, second].map(runner =>
    createReportedCollaborationRecords(runner, reader, async () => new Map(), () => Date.parse(timestamp)));
  const identity = { projectId: 'default', workspaceId: 'default', principalId: 'collector', requestId: 'request' };
  const event = { collaborationId: 'collaboration', eventId: 'event', fromSessionId: 'worker', toSessionId: 'reviewer', description: 'Review' };
  await writer.recordCollaboration(identity, event);
  const replay = await replica.recordCollaboration(identity, event);
  assert.deepEqual([replay.result, replay.receivedAt], ['duplicate', timestamp]);
  const binding = { collaborationId: event.collaborationId, sessionId: 'worker', traceSessionId: 'task-one' };
  await writer.bindCollaboration(identity, binding);
  const duplicate = await replica.bindCollaboration(identity, binding);
  assert.deepEqual([duplicate.result, duplicate.createdAt], ['duplicate', timestamp]);
  const list = await replica.listCollaborations(identity, { limit: 1 });
  assert.equal(list.items[0].updatedAt, timestamp);
  const detail = await replica.getCollaboration(identity, event.collaborationId, { offset: 0, limit: 1 });
  assert.equal(detail.events[0].receivedAt, timestamp);
});
