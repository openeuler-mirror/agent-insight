import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Pool } from 'pg';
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
  const runner = createPostgresWireRunner('postgresql://fixture/test', [{ version: '001-test.sql', checksum, sql: '' }]);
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
    checksum = 'different';
    await assert.rejects(runner.transaction(context, async () => assert.fail('incompatible database accepted')),
      (error: unknown) => error instanceof Error && 'reason' in error && error.reason === 'schema-incompatible');
    assert.equal(commands.length, 2);
    assert.equal(commands.at(-1), 'ROLLBACK');
  } finally {
    await runner.close();
  }
});
