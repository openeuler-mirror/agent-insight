import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import 'tsx';

const require = createRequire(import.meta.url);
const { createDeviceCommandRecords } = require('../../../../packages/core/foundation/device-commands/adapters/command-records.ts');
const { createDeviceCommands } = require('../../../../packages/core/foundation/device-commands/application/commands.ts');
const { createPostgresWireRunner } = require('../../../../packages/core/foundation/storage/adapters/transactional/postgresql/session.ts');

const repo = fileURLToPath(new URL('../../../../', import.meta.url));
const engine = process.env.TEST_TRANSACTIONAL ?? 'postgresql';
const project = 'device-command-st-' + randomUUID().slice(0, 12);
const archive = process.env.TEST_OPENGAUSS_ARCHIVE;
const leaseMs = 1000;

function compose(...args) {
  return execFileSync('docker', [
    'compose', '-p', project, '-f', 'deploy/compose/observation-acceptance.yaml', '--profile', 'postgresql', ...args,
  ], {
    cwd: repo, encoding: 'utf8', timeout: 100_000,
    env: {
      ...process.env,
      TEST_TRANSACTION_PORT: '',
      TEST_OPENGAUSS_ARCHIVE: archive ? resolve(archive) : '/dev/null',
    },
  });
}

function errorCode(code) {
  return error => error.definition?.code === code;
}

function deliveryClient(runner) {
  return createDeviceCommands(createDeviceCommandRecords(runner), async (context, clientId, operation) => {
    if (operation === 'deliver' && context.principalId !== clientId) throw new Error('Unverified device identity');
  }, leaseMs);
}

test('device command lifecycle across two services and real ' + engine, { timeout: 140_000 }, async t => {
  assert.ok(['postgresql', 'opengauss'].includes(engine));
  if (engine === 'opengauss') assert.ok(archive, 'Set TEST_OPENGAUSS_ARCHIVE to the openGauss Lite fixture');

  t.after(() => { compose('down', '--volumes', '--timeout', '3'); });
  compose('up', '--detach', '--wait', '--wait-timeout', '85', engine);
  const address = compose('port', engine, '5432').trim();
  assert.match(address, /^127\.0\.0\.1:\d+$/);
  const url = engine === 'postgresql'
    ? 'postgresql://omm@' + address + '/postgres'
    : 'postgresql://obs_test:AcceptanceOnly9-@' + address + '/observation';
  const database = new pg.Client({ connectionString: url });
  await database.connect();
  try {
    const info = await database.query('select version()');
    t.diagnostic(info.rows[0].version);
    const ddl = await readFile(new URL(
      '../../../../packages/core/foundation/storage/schema/transactional/opengauss/upgrades/004-device-commands.sql', import.meta.url), 'utf8');
    await database.query(ddl);
    await database.query(await readFile(new URL(
      '../../../../packages/core/foundation/storage/schema/transactional/opengauss/upgrades/074-device-result-saved.sql', import.meta.url), 'utf8'));
  } finally {
    await database.end();
  }

  const firstRunner = createPostgresWireRunner(url);
  const secondRunner = createPostgresWireRunner(url);
  try {
    const first = deliveryClient(firstRunner);
    const second = deliveryClient(secondRunner);
    const readyClients = createDeviceCommandRecords(secondRunner).readyClients;
    const context = { projectId: 'alpha', principalId: 'device-A', requestId: 'smoke' };
    const peerProject = { ...context, projectId: 'beta' };
    const message = {
      messageId: 'message-1', type: 'ras.status', version: '1', correlationId: 'check',
      payload: { projectId: 'alpha', id: 'result-ref', revision: '1', digest: 'sha256:' + '1'.repeat(64), sizeBytes: 0 },
    };
    const ack = { messageId: message.messageId, receivedDigest: message.payload.digest };
    const outcome = { messageId: message.messageId, outcome: 'processed', result: message.payload };

    await t.test('scopes concurrent enqueue and replays an unchanged request', async () => {
      assert.deepEqual(await readyClients(context, ['device-A', 'device-B']), []);
      const replies = await Promise.all([
        first.enqueue(context, 'device-A', message, 'idem'),
        second.enqueue(context, 'device-A', message, 'idem'),
      ]);
      assert.deepEqual(replies, [{ id: message.messageId }, { id: message.messageId }]);
      assert.deepEqual(await readyClients(context, ['device-A', 'device-A', 'device-B']), ['device-A']);
      assert.deepEqual(await readyClients(peerProject, ['device-A']), []);
      const otherKind = { type: 'evaluation.execute', version: '5' };
      assert.deepEqual(await readyClients(context, ['device-A'], otherKind), []);
      assert.equal(await second.claimNext(context, 'device-A', otherKind), null);
      await assert.rejects(second.enqueue(context, 'device-A', { ...message, version: '2' }, 'idem'),
        errorCode('DEVICE_COMMAND_ENQUEUE_CONFLICT'));
      await assert.rejects(second.enqueue(context, 'device-A', message, 'different-key'),
        errorCode('DEVICE_COMMAND_ENQUEUE_CONFLICT'));
      await assert.rejects(second.getReceipt(context, 'device-B', message.messageId), errorCode('DEVICE_COMMAND_NOT_FOUND'));
      await assert.rejects(second.getReceipt(peerProject, 'device-A', message.messageId), errorCode('DEVICE_COMMAND_NOT_FOUND'));
      await assert.rejects(second.claimNext(context, 'device-B'), /Unverified device identity/);
    });

    await t.test('claims once, redelivers after lease expiration, and binds acknowledgment to the digest', async () => {
      await assert.rejects(first.acknowledge(context, 'device-A', message.messageId, ack), errorCode('DEVICE_COMMAND_NOT_DELIVERED'));
      const claims = (await Promise.all([first.claimNext(context, 'device-A'), second.claimNext(context, 'device-A')])).filter(Boolean);
      assert.deepEqual(claims, [{ ...message, attempt: 1 }]);
      assert.deepEqual(await readyClients(context, ['device-A']), []);
      await delay(leaseMs + 100);
      assert.deepEqual(await readyClients(context, ['device-A']), ['device-A']);
      await assert.rejects(first.acknowledge(context, 'device-A', message.messageId, { ...ack, attempt: 1 }),
        errorCode('DEVICE_COMMAND_ATTEMPT_STALE'));
      assert.deepEqual(await second.claimNext(context, 'device-A'), { ...message, attempt: 2 });
      assert.deepEqual(await first.getCommand(context, 'device-A', message.messageId), { ...message, attempt: 2 });
      await assert.rejects(first.getCommand(context, 'device-B', message.messageId), /Unverified device identity/);
      await assert.rejects(first.acknowledge(context, 'device-A', message.messageId, { ...ack, attempt: 1 }),
        errorCode('DEVICE_COMMAND_ATTEMPT_STALE'));
      await assert.rejects(second.complete(context, 'device-A', message.messageId, outcome), errorCode('DEVICE_COMMAND_NOT_RECEIVED'));
      await assert.rejects(second.acknowledge(context, 'device-A', message.messageId, { ...ack, receivedDigest: 'different' }),
        errorCode('DEVICE_COMMAND_ACK_CONFLICT'));
      assert.equal((await first.acknowledge(context, 'device-A', message.messageId, ack)).state, 'received');
      assert.equal((await second.acknowledge(context, 'device-A', message.messageId, { ...ack, attempt: 2 })).state, 'received');
      await first.acknowledge(context, 'device-A', message.messageId, { ...ack, attempt: 2, resultSaved: true });
      assert.deepEqual(await second.getReceipt(context, 'device-A', message.messageId),
        { messageId: message.messageId, state: 'received', resultSaved: true });
      assert.equal(await second.claimNext(context, 'device-A'), null);
      assert.deepEqual(await readyClients(context, ['device-A']), []);
    });

    await t.test('persists a terminal result and rejects a different retry', async () => {
      await assert.rejects(first.complete(context, 'device-A', message.messageId, { ...outcome, attempt: 1 }),
        errorCode('DEVICE_COMMAND_ATTEMPT_STALE'));
      const receipt = { messageId: message.messageId, state: 'processed', result: outcome.result };
      assert.deepEqual(await second.complete(context, 'device-A', message.messageId, { ...outcome, attempt: 2 }), receipt);
      assert.deepEqual(await first.complete(context, 'device-A', message.messageId, outcome), receipt);
      await assert.rejects(first.complete(context, 'device-A', message.messageId, {
        ...outcome, result: { ...message.payload, revision: '2' },
      }), errorCode('DEVICE_COMMAND_RESULT_CONFLICT'));
      assert.deepEqual(await first.getReceipt(context, 'device-A', message.messageId), receipt);
    });
  } finally {
    await Promise.all([firstRunner.close(), secondRunner.close()]);
  }
});
