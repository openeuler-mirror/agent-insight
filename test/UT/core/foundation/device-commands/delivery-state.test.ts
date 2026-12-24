import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createDeviceCommands } from '../../../../../packages/core/foundation/device-commands/application/commands';
import { createDeviceCommandRecords } from '../../../../../packages/core/foundation/device-commands/adapters/command-records';
import { migrateSqlite } from '../../../../../packages/core/foundation/storage/adapters/transactional/sqlite/maintenance';
import { createSqliteRunner } from '../../../../../packages/core/foundation/storage/adapters/transactional/sqlite/session';
import { readSchemaPlan } from '../../../../../packages/core/foundation/storage/schema/schema-plan';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { CallContext } from '../../../../../packages/core/foundation/common/context/call-context';
import type { Envelope } from '../../../../../packages/core/foundation/device-protocol';
import {
  acknowledgeDelivery, finishDelivery, normalizeCommand,
} from '../../../../../packages/core/foundation/device-commands/application/delivery-state-rules';

const context: CallContext = { projectId: 'project-A', principalId: 'principal-A', requestId: 'request-A' };
const envelope: Envelope = {
  messageId: 'command-1',
  type: 'ras.status',
  version: '1',
  correlationId: 'correlation-1',
  payload: { projectId: 'project-A', id: 'body', revision: '1', digest: 'sha256:' + '1'.repeat(64), sizeBytes: 2 },
};
const ack = { messageId: envelope.messageId, receivedDigest: envelope.payload.digest };

test('enqueue fingerprints immutable input and rejects other projects and delivery metadata', () => {
  const prepared = normalizeCommand(context, 'device-A', envelope, 'request-key');
  const payload = { digest: envelope.payload.digest, revision: '1', id: 'body', projectId: 'project-A', sizeBytes: 2 };
  assert.equal(normalizeCommand(context, 'device-A', { ...envelope, payload }, 'request-key').fingerprint, prepared.fingerprint);
  assert.notEqual(normalizeCommand(context, 'device-A', { ...envelope, version: '2' }, 'request-key').fingerprint, prepared.fingerprint);
  assert.throws(() => normalizeCommand(context, 'device-A', { ...envelope, payload: { ...payload, projectId: 'project-B' } }, 'request-key'));
  assert.throws(() => normalizeCommand(context, 'device-A', { ...envelope, attempt: 1 }, 'request-key'));
});

test('a valid receipt is bound to a delivery attempt and the immutable payload digest', () => {
  assert.throws(() => acknowledgeDelivery({ envelope, attempt: 0, state: 'queued' }, ack));
  assert.throws(() => acknowledgeDelivery({ envelope, attempt: 1, state: 'queued' }, { ...ack, receivedDigest: 'different' }));
  const received = acknowledgeDelivery({ envelope, attempt: 1, state: 'queued' }, ack);
  assert.equal(received.state, 'received');
  assert.equal(acknowledgeDelivery(received, ack), received);
});

test('results require receipt, exact terminal retries replay, and changed or foreign artifact results are rejected', () => {
  const queue = { envelope, attempt: 1, state: 'queued' } as const;
  const result = { messageId: envelope.messageId, outcome: 'processed', result: envelope.payload } as const;
  assert.throws(() => finishDelivery(queue, result));
  const received = acknowledgeDelivery(queue, ack);
  assert.throws(() => finishDelivery(received, { ...result, result: { ...result.result, projectId: 'project-B' } }));
  const processed = finishDelivery(received, result);
  assert.equal(processed.state, 'processed');
  assert.equal(finishDelivery(processed, { ...result, result: { ...result.result } }), processed);
  assert.equal(acknowledgeDelivery(processed, ack), processed);
  assert.throws(() => finishDelivery(processed, { ...result, result: { ...result.result, revision: '2' } }));
});

test('fences acknowledgment and result updates to the current delivery attempt', () => {
  const queued = { envelope, attempt: 2, state: 'queued' } as const;
  const result = { messageId: envelope.messageId, outcome: 'processed', result: envelope.payload } as const;
  const stale = (error: unknown) => (error as { definition?: { code: string } }).definition?.code === 'DEVICE_COMMAND_ATTEMPT_STALE';
  assert.throws(() => acknowledgeDelivery(queued, { ...ack, attempt: 1 }), stale);
  assert.throws(() => acknowledgeDelivery(queued, { ...ack, attempt: 0 }),
    (error: unknown) => (error as { definition?: { code: string } }).definition?.code === 'INVALID_DEVICE_COMMAND_ATTEMPT');
  const received = acknowledgeDelivery(queued, { ...ack, attempt: 2 });
  assert.throws(() => finishDelivery(received, { ...result, attempt: 1 }), stale);
  const processed = finishDelivery(received, { ...result, attempt: 2 });
  assert.equal(finishDelivery(processed, { ...result, attempt: 2 }), processed);
  assert.throws(() => finishDelivery(processed, { ...result, attempt: 1 }), stale);
});

test('saved progress cannot acknowledge a queued command or replace a terminal receipt', () => {
  const queued = { envelope, attempt: 2, state: 'queued' } as const;
  const progress = { ...ack, attempt: 2, resultSaved: true } as const;
  assert.throws(() => acknowledgeDelivery(queued, progress));
  const received = acknowledgeDelivery(queued, ack);
  assert.throws(() => acknowledgeDelivery(received, { ...progress, attempt: 1 }));
  const saved = acknowledgeDelivery(received, progress);
  assert.deepEqual(saved, { ...received, resultSaved: true });
  assert.equal(acknowledgeDelivery(saved, ack), saved);
  assert.equal(acknowledgeDelivery(saved, progress), saved);
  const processed = finishDelivery(saved, { messageId: ack.messageId, outcome: 'processed' });
  assert.equal(acknowledgeDelivery(processed, progress), processed);
});

test('SQLite preserves saved progress across reconnects without exposing an unverified result', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'saved-command-'));
  const file = join(dir, 'commands.sqlite');
  const schema = readSchemaPlan(resolve(__dirname, '../../../../../packages/core/foundation/storage/schema/transactional/sqlite/upgrades'));
  await migrateSqlite(file, schema);
  const runner = createSqliteRunner(file, schema);
  t.after(async () => { await runner.close(); await rm(dir, { recursive: true, force: true }); });
  const service = () => createDeviceCommands(createDeviceCommandRecords(runner), async () => {}, 5000);
  const sender = service();
  const client = 'device-A';
  const { messageId } = envelope;
  await sender.enqueue(context, client, { ...envelope, type: 'evaluation.execute', version: '5' }, 'test');
  const command = await sender.claimNext(context, client);
  assert.equal(command?.attempt, 1);
  await sender.acknowledge(context, client, messageId, { ...ack, attempt: 1 });
  await sender.acknowledge(context, client, messageId, { ...ack, attempt: 1, resultSaved: true });
  const resumed = service();
  await resumed.acknowledge(context, client, messageId, { ...ack, attempt: 1 });
  assert.deepEqual(await resumed.getReceipt(context, client, messageId), { messageId, state: 'received', resultSaved: true });
  assert.equal(await resumed.claimNext(context, client), null);
  await resumed.complete(context, client, messageId, { messageId, attempt: 1, outcome: 'processed', result: envelope.payload });
  assert.deepEqual(await sender.getReceipt(context, client, messageId), { messageId, state: 'processed', result: envelope.payload });
});
