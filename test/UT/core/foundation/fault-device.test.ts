import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { parseFaultDeviceResult } from '../../../../apps/server/src/controllers/foundation/fault-injection/fault-injection';
import { createFaultLifecycleRecords } from '../../../../packages/core/foundation/fault-injection/adapters/lifecycle-postgresql';
import { createFaultLifecycle } from '../../../../packages/core/foundation/fault-injection/application/fault-lifecycle';
import { createFilesystemArtifactStore } from '../../../../packages/core/foundation/storage/adapters/artifacts/filesystem';
import { migrateSqlite } from '../../../../packages/core/foundation/storage/adapters/transactional/sqlite/maintenance';
import { createSqliteRunner } from '../../../../packages/core/foundation/storage/adapters/transactional/sqlite/session';

test('registered fault delivery fences owner, device and attempt, and never replays acknowledged execution', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'fault-device-'));
  const filename = join(dir, 'isolated.sqlite3');
  const schema = await readFile(new URL('../../../../packages/core/foundation/storage/schema/transactional/sqlite/upgrades/001-platform.sql',
    import.meta.url), 'utf8');
  const plan = [{ version: '001-platform.sql', checksum: 'fault-device', sql: schema }];
  await migrateSqlite(filename, plan);
  const notified: string[] = [];
  const receipts: unknown[] = [];
  const first = createSqliteRunner(filename, plan, queue => notified.push(queue));
  const second = createSqliteRunner(filename, plan);
  t.after(async () => {
    await Promise.all([first.close(), second.close()]);
    await rm(dir, { recursive: true, force: true });
  });
  const owner = { projectId: 'default', workspaceId: 'default', principalId: 'first', requestId: 'test' };
  const foreign = { ...owner, principalId: 'second' };
  let now = Date.now();
  const fault = 'thinking-dead-loop';
  const platform = 'opencode';
  const artifacts = createFilesystemArtifactStore(join(dir, 'artifacts'));
  const options = {
    now: () => now, leaseMs: 1500,
    artifacts,
    catalog: async () => [{ id: fault, skillName: fault, name: fault, labelZh: fault, labelEn: fault,
      description: '', platforms: [platform], submodes: ['1', '2'] }],
    readSkill: async () => '', setup: async () => '',
  };
  const lifecycle = createFaultLifecycle({ ...options, records: createFaultLifecycleRecords(first,
    async (_db, actor, framework, sessionId, events) => { receipts.push({ owner: actor.principalId, framework, sessionId, events }); }) });
  const replica = createFaultLifecycle({ ...options, records: createFaultLifecycleRecords(second) });
  assert(lifecycle.device && replica.device);
  const device = lifecycle.device;
  const peer = replica.device;
  const inventory = { inventory: { opencode: { ready: true, agents: [{ id: 'opencode', label: 'OpenCode' }],
    models: [{ id: 'fixture/model', label: 'Model' }] }, invalid: { ready: true, agents: [], models: [] } } };
  await device.register(owner, 'one', inventory);
  await peer.register(owner, 'two', inventory);
  await peer.register(foreign, 'foreign-admin-device', inventory);
  assert.equal((await lifecycle.health(owner)).workers.length, 2);
  assert.equal((await lifecycle.health(foreign)).workers.length, 1);
  const draft = { platform, agent: 'opencode', model: 'fixture/model', prompt: 'Local approved trial', timeoutSeconds: 1,
    items: [{ fault, submode: '2' }] };
  const { task } = await lifecycle.createTask(owner, draft);
  await lifecycle.createTask(owner, { ...draft, items: [{ fault, submode: '1' }] });
  assert.deepEqual(notified.slice(-2), ['device-execution', 'device-execution']);
  assert.deepEqual(await peer.readyClients(owner, [
    { ownerId: foreign.principalId, clientId: 'foreign-admin-device' }, { ownerId: owner.principalId, clientId: 'one' },
  ]), ['one']);
  assert.equal(await peer.claim(foreign, 'foreign-admin-device'), null);
  const [one, two] = await Promise.all([device.claim(owner, 'one'), peer.claim(owner, 'two')]);
  const sent = one ?? two;
  assert(sent && Boolean(one) !== Boolean(two));
  const sender = one ? 'one' : 'two';
  const replacement = one ? 'two' : 'one';
  assert.equal(sent.type, 'fault.execute');
  assert.equal(sent.version, '1');
  assert.deepEqual(sent.input, { runId: sent.messageId, taskKey: task.id, platform, agent: draft.agent, fault, submode: '2',
    model: draft.model, prompt: draft.prompt, workspaceLogical: 'default', timeoutSeconds: 1 });
  assert.equal(sent.payload.digest, 'sha256:' + createHash('sha256').update(JSON.stringify(sent.input)).digest('hex'));
  const storedInput: Uint8Array[] = [];
  for await (const bytes of await artifacts.read(owner, sent.payload)) storedInput.push(bytes);
  assert.deepEqual(JSON.parse(Buffer.concat(storedInput).toString('utf8')), sent.input);
  const ack = { attempt: sent.attempt, receivedDigest: sent.payload.digest };
  const outcome = parseFaultDeviceResult({ sessionTaskId: 'fixture-session', sessionAligned: true, faultActivated: true,
    rasEvents: [{ deliveryId: 'notice', type: 'anomaly', ts: 123, anomalyKind: 'fixture' }] });
  await assert.rejects(device.complete(owner, sender, sent.messageId, { attempt: sent.attempt, result: outcome }), /attempt|acknowledg/i);
  await assert.rejects(device.acknowledge(foreign, 'foreign-admin-device', sent.messageId, ack));

  now += 1600;
  const retried = await device.claim(owner, replacement);
  assert(retried);
  assert.equal(retried.messageId, sent.messageId);
  assert.equal(retried.attempt, sent.attempt + 1);
  assert.equal(retried.payload.digest, sent.payload.digest);
  await assert.rejects(device.acknowledge(owner, sender, sent.messageId, ack));
  const currentAck = { ...ack, attempt: retried.attempt };
  await assert.rejects(device.acknowledge(owner, sender, sent.messageId, currentAck));
  assert.equal((await device.acknowledge(owner, replacement, sent.messageId, currentAck)).state, 'received');
  const completed = await device.complete(owner, replacement, sent.messageId, { attempt: retried.attempt, result: outcome });
  assert.equal(completed.status, 'completed');
  assert.deepEqual(await device.complete(owner, replacement, sent.messageId, { attempt: retried.attempt, result: outcome }), completed);
  assert.equal((await peer.acknowledge(owner, replacement, sent.messageId, currentAck)).state, 'processed');
  assert.equal(receipts.length, 1);
  assert.equal((receipts[0] as { owner: string }).owner, owner.principalId);

  const interrupted = await lifecycle.createTask(owner, draft);
  const lost = await peer.claim(owner, 'two');
  assert(lost);
  await peer.acknowledge(owner, 'two', lost.messageId, { attempt: lost.attempt, receivedDigest: lost.payload.digest });
  now += 3_000_000;
  await device.refresh(owner, [{ clientId: 'one', ownerId: owner.principalId }, { clientId: 'two', ownerId: foreign.principalId }]);
  assert.deepEqual((await lifecycle.health(owner)).workers.map(worker => worker.workerId), ['one']);
  assert.equal((await lifecycle.inventory(owner, platform)).models[0].id, draft.model);
  assert.equal((await lifecycle.health(foreign)).workers.length, 0);
  assert.equal((await lifecycle.getTask(owner, interrupted.task.id)).status, 'failed');
  assert.equal(await device.claim(owner, 'one'), null);
  assert.equal((await peer.acknowledge(owner, 'two', lost.messageId, { attempt: lost.attempt, receivedDigest: lost.payload.digest })).state, 'failed');
  await assert.rejects(device.complete(owner, 'two', lost.messageId, { attempt: lost.attempt, result: outcome }));

  const stop = await lifecycle.createTask(owner, draft);
  const stopping = await device.claim(owner, 'one');
  assert(stopping);
  await device.acknowledge(owner, 'one', stopping.messageId, { attempt: stopping.attempt, receivedDigest: stopping.payload.digest });
  assert.equal(await lifecycle.stopTasks(owner, [stop.task.id]), 1);
  assert.deepEqual(await device.stops(owner, 'one'), [{ messageId: stopping.messageId, attempt: stopping.attempt }]);
  assert.deepEqual(await device.stops(foreign, 'one'), []);
  assert.equal(notified.at(-1), 'device-execution');
  assert.equal((await device.complete(owner, 'one', stopping.messageId, { attempt: stopping.attempt, result: { stopped: true } })).status, 'stopped');

  const beforeAck = await lifecycle.createTask(owner, draft);
  const unacknowledged = await device.claim(owner, 'one');
  assert(unacknowledged);
  await lifecycle.stopTasks(owner, [beforeAck.task.id]);
  assert.equal((await lifecycle.getTask(owner, beforeAck.task.id)).status, 'stopped');
  await assert.rejects(device.acknowledge(owner, 'one', unacknowledged.messageId, {
    attempt: unacknowledged.attempt, receivedDigest: unacknowledged.payload.digest,
  }), /stale/i);
});
