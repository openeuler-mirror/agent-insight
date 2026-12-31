import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { readSchemaPlan } from '../../../../packages/core/foundation/storage/schema/schema-plan';
import { migrateSqlite } from '../../../../packages/core/foundation/storage/adapters/transactional/sqlite/maintenance';
import { createSqliteRunner } from '../../../../packages/core/foundation/storage/adapters/transactional/sqlite/session';
import { createRasEventRecords } from '../../../../packages/core/observation/adapters/ras-event-records';
import { createIndexedExecutionArchive } from '../../../../packages/core/observation/application/indexed-execution-archive';

test('RAS task summaries and reliability statistics survive more than 20,000 ordinary events', { timeout: 120_000 }, async t => {
  const directory = await mkdtemp(join(tmpdir(), 'insight-ras-summary-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const file = join(directory, 'platform.sqlite3');
  const plan = readSchemaPlan(resolve(process.cwd(), 'packages/core/foundation/storage/schema/transactional/sqlite/upgrades'));
  await migrateSqlite(file, plan);
  const runner = createSqliteRunner(file, plan);
  t.after(async () => { await runner.close(); });
  const context = { projectId: 'project', workspaceId: 'project', principalId: 'owner', requestId: 'ras-summary' };
  const records = createRasEventRecords(runner, async (_context, ids) =>
    new Map(ids.map(id => [id, { executionId: id, traceStatus: 'success' as const }])),
  value => value.principalId);
  const taskId = 'mixed-task';
  const otherTask = 'ordinary-task';
  const time = (seconds: number) => new Date(Date.UTC(2026, 11, 1, 10, 0, seconds)).toISOString();
  const ordinary = (task: string, index: number) => ({ taskId: task,
    deliveryId: 'ordinary-' + String(index).padStart(5, '0'), type: 'observation', ts: time(index) });
  const inputs = [
    { taskId, deliveryId: 'anomaly-0', type: 'anomaly', ts: time(0), anomalyKind: 'loop', severity: 'high', summary: 'early loop' },
    ...Array.from({ length: 19_999 }, (_, index) => ordinary(taskId, index + 1)),
    ...Array.from({ length: 3 }, (_, index) => ordinary(otherTask, index + 1)),
  ];
  assert.equal((await records.recordEvents(context, inputs)).written, 20_003);

  const readSummaries = (principalId = 'owner') =>
    records.summarizeTasks({ ...context, principalId }, [taskId, otherTask]);
  const initial = await readSummaries();
  assert.equal(initial[taskId].count, 20_000);
  assert.equal(initial[taskId].anomalyCount, 1);
  assert.equal(initial[taskId].hasFault, true);
  assert.deepEqual(initial[taskId].kinds, ['loop']);
  assert.equal(initial[taskId].latestTs, time(19_999));
  assert.equal(initial[otherTask].count, 3);
  assert.equal(initial[otherTask].hasFault, false);
  assert.equal((await readSummaries('other'))[taskId].count, 0);

  const recent = await records.listRecentTraces(context, 10);
  const mixed = recent.find(row => row.taskId === taskId);
  assert.ok(mixed);
  assert.equal(mixed.eventCount, 20_000);
  assert.equal(mixed.hasFault, true);
  assert.equal(mixed.latestTs, time(19_999));

  const archive = createIndexedExecutionArchive(
    { async getTraceDetail() { throw new Error('Reliability readback must not load Trace spans'); },
      async getTraceSpanPage() { throw new Error('Reliability readback must not query detail pages'); } },
    { async listExecutions(_context, query) {
      return { items: [{ executionId: query.executionId ?? taskId, taskId, timestamp: time(0),
        traceStatus: 'success', status: 'unscored', ownership: 'user', isSubagent: false, anomaly: 'normal' }] };
    } }, records);
  const reliability = await archive.reliability(context, taskId);
  assert.equal(reliability.anomalyCount, 1);
  assert.equal(reliability.anomalyStatus, 'detected');
  assert.equal(reliability.faults.length, 0);
  assert.equal(reliability.summary.faultDetected, true);

  await records.recordEvents(context, [ordinary(taskId, 20_000)]);
  assert.equal((await readSummaries())[taskId].count, 20_001);
  assert.equal((await records.listRecentTraces(context, 10)).find(row => row.taskId === taskId)?.eventCount, 20_001);
  await records.recordEvents(context, [ordinary(taskId, 20_001)]);
  assert.equal((await readSummaries())[taskId].count, 20_002);
});

test('RAS reliability detail survives more than 20,000 valid action events', { timeout: 120_000 }, async t => {
  const directory = await mkdtemp(join(tmpdir(), 'insight-ras-actions-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const file = join(directory, 'platform.sqlite3');
  const plan = readSchemaPlan(resolve(process.cwd(), 'packages/core/foundation/storage/schema/transactional/sqlite/upgrades'));
  await migrateSqlite(file, plan);
  const runner = createSqliteRunner(file, plan);
  t.after(async () => { await runner.close(); });
  const context = { projectId: 'project', workspaceId: 'project', principalId: 'owner', requestId: 'ras-actions' };
  const records = createRasEventRecords(runner, async (_context, ids) =>
    new Map(ids.map(id => [id, { executionId: id, traceStatus: 'success' as const }])),
  value => value.principalId);
  const taskId = 'actions-task';
  const time = (seconds: number) => new Date(Date.UTC(2026, 11, 1, 12, 0, seconds)).toISOString();
  const actions = Array.from({ length: 20_001 }, (_, index) => ({
    taskId,
    deliveryId: 'action-' + String(index).padStart(5, '0'),
    type: 'actions',
    ts: time(index + 1),
    actionTypes: 'retry',
  }));
  await records.recordEvents(context, [
    { taskId, deliveryId: 'anomaly-early', type: 'anomaly', ts: time(0),
      anomalyKind: 'loop', severity: 'high', summary: 'early loop' },
    ...actions,
  ]);

  const archive = createIndexedExecutionArchive(
    { async getTraceDetail() { throw new Error('Reliability readback must not load Trace spans'); },
      async getTraceSpanPage() { throw new Error('Reliability readback must not query detail pages'); } },
    { async listExecutions(_context, query) {
      return { items: [{ executionId: query.executionId ?? taskId, taskId, timestamp: time(0),
        traceStatus: 'success', status: 'unscored', ownership: 'user', isSubagent: false, anomaly: 'normal' }] };
    } }, records);

  const reliability = await archive.reliability(context, taskId);
  assert.equal(reliability.anomalyCount, 1);
  assert.equal(reliability.anomalyStatus, 'detected');
  assert.equal(reliability.faults.length, 0);
  assert.equal(reliability.summary.faultDetected, true);
});
