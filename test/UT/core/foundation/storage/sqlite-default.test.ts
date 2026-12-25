import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { databaseConfig } from '../../../../../apps/server/src/bootstrap/config';
import { mariaOptions } from '../../../../../packages/core/foundation/storage/adapters/transactional/mariadb/database';
import { readSchemaPlan } from '../../../../../packages/core/foundation/storage/schema/schema-plan';
import { createSqliteRunner } from '../../../../../packages/core/foundation/storage/adapters/transactional/sqlite/session';
import { migrationTable } from '../../../../../packages/core/foundation/storage/adapters/transactional/sqlite/database';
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
  const maria = 'mariadb://platform:example@db/platform';
  assert.deepEqual(databaseConfig({ ...environment, MARIADB_URL: maria }).transactional,
    { adapter: 'mariadb', connectionString: maria });
  for (const conflict of [{ POSTGRESQL_URL: 'postgresql://db/platform' }, { OPENGAUSS_URL: 'postgresql://gauss/platform' },
    { STORAGE_TRANSACTIONAL_ADAPTER: 'sqlite' }, { STORAGE_TRANSACTIONAL_ADAPTER: 'postgresql' }]) {
    assert.throws(() => databaseConfig({ ...environment, MARIADB_URL: maria, ...conflict }), /conflict/i);
  }
  assert.throws(() => databaseConfig({ ...environment, STORAGE_TRANSACTIONAL_ADAPTER: 'mariadb' }), /URL is required/);
  assert.throws(() => databaseConfig({ ...environment, POSTGRESQL_URL: 'postgresql://db/platform',
    OPENGAUSS_URL: 'postgresql://gauss/platform' }), /conflict/i);
});

const splitMaria = {
  CLICKHOUSE_URL: 'http://localhost:8123', MARIADB_URL: '',
  MARIADB_HOST: 'db.example.invalid', MARIADB_PORT: '4404', MARIADB_DATABASE: 'insight',
  MARIADB_RUNTIME_USER: 'app@local', MARIADB_RUNTIME_PASSWORD: 'demo:/?#@%3D+] 中文',
};

test('split MariaDB credentials reach the driver unchanged with TLS verification enabled', () => {
  const config = databaseConfig({ ...splitMaria, STORAGE_TRANSACTIONAL_ADAPTER: 'mariadb' }).transactional;
  assert.equal(config.adapter, 'mariadb');
  const options = mariaOptions(config.connectionString!);
  assert.equal(options.host, 'db.example.invalid');
  assert.equal(options.port, 4404);
  assert.equal(options.database, 'insight');
  assert.equal(options.user, 'app@local');
  assert.equal(options.password, splitMaria.MARIADB_RUNTIME_PASSWORD);
  assert.deepEqual(options.ssl, { rejectUnauthorized: true });
});

test('MariaDB URL takes precedence over split variables and preserves escaping and options', () => {
  const url = 'mariadb://app:pass%2540@primary/insight?sslmode=verify-full&connect_timeout=5';
  assert.deepEqual(databaseConfig({ ...splitMaria, MARIADB_URL: url, MARIADB_PORT: 'invalid' }).transactional,
    { adapter: 'mariadb', connectionString: url });
});

test('split MariaDB settings infer the adapter, support IPv6 and default to port 3306', () => {
  for (const host of ['::1', '[::1]']) {
    const config = databaseConfig({ ...splitMaria, MARIADB_HOST: host, MARIADB_PORT: '' }).transactional;
    assert.equal(config.adapter, 'mariadb');
    const options = mariaOptions(config.connectionString!);
    assert.equal(options.host, '::1');
    assert.equal(options.port, 3306);
  }
});

test('incomplete or conflicting MariaDB settings fail without disclosing credentials', () => {
  for (const key of ['MARIADB_HOST', 'MARIADB_DATABASE', 'MARIADB_RUNTIME_USER', 'MARIADB_RUNTIME_PASSWORD']) {
    assert.throws(() => databaseConfig({ ...splitMaria, [key]: '' }), { message: key + ' is required' });
  }
  for (const port of ['0', '65536', '33.5', '1e3', '3306/path']) {
    assert.throws(() => databaseConfig({ ...splitMaria, MARIADB_PORT: port }), { message: 'Invalid MARIADB_PORT' });
  }
  for (const host of ['db:3306', 'db/path', 'db@other', 'db?sslmode=disable', 'db#fragment']) {
    assert.throws(() => databaseConfig({ ...splitMaria, MARIADB_HOST: host }), { message: 'Invalid MARIADB_HOST' });
  }
  for (const conflict of [{ POSTGRESQL_URL: 'postgresql://db/platform' }, { OPENGAUSS_URL: 'postgresql://gauss/platform' },
    { STORAGE_TRANSACTIONAL_ADAPTER: 'sqlite' }]) {
    assert.throws(() => databaseConfig({ ...splitMaria, ...conflict }), /conflict/i);
  }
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

const incompatible = (error: unknown) => error instanceof Error &&
  'reason' in error && error.reason === 'schema-incompatible';

test('SQLite validates the migration history once per opened database', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'insight-sqlite-schema-startup-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const original = join(directory, 'original.sqlite3');
  const replacement = join(directory, 'replacement.sqlite3');
  const first = { version: '001-test.sql', checksum: 'first', sql: 'CREATE TABLE sample (id TEXT PRIMARY KEY);' };
  const second = { version: '002-test.sql', checksum: 'second', sql: 'ALTER TABLE sample ADD COLUMN note TEXT;' };
  const plan = [first, second];
  await migrateSqlite(original, [first]);
  await migrateSqlite(replacement, [{ ...first, checksum: 'different' }, second]);

  const native = process.getBuiltinModule('node:sqlite') as typeof import('node:sqlite');
  const prepare = native.DatabaseSync.prototype.prepare;
  let historyChecks = 0;
  t.mock.method(native.DatabaseSync.prototype, 'prepare', function (this: InstanceType<typeof native.DatabaseSync>, sql: string) {
    if (sql.includes('FROM ' + migrationTable)) historyChecks++;
    return prepare.call(this, sql);
  });

  const runner = createSqliteRunner(original, [first]);
  try {
    assert.equal(historyChecks, 1);
    const context = { projectId: 'default', workspaceId: 'default', principalId: 'test', requestId: 'test' };
    const read = defineStatement<'read', void, { id: string }>('read', 'sample.read', 'SELECT id FROM sample', () => []);
    await runner.check();
    await runner.read(context, db => db.query(read, undefined));
    await runner.transaction(context, db => db.query(read, undefined));
    assert.equal(historyChecks, 1);
  } finally {
    await runner.close();
  }

  assert.throws(() => createSqliteRunner(original, plan), incompatible);
  await migrateSqlite(original, plan);
  const upgraded = createSqliteRunner(original, plan);
  await upgraded.close();
  assert.throws(() => createSqliteRunner(replacement, plan), incompatible);
});

test('the default SQLite plan preserves existing information and separates child Agent tags on upgrade', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'insight-sqlite-coding-demo-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const file = join(directory, 'platform.sqlite3');
  const plan = readSchemaPlan(resolve(process.cwd(), 'packages/core/foundation/storage/schema/transactional/sqlite/upgrades'));
  const upgrade = plan.findIndex(entry => entry.version === '072-execution-tags.sql');
  assert.ok(upgrade > 0);
  await migrateSqlite(file, plan.slice(0, upgrade));
  const native = process.getBuiltinModule('node:sqlite') as typeof import('node:sqlite');
  const previous = new native.DatabaseSync(file);
  try {
    previous.exec(`INSERT INTO observation_trace_tags VALUES ('p','w','u','v','version','v1',NULL,'#123456');
      INSERT INTO observation_trace_tag_targets (project_id,workspace_id,principal_id,trace_id) VALUES ('p','w','u','t');
      INSERT INTO observation_trace_tag_bindings VALUES ('p','w','u','t','v');`);
  } finally {
    previous.close();
  }
  await migrateSqlite(file, plan);
  await migrateSqlite(file, plan);
  const db = new native.DatabaseSync(file);
  try {
    db.exec("INSERT INTO observation_trace_tag_bindings VALUES ('p','w','u','t','1234567890abcdef','v')");
    assert.deepEqual(db.prepare('SELECT span_id FROM observation_trace_tag_bindings ORDER BY span_id').all()
      .map(row => row.span_id), ['', '1234567890abcdef']);
    assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
    const table = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='coding_demo_sessions'").get() as
      { name?: string } | undefined;
    const index = db.prepare("SELECT name FROM sqlite_master WHERE type='index' AND name='coding_demo_current_session'").get() as
      { name?: string } | undefined;
    assert.equal(table?.name, 'coding_demo_sessions');
    assert.equal(index?.name, 'coding_demo_current_session');
    const columns = db.prepare("PRAGMA table_info(platform_registered_devices)").all() as { name?: string }[];
    assert.ok(columns.some(column => column.name === 'command_capabilities_json'));
  } finally {
    db.close();
  }
});

test('SQLite upgrades the released session schema, Skill reviews and both pre-release Harbor histories without replaying DDL', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'sqlite-harbor-upgrade-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const plan = readSchemaPlan(resolve('packages/core/foundation/storage/schema/transactional/sqlite/upgrades'));
  const index = plan.findIndex(step => step.version === '073-account-session-deadlines.sql');
  assert.ok(index > 0);
  const prefix = plan.slice(0, index);
  const review = plan.find(step => step.version === '076-trace-skill-reviews.sql');
  assert.ok(review);
  const legacy = [
    { ...plan[index + 1], version: '073-device-result-saved.sql' },
    { ...plan[index + 2], version: '074-experiment-trace-links.sql' },
  ];
  const { DatabaseSync } = process.getBuiltinModule('node:sqlite') as typeof import('node:sqlite');
  for (const [name, initial] of [
    ['fresh', []], ['master', [...prefix, plan[index]]],
    ['reviews', [...prefix, { ...review, version: '073-trace-skill-reviews.sql' }]],
    ['device', [...prefix, legacy[0]]], ['both', [...prefix, ...legacy]],
  ] as const) {
    const file = join(directory, name);
    if (initial.length) await migrateSqlite(file, initial);
    if (name === 'device' || name === 'both') {
      const db = new DatabaseSync(file);
      try {
        db.exec(`INSERT INTO device_command_deliveries
          (project_id,client_id,message_id,request_key,fingerprint,envelope,result_saved)
          VALUES ('p','c','m','k','hash','{}',1)`);
      } finally { db.close(); }
      assert.throws(() => createSqliteRunner(file, plan), incompatible);
    }
    await migrateSqlite(file, plan);
    await migrateSqlite(file, plan);
    const db = new DatabaseSync(file);
    try {
      assert.deepEqual(db.prepare(`SELECT version,checksum FROM ${migrationTable} ORDER BY version`).all()
        .map(row => [row.version, row.checksum]), plan.map(step => [step.version, step.checksum]));
      db.prepare('SELECT absolute_expires_at FROM platform_local_sessions LIMIT 0').all();
      db.prepare('SELECT absolute_expires_at FROM platform_external_identity_tokens LIMIT 0').all();
      db.prepare('SELECT trace_links_json,trace_link_due_ms FROM evaluation_experiments LIMIT 0').all();
      db.prepare('SELECT skill_digest FROM evaluation_trace_skill_reviews LIMIT 0').all();
      db.prepare('SELECT optimization_verification FROM optimization_skill_versions LIMIT 0').all();
      if (name === 'device' || name === 'both') {
        assert.equal(db.prepare('SELECT result_saved FROM device_command_deliveries').get()?.result_saved, 1);
      }
    } finally { db.close(); }
  }
  const invalid = join(directory, 'invalid');
  await migrateSqlite(invalid, [...prefix, { ...legacy[0], checksum: 'changed' }]);
  await assert.rejects(migrateSqlite(invalid, plan), /history/);
  const db = new DatabaseSync(invalid);
  try {
    assert.equal(db.prepare(`SELECT version FROM ${migrationTable} ORDER BY version DESC LIMIT 1`).get()?.version, legacy[0].version);
    assert.throws(() => db.prepare('SELECT absolute_expires_at FROM platform_local_sessions'), /no such column/);
  } finally { db.close(); }
});

test('SQLite retires only unfinished workbench repairs and preserves their evidence on upgrade', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'sqlite-workbench-upgrade-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const file = join(directory, 'platform.sqlite3');
  const plan = readSchemaPlan(resolve('packages/core/foundation/storage/schema/transactional/sqlite/upgrades'));
  const index = plan.findIndex(step => step.version === '077-retire-workbench-repairs.sql');
  assert.ok(index > 0);
  await migrateSqlite(file, plan.slice(0, index));
  const { DatabaseSync } = process.getBuiltinModule('node:sqlite') as typeof import('node:sqlite');
  const before = new DatabaseSync(file);
  const records = [
    ['queued', 'repair', 'queued', null],
    ['claimed', 'repair', 'running', '2099-01-01T00:00:00.000Z'],
    ['expired', 'repair', 'running', '2000-01-01T00:00:00.000Z'],
    ['done', 'repair', 'published', null],
    ['cancelled', 'repair', 'optimization_cancelled', null],
    ['static', 'static', 'running', null],
  ] as const;
  const snapshot = (db: InstanceType<typeof DatabaseSync>) =>
    db.prepare('SELECT * FROM workbench_quality_records ORDER BY record_id').all();
  const previous = (() => {
    try {
      const insert = before.prepare(`INSERT INTO workbench_quality_records
        (project_id,workspace_id,owner_id,record_id,record_kind,asset_name,asset_version,session_id,content_digest,
         status,state_json,updated_at,lease_token,lease_until)
        VALUES ('p','w','u',?,?,'orders',1,'s','digest',?,?,'2025-01-01T00:00:00.000Z',?,?)`);
      for (const [id, kind, status, lease] of records) {
        // Claim updated the SQL status alone until the first worker checkpoint.
        const state = { id, kind, status: id === 'claimed' ? 'queued' : status,
          baselineFiles: { 'SKILL.md': '订单' }, ...(id === 'expired' && { progress: { attempt: 1 } }) };
        insert.run(id, kind, status, JSON.stringify(state), lease && 'worker', lease);
      }
      before.exec("INSERT INTO workbench_quality_operations VALUES ('p','w','u','repair','key','digest','claimed')");
      return snapshot(before);
    } finally { before.close(); }
  })();
  await migrateSqlite(file, plan);
  await migrateSqlite(file, plan);
  const db = new DatabaseSync(file);
  try {
    const rows = snapshot(db);
    assert.equal(rows.length, records.length);
    rows.forEach((row, i) => {
      const prior = previous[i];
      if (!['queued', 'claimed', 'expired'].includes(String(row.record_id))) return assert.deepEqual(row, prior);
      assert.equal(row.status, 'optimization_cancelled');
      assert.equal(row.lease_token, null);
      assert.equal(row.lease_until, null);
      assert.notEqual(row.updated_at, prior.updated_at);
      assert.deepEqual(JSON.parse(String(row.state_json)), {
        ...JSON.parse(String(prior.state_json)), status: row.status, updatedAt: row.updated_at,
        cancellationReason: 'WORKBENCH_REPAIR_RETIRED',
      });
    });
    assert.equal(db.prepare('SELECT response_id FROM workbench_quality_operations').get()?.response_id, 'claimed');
    db.exec(plan[index].sql);
    assert.equal(db.prepare('SELECT changes() AS writes').get()?.writes, 0);
    assert.deepEqual(snapshot(db), rows);
  } finally { db.close(); }
});

test('SQLite retries contention asynchronously and commits after the writer releases its lock', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'insight-sqlite-busy-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const file = join(directory, 'platform.sqlite3');
  const plan = [{ version: '001-test.sql', checksum: 'first', sql: 'CREATE TABLE sample (id TEXT PRIMARY KEY);' }];
  await migrateSqlite(file, plan);
  const runner = createSqliteRunner(file, plan);
  const native = process.getBuiltinModule('node:sqlite') as typeof import('node:sqlite');
  const holder = new native.DatabaseSync(file);
  const context = { projectId: 'default', workspaceId: 'default', principalId: 'test', requestId: 'test' };
  const busyTimeout = defineStatement<'read', void, { timeout: number }>('read', 'sample.busy', 'PRAGMA busy_timeout', () => []);
  const insert = defineStatement<'write', void, never>('write', 'sample.insert', "INSERT INTO sample VALUES ('saved')", () => []);
  try {
    assert.deepEqual(await runner.read(context, db => db.query(busyTimeout, undefined)), [{ timeout: 0 }]);
    holder.exec('BEGIN IMMEDIATE');
    const release = delay(25).then(() => holder.exec('ROLLBACK'));
    const [result] = await Promise.all([runner.transaction(context, db => db.execute(insert, undefined)), release]);
    assert.equal(result.affectedRows, 1);
  } finally {
    holder.close();
    await runner.close();
  }
});
