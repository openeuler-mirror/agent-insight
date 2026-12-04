import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { databaseConfig } from '../../../../../apps/server/src/bootstrap/config';
import { createSqliteRunner } from '../../../../../packages/core/foundation/storage/adapters/transactional/sqlite/session';
import { migrateSqlite } from '../../../../../packages/core/foundation/storage/adapters/transactional/sqlite/maintenance';
import { defineStatement } from '../../../../../packages/core/foundation/storage/runtime/statements';
import { notifyWork, type WorkQueue } from '../../../../../packages/core/foundation/storage/runtime/work-notifications';

test('database configuration defaults to a persistent SQLite file and keeps external connections explicit', () => {
  const environment = { CLICKHOUSE_URL: 'http://localhost:8123', SQLITE_PATH: 'data/platform.sqlite3' };
  assert.deepEqual(databaseConfig(environment).transactional, { adapter: 'sqlite', filename: 'data/platform.sqlite3' });
  assert.deepEqual(databaseConfig({ ...environment, POSTGRESQL_URL: 'postgresql://db/platform' }).transactional,
    { adapter: 'postgresql', connectionString: 'postgresql://db/platform' });
  assert.deepEqual(databaseConfig({ ...environment, OPENGAUSS_URL: 'postgresql://gauss/platform' }).transactional,
    { adapter: 'opengauss', connectionString: 'postgresql://gauss/platform' });
  assert.throws(() => databaseConfig({ ...environment, POSTGRESQL_URL: 'postgresql://db/platform',
    OPENGAUSS_URL: 'postgresql://gauss/platform' }), /conflict/i);
});

test('SQLite migrates, commits, rolls back, and reopens the same database', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'insight-sqlite-contract-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const file = join(directory, 'platform.sqlite3');
  const plan = [{ version: '001-test.sql', checksum: 'test', sql: 'CREATE TABLE sample (id TEXT PRIMARY KEY);' }];
  const context = { projectId: 'default', workspaceId: 'default', principalId: 'test', requestId: 'test' };
  const insert = defineStatement<'write', string, never>('write', 'sample.insert', 'INSERT INTO sample VALUES ($1)', value => [value]);
  const read = defineStatement<'read', void, { id: string }>('read', 'sample.read', 'SELECT id FROM sample ORDER BY id', () => []);
  await migrateSqlite(file, plan);
  const notifications: WorkQueue[] = [];
  let runner = createSqliteRunner(file, plan, queue => notifications.push(queue));
  try {
    await runner.transaction(context, async db => {
      await db.execute(insert, 'saved');
      await notifyWork(db, 'trace-index');
      assert.deepEqual(notifications, []);
    });
    assert.deepEqual(notifications, ['trace-index']);
    await assert.rejects(runner.transaction(context, async db => {
      await db.execute(insert, 'rolled-back');
      await notifyWork(db, 'ordinary-experiment');
      throw new Error('abort write');
    }), /abort write/);
    await assert.rejects(runner.transaction(context, async db => {
      await db.execute(insert, 'partial-batch');
      await notifyWork(db, 'device-execution');
      await assert.rejects(db.execute(insert, 'saved'));
    }));
    assert.deepEqual(notifications, ['trace-index']);
  } finally {
    await runner.close();
  }
  await migrateSqlite(file, plan);
  runner = createSqliteRunner(file, plan);
  try {
    assert.deepEqual(await runner.read(context, db => db.query(read, undefined)), [{ id: 'saved' }]);
  } finally {
    await runner.close();
  }
});
