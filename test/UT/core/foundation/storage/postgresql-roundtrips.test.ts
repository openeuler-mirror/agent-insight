import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Pool } from 'pg';
import type { Connection } from 'mariadb';
import { resolve } from 'node:path';
import { assertSchemaHistory, readSchemaPlan } from '../../../../../packages/core/foundation/storage/schema/schema-plan';
import { claimProcedureMigration, codingDemoMigration, mariaMigrationPlan, sharedBaseline } from '../../../../../packages/core/foundation/storage/adapters/transactional/mariadb/baseline';
import { checkMariaReadiness } from '../../../../../packages/core/foundation/storage/adapters/transactional/mariadb/database';
import { openGaussMigrationSql } from '../../../../../packages/core/foundation/storage/adapters/transactional/opengauss/migration-sql';
import { openGaussStatement } from '../../../../../packages/core/foundation/storage/adapters/transactional/opengauss/statements';
import { notifyWork } from '../../../../../packages/core/foundation/storage/runtime/work-notifications';
import { createPostgresWireRunner } from '../../../../../packages/core/foundation/storage/adapters/transactional/postgresql/session';

test('PostgreSQL transaction startup checks the schema and takes the write guard in one round trip', async t => {
  const commands: string[] = [];
  let checksum = 'expected';
  t.mock.method(Pool.prototype, 'connect', async () => ({
    on() {},
    removeListener() {},
    release() {},
    async query(sql: string) {
      commands.push(sql);
      if (!sql.includes('agent_insight_schema_migrations')) return { command: sql };
      const history = { command: 'SELECT', rows: [{ version: '001-test.sql', checksum }] };
      return sql.startsWith('BEGIN') ? [{ command: 'BEGIN' }, history] : history;
    },
  }));
  const context = { projectId: 'default', workspaceId: 'default', principalId: 'test', requestId: 'test' };
  const published: string[] = [];
  const runner = createPostgresWireRunner('postgresql://fixture/test', [{ version: '001-test.sql', checksum, sql: '' }],
    undefined, queue => published.push(queue));
  try {
    await runner.read(context, async () => {
      assert.equal(commands.length, 1);
      assert.match(commands[0], /^BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;/);
      assert.doesNotMatch(commands[0], /advisory/);
    });
    assert.equal(commands.at(-1), 'COMMIT');

    commands.length = 0;
    await runner.transaction(context, async () => {
      assert.equal(commands.length, 1);
      assert.match(commands[0], /^BEGIN;.*pg_advisory_xact_lock_shared.*SELECT version, checksum/);
    });
    assert.equal(commands.at(-1), 'COMMIT');

    commands.length = 0;
    await runner.transaction(context, async session => {
      await notifyWork(session, 'trace-index');
      await notifyWork(session, 'trace-index');
      assert.equal(published.length, 0);
    });
    assert.deepEqual(published, ['trace-index']);
    await assert.rejects(runner.transaction(context, async session => {
      await notifyWork(session, 'trace-index');
      throw new Error('rollback');
    }), /rollback/);
    assert.deepEqual(published, ['trace-index']);
    commands.length = 0;
    checksum = 'different';
    await assert.rejects(runner.transaction(context, async () => assert.fail('incompatible database accepted')),
      (error: unknown) => error instanceof Error && 'reason' in error && error.reason === 'schema-incompatible');
    assert.equal(commands.length, 2);
    assert.equal(commands.at(-1), 'ROLLBACK');
  } finally {
    await runner.close();
  }
});


test('MariaDB readiness requires the procedure and every claim trigger only after their migration', async t => {
  const plan = readSchemaPlan(resolve('packages/core/foundation/storage/schema/transactional/opengauss/upgrades'));
  const baseline = sharedBaseline(plan);
  const native = readSchemaPlan(resolve('packages/core/foundation/storage/schema/transactional/mariadb/upgrades'));
  const ddl = native.filter(step => [claimProcedureMigration, codingDemoMigration].includes(step.version))
    .map(step => step.sql).join('\n');
  const triggers = Array.from(ddl.matchAll(/CREATE TRIGGER (\w+) AFTER (INSERT|UPDATE|DELETE) ON (\w+)/g),
    ([, name, event, tableName]) => ({ name, event, tableName }));
  assert.equal(triggers.length, 16);
  let applied = baseline;
  let hasProcedure = false;
  let present = triggers;
  const routineLookup = t.mock.fn(() => hasProcedure ? [{ present: 1 }] : []);
  const triggerLookup = t.mock.fn(() => present);
  const connection = {
    serverVersion: () => '11.4.0-MariaDB',
    async query(sql: string) {
      if (sql.includes('information_schema.ROUTINES')) return routineLookup();
      if (sql.includes('information_schema.TRIGGERS')) return triggerLookup();
      return applied;
    },
  } as Connection;
  await checkMariaReadiness(connection, baseline);
  assert.equal(routineLookup.mock.callCount(), 0);
  assert.equal(triggerLookup.mock.callCount(), 0);
  applied = plan.filter(step => step.version !== codingDemoMigration);
  const claimOnly = triggers.filter(trigger => trigger.tableName !== 'coding_demo_sessions');
  present = claimOnly;
  await assert.rejects(checkMariaReadiness(connection, applied), { reason: 'schema-incompatible' });
  hasProcedure = true;
  await checkMariaReadiness(connection, applied);
  hasProcedure = false;
  present = triggers;
  applied = [...plan];
  await assert.rejects(checkMariaReadiness(connection, plan), { reason: 'schema-incompatible' });
  hasProcedure = true;
  await checkMariaReadiness(connection, plan);
  for (const missing of triggers) {
    present = triggers.map(trigger => trigger === missing ? { ...trigger, name: 'unrelated_trigger' } : trigger);
    await assert.rejects(checkMariaReadiness(connection, plan), { reason: 'schema-incompatible' }, missing.name);
  }
});

test('published transactional migrations retain their filename and checksum during diagnosis upgrades', () => {
  const plan = readSchemaPlan(resolve('packages/core/foundation/storage/schema/transactional/opengauss/upgrades'));
  const diagnosisIndex = plan.find(migration => migration.version === '065-diagnosis-execution-index.sql')!;
  assert.ok(openGaussMigrationSql(diagnosisIndex.sql).includes("AND (input_json::json->'binding'->'descriptor'->'ref'->>'key') IS NOT NULL"));
  const path = "j.details::jsonb->'events'->0->>'id'";
  const filter = `SELECT id FROM jobs WHERE (${path}) IS NULL`;
  assert.equal(openGaussStatement(`SELECT id FROM jobs WHERE ${path} IS NULL`), filter);
  assert.equal(openGaussStatement(filter), filter);
  const published = plan.find(migration => migration.version.startsWith('030-'))!;
  const baseline = plan.slice(0, plan.indexOf(diagnosisIndex) + 1);
  assert.deepEqual(sharedBaseline([...plan, { version: '999-test.sql', checksum: 'next', sql: '' }]), baseline);
  assert.throws(() => sharedBaseline(baseline.slice(0, -1)), /shared migration source/);
  assert.throws(() => sharedBaseline(plan.map(step => step === published ? { ...step, checksum: 'changed' } : step)), /shared migration source/);
  const native = readSchemaPlan(resolve('packages/core/foundation/storage/schema/transactional/mariadb/upgrades'));
  const firstUpgrade = plan[baseline.length];
  const physical = native.find(step => step.version === firstUpgrade.version)!;
  const resolved = mariaMigrationPlan(plan, native);
  assert.equal(resolved.bootstrap.at(-1)?.version, '006-coordination.sql');
  assert.deepEqual(resolved.plan[baseline.length], { ...firstUpgrade, sql: physical.sql });
  assert.notEqual(physical.checksum, firstUpgrade.checksum);
  assert.throws(() => mariaMigrationPlan(plan.map(step => step === firstUpgrade ? { ...step, checksum: 'changed' } : step), native),
    /Missing matching MariaDB migration binding/);
  assert.equal(published.version, '030-agent-debug-native.sql');
  assert.equal(published.checksum, '1f654064b31125198647f22ad8f1e3e6b95a2a0243e4b8b55f45468496443e08');
  const history = plan.slice(0, plan.indexOf(published) + 1).map(({ version, checksum }) => ({ version, checksum }));
  assert.doesNotThrow(() => assertSchemaHistory(history, plan));
  assert.throws(() => assertSchemaHistory(history, plan.map(migration => migration === published
    ? { ...migration, version: '030-renamed.sql' } : migration)), /migration history/);
  assert.throws(() => assertSchemaHistory(history, plan.map(migration => migration === published
    ? { ...migration, checksum: 'changed' } : migration)), /migration history/);
});
