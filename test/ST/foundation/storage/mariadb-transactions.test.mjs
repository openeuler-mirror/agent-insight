import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';

const require = createRequire(import.meta.url);
require('tsx/cjs');
const { migrateMaria } = require('../../../../packages/core/foundation/storage/adapters/transactional/mariadb/database.ts');
const { createMariaRunner } = require('../../../../packages/core/foundation/storage/adapters/transactional/mariadb/session.ts');
const { defineStatement } = require('../../../../packages/core/foundation/storage/runtime/statements.ts');
const { notifyWork } = require('../../../../packages/core/foundation/storage/runtime/work-notifications.ts');

test('MariaDB preserves snapshots, bulk rollback, committed wakeups and the migration fence', { timeout: 100_000 }, async t => {
  const project = 'maria-storage-' + randomUUID().slice(0, 12);
  const compose = (...args) => execFileSync('docker', ['compose', '-p', project, '-f', 'deploy/compose/observation-acceptance.yaml',
    '--profile', 'mariadb', ...args], { encoding: 'utf8', env: { ...process.env, OBS_TEST_TRANSACTION_PORT: '' }, timeout: 80_000 }).trim();
  t.after(() => compose('down', '-v', '--timeout', '3'));
  compose('up', '-d', '--wait', 'mariadb');
  const url = 'mariadb://obs_test:AcceptanceOnly9-@' + compose('port', 'mariadb', '3306') + '/observation?sslmode=disable';
  const migration = { version: '001-test.sql', checksum: 'initial', sql:
    'CREATE TABLE sample (id VARCHAR(16) PRIMARY KEY, note VARCHAR(16) UNIQUE) ENGINE=InnoDB;\n' +
    'CREATE TABLE agent_insight_work_versions (queue_name VARCHAR(64) PRIMARY KEY, revision BIGINT NOT NULL) ENGINE=InnoDB;' };
  const plan = [migration];
  await Promise.all([migrateMaria(url, plan), migrateMaria(url, plan)]);
  const a = createMariaRunner(url, plan);
  const b = createMariaRunner(url, plan);
  const events = [];
  const subscription = b.store.listenForWork({ wake: event => events.push(event), subscribed() {}, onError: assert.fail });
  try {
    const context = { projectId: 'default', principalId: 'test', requestId: 'test' };
    const insert = defineStatement('write', 'test.maria-insert', 'INSERT INTO sample(id) VALUES ($1)', value => [value]);
    const read = defineStatement('read', 'test.maria-read', 'SELECT id FROM sample ORDER BY id', () => []);
    await a.store.runner.read(context, async snapshot => {
      assert.deepEqual(await snapshot.query(read), []);
      await a.store.runner.transaction(context, async session => {
        await session.execute(insert, 'saved');
        await notifyWork(session, 'trace-index');
      });
      assert.deepEqual(await snapshot.query(read), []);
    });
    for (let i = 0; !events.length && i < 40; i++) await delay(50);
    assert.ok(events.includes('trace-index'));
    await assert.rejects(a.store.runner.transaction(context, async session => {
      await notifyWork(session, 'device-execution');
      await assert.rejects(session.executeMany(insert, ['partial', 'saved']), { code: 'STORAGE_WRITE_CONFLICT' });
    }), { code: 'STORAGE_WRITE_CONFLICT' });
    assert.deepEqual(await b.store.runner.read(context, session => session.query(read)), [{ id: 'saved' }]);
    assert.deepEqual(await b.store.runner.read(context, session => session.query(
      defineStatement('read', 'test.maria-events', 'SELECT queue_name FROM agent_insight_work_versions', () => []))), [{ queue_name: 'trace-index' }]);
    const reserve = defineStatement('write', 'test.maria-reserve',
      'INSERT INTO sample(id,note) VALUES ($1,$2) ON CONFLICT (note) DO NOTHING', value => value);
    await b.store.runner.transaction(context, async session => {
      assert.equal((await session.execute(reserve, ['new', 'unique'])).affectedRows, 1);
      assert.equal((await session.execute(reserve, ['other', 'unique'])).affectedRows, 0);
    });
    await assert.rejects(b.store.runner.transaction(context, session => session.execute(reserve, ['new', 'different'])),
      { code: 'STORAGE_WRITE_CONFLICT' });
    await assert.rejects(migrateMaria(url, [{ ...migration, checksum: 'changed' }]), /history/);
    const broken = [...plan, { version: '002-broken.sql', checksum: 'broken',
      sql: 'CREATE TABLE partial_migration (id INT);\nALTER TABLE missing_table ADD COLUMN extra INT;' }];
    await assert.rejects(migrateMaria(url, broken));
    await assert.rejects(b.store.check(), { reason: 'schema-incompatible' });
    await assert.rejects(a.store.runner.transaction(context, session => session.execute(insert, 'unsafe')), { reason: 'schema-incompatible' });
    await assert.rejects(migrateMaria(url, broken), /Interrupted/);
  } finally {
    await subscription.close();
    await Promise.all([a.close(), b.close()]);
  }
});
