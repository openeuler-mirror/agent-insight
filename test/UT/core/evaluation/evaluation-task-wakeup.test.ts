import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { createEvaluationTaskRecords } from '../../../../packages/core/evaluation/adapters/evaluation-task-postgresql';
import { createSqliteRunner } from '../../../../packages/core/foundation/storage/adapters/transactional/sqlite/session';
import { migrateSqlite } from '../../../../packages/core/foundation/storage/adapters/transactional/sqlite/maintenance';
import { readSchemaPlan } from '../../../../packages/core/foundation/storage/schema/schema-plan';

test('a new evaluation task wakes its worker only after its queue admission commits', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'insight-evaluation-wakeup-'));
  const filename = join(directory, 'platform.sqlite3');
  const plan = readSchemaPlan(resolve(__dirname, '../../../../packages/core/foundation/storage/schema/transactional/sqlite/upgrades'));
  await migrateSqlite(filename, plan);
  const wakes: string[] = [];
  const runner = createSqliteRunner(filename, plan, queue => wakes.push(queue));
  t.after(async () => {
    await runner.close();
    await rm(directory, { recursive: true, force: true });
  });
  const context = { projectId: 'default', workspaceId: 'default', principalId: 'owner', requestId: 'wake-test' };
  const records = createEvaluationTaskRecords(runner);
  const task = { id: 'task', kind: 'independent-evaluation', key: 'task-key', scopeKey: 'input', fingerprint: 'fingerprint', input: {}, view: [] };
  await assert.rejects(runner.transaction(context, async db => {
    await records.enqueueIn(db, context, task);
    assert.deepEqual(wakes, []);
    throw new Error('rollback');
  }), /rollback/);
  assert.deepEqual(wakes, []);
  assert.equal((await records.enqueue(context, task)).id, task.id);
  assert.deepEqual(wakes, ['evaluation-task']);
  assert.equal((await records.enqueue(context, task)).id, task.id);
  assert.deepEqual(wakes, ['evaluation-task']);
});
