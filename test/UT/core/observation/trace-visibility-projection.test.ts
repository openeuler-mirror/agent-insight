import { strict as assert } from 'node:assert';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test, type TestContext } from 'node:test';
import type { ClickHouseHttp } from '../../../../packages/core/foundation/storage/adapters/analytical/clickhouse/http';
import { migrateSqlite } from '../../../../packages/core/foundation/storage/adapters/transactional/sqlite/maintenance';
import { createSqliteRunner } from '../../../../packages/core/foundation/storage/adapters/transactional/sqlite/session';
import { defineStatement } from '../../../../packages/core/foundation/storage/runtime/statements';
import { readSchemaPlan } from '../../../../packages/core/foundation/storage/schema/schema-plan';
import { createTraceVisibilityProjection, markTraceVisibilityDirty } from '../../../../packages/core/observation/adapters/trace-visibility-projection';
import { traceRevision } from '../../../../packages/core/observation/application/trace-revision';

const context = { projectId: 'project', workspaceId: 'project', principalId: 'worker', requestId: 'request' };
const traceId = 'a'.repeat(32);
const addReceipt = defineStatement<'write', { id: string; owner: string }, never>('write', 'test.receipt',
  `INSERT INTO observation_batches
    (receipt_id,project_id,principal_id,source,receipt_key,content_digest,artifact_ref,raw_bytes,state)
    VALUES($1,$2,$3,'otlp',$1,'test',$4,1,'indexed')`,
  receipt => [receipt.id, context.projectId, receipt.owner, JSON.stringify({ observedIp: receipt.id === 'receipt-a' ? '192.0.2.1' : '' })]);
const addLink = defineStatement<'write', string, never>('write', 'test.receipt-link',
  'INSERT INTO observation_trace_batches(project_id,trace_id,receipt_id) VALUES($1,$2,$3)',
  id => [context.projectId, traceId, id]);
const addMask = defineStatement<'write', string, never>('write', 'test.mask',
  'INSERT INTO observation_trace_deletions(project_id,trace_id,span_id) VALUES($1,$2,$3)',
  spanId => [context.projectId, traceId, spanId]);

type ProjectionRow = {
  generation: string;
  trace_id: string;
  epoch: string;
  project_revision: string;
  project_observed_ip: string | null;
  owners: [string, string, string | null][];
};

async function fixture(t: TestContext) {
  const directory = await mkdtemp(join(tmpdir(), 'trace-visibility-ut-'));
  const path = join(directory, 'trace.sqlite3');
  const plan = readSchemaPlan(resolve(__dirname, '../../../../packages/core/foundation/storage/schema/transactional/sqlite/upgrades'));
  await migrateSqlite(path, plan);
  const runner = createSqliteRunner(path, plan);
  t.after(async () => { await runner.close(); await rm(directory, { recursive: true, force: true }); });
  const rows = new Map<string, ProjectionRow>();
  const checkpoints = new Map<string, { epoch: string; ready: number }>();
  let checkpointFailure = false;
  let beforeWrite: (() => Promise<void>) | undefined;
  const client: ClickHouseHttp = {
    async execute(sql, args = {}, input = []) {
      if (sql.startsWith('INSERT INTO observation_trace_visibility FORMAT')) {
        await beforeWrite?.();
        for (const row of input as ProjectionRow[]) {
          const key = row.generation + ':' + row.trace_id;
          const old = rows.get(key);
          if (!old || BigInt(row.epoch) >= BigInt(old.epoch)) rows.set(key, row);
        }
      } else if (sql.startsWith('INSERT INTO observation_trace_visibility_checkpoints ')) {
        for (const row of input as { generation: string; epoch: string; ready: number }[]) {
          if (row.ready && checkpointFailure) throw new Error('test ClickHouse checkpoint unavailable');
          const old = checkpoints.get(row.generation);
          if (!old || BigInt(row.epoch) > BigInt(old.epoch) || (row.epoch === old.epoch && row.ready >= old.ready)) {
            checkpoints.set(row.generation, { epoch: row.epoch, ready: row.ready });
          }
        }
      } else if (sql.startsWith('SELECT toString(epoch) AS epoch,ready')) {
        const state = checkpoints.get(args.generation);
        return state ? JSON.stringify(state) : '';
      } else if (sql.startsWith('DELETE FROM observation_trace_visibility_checkpoints')) {
        checkpoints.delete(args.generation);
      } else if (sql.startsWith('DELETE FROM observation_trace_visibility')) {
        for (const key of rows.keys()) if (key.startsWith(args.generation + ':')) rows.delete(key);
      } else {
        throw new Error('Unexpected SQL in visibility projection test');
      }
      return '';
    },
  };
  for (const [owner, id] of [['alice', 'receipt-a'], ['bob', 'receipt-b']]) {
    await runner.transaction(context, async db => {
      await db.execute(addReceipt, { id, owner });
      await db.execute(addLink, id);
      await markTraceVisibilityDirty(db, context, [traceId]);
    });
  }
  return {
    create: () => createTraceVisibilityProjection(runner, client),
    mask: (spanId: string) => runner.transaction(context, async db => {
      await db.execute(addMask, spanId);
      await markTraceVisibilityDirty(db, context, [traceId]);
    }),
    rows,
    checkpoints,
    failCheckpoint: (flag: boolean) => { checkpointFailure = flag; },
    beforeWrite: (hook?: () => Promise<void>) => { beforeWrite = hook; },
  };
}

test('visibility gates reads until owner revisions and the latest checkpoint are synchronized', async t => {
  const data = await fixture(t);
  const projection = data.create();
  assert.equal(await projection.current(context), undefined);
  await projection.backfill(context);
  const baseline = await projection.current(context);
  assert.ok(baseline);
  await projection.backfill(context);
  assert.deepEqual(await projection.current(context), baseline);
  const row = data.rows.get(baseline.generation + ':' + traceId);
  assert.deepEqual(row?.owners, [
    ['alice', traceRevision(['receipt-a'], []), '192.0.2.1'],
    ['bob', traceRevision(['receipt-b'], []), null],
  ]);
  assert.equal(row?.project_revision, traceRevision(['receipt-a', 'receipt-b'], []));
  assert.equal(row?.project_observed_ip, '192.0.2.1');

  await data.mask('masked-span');
  assert.equal(await projection.current(context), undefined);
  assert.equal(await projection.isCurrent(context, baseline), false);
  data.failCheckpoint(true);
  await assert.rejects(projection.workOnce(context), /checkpoint unavailable/);
  assert.equal(await projection.current(context), undefined);

  data.failCheckpoint(false);
  const restarted = data.create();
  assert.equal(await restarted.workOnce(context), false);
  const repaired = await restarted.current(context);
  assert.ok(repaired);
  assert.equal(repaired.epoch, String(BigInt(baseline.epoch) + 1n));
  assert.equal(data.rows.get(baseline.generation + ':' + traceId)?.project_revision,
    traceRevision(['receipt-a', 'receipt-b'], ['masked-span']));
  data.checkpoints.set(repaired.generation, { epoch: String(BigInt(repaired.epoch) + 1n), ready: 1 });
  assert.equal(await restarted.current(context), undefined);
  data.checkpoints.set(repaired.generation, { epoch: repaired.epoch, ready: 0 });
  assert.equal(await restarted.current(context), undefined);
});

test('a missing or older analytical checkpoint requires a new generation', async t => {
  const data = await fixture(t);
  const projection = data.create();
  await projection.backfill(context);
  const baseline = await projection.current(context);
  assert.ok(baseline);

  data.checkpoints.delete(baseline.generation);
  assert.equal(await projection.workOnce(context), false);
  assert.equal(await projection.current(context), undefined);

  data.checkpoints.set(baseline.generation, { epoch: String(BigInt(baseline.epoch) - 1n), ready: 1 });
  assert.equal(await projection.workOnce(context), false);
  assert.equal(await projection.current(context), undefined);

  await projection.backfill(context);
  const rebuilt = await projection.current(context);
  assert.ok(rebuilt);
  assert.notEqual(rebuilt.generation, baseline.generation);
  assert.equal(data.checkpoints.has(baseline.generation), false);
});

test('late projection writes cannot resurrect a deleted trace or invalidate its new checkpoint', async t => {
  const data = await fixture(t);
  const projection = data.create();
  await projection.backfill(context);
  await data.mask('masked-span');

  const writing = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  data.beforeWrite(async () => { writing.resolve(); await release.promise; });
  const late = projection.workOnce(context);
  await writing.promise;
  data.beforeWrite();
  try {
    await data.mask('');
    await data.create().workOnce(context);
  } finally {
    release.resolve();
    await late;
  }
  const live = await projection.current(context);
  assert.ok(live);
  const row = data.rows.get(live.generation + ':' + traceId);
  assert.equal(row?.project_revision, '');
  assert.deepEqual(row?.owners, []);
  assert.equal(row?.epoch, live.epoch);
});
