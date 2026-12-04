import { randomUUID } from 'node:crypto';
import type { WorkspaceContext } from '../../foundation/common/context/call-context';
import type { ClickHouseHttp } from '../../foundation/storage/adapters/analytical/clickhouse/http';
import type { ReadSession, TransactionRunner, WriteSession } from '../../foundation/storage/interfaces/transactional/session';
import { registerAnalyticalOperations, registerTransactions } from '../../foundation/storage/runtime/operation-host';
import { defineStatement as sql } from '../../foundation/storage/runtime/statements';
import { notifyWork } from '../../foundation/storage/runtime/work-notifications';
import { traceRevision } from '../application/trace-revision';
import type { TraceVisibilityCheckpoint, TraceVisibilityReader } from '../application/trace-visibility';

const batchSize = 64;
type Project = { projectId: string };
type TraceIds = Project & { traceIds: readonly string[] };
type ProjectState = TraceVisibilityCheckpoint & { ready: boolean };
type Pending = { trace_id: string; epoch: string };
type Receipt = { trace_id: string; receipt_id: string; principal_id: string; observed_ip: string | null };
type Mask = { trace_id: string; span_id: string };
type VisibilityRow = {
  project_id: string;
  generation: string;
  trace_id: string;
  epoch: string;
  project_revision: string;
  project_observed_ip: string | null;
  owners: [string, string, string | null][];
};
type CheckpointKey = Project & TraceVisibilityCheckpoint;
const project = (key: Project) => [key.projectId];
const traces = (key: TraceIds) => [key.projectId, key.traceIds];
const checkpoint = (key: CheckpointKey) => [key.projectId, key.generation, key.epoch];
const stateQuery = `SELECT generation, CAST(epoch AS varchar(32)) AS epoch`;
const projectTable = 'FROM observation_trace_visibility_projects WHERE project_id=$1';
const insertProject = sql<'write', Project & { generation: string }, never>('write', 'observation.visibility.insert-project',
  `INSERT INTO observation_trace_visibility_projects(project_id,generation,epoch,ready) VALUES($1,$2,0,FALSE)
  ON CONFLICT(project_id) DO NOTHING`, key => [key.projectId, key.generation]);
const advanceProject = sql<'write', Project, { epoch: string }>('write', 'observation.visibility.advance-project',
  `UPDATE observation_trace_visibility_projects SET epoch=epoch+1 WHERE project_id=$1
   RETURNING CAST(epoch AS varchar(32)) AS epoch`, project);
const projectState = sql<'read', Project, ProjectState>('read', 'observation.visibility.project', `${stateQuery}, ready ${projectTable}`, project);
const lockProject = sql<'lock', Project, ProjectState>('lock', 'observation.visibility.lock-project', `${stateQuery}, ready ${projectTable}`, project);
const readyProject = sql<'read', Project, TraceVisibilityCheckpoint>('read', 'observation.visibility.ready-project',
  `${stateQuery} ${projectTable} AND ready AND NOT EXISTS (
    SELECT 1 FROM observation_trace_visibility_pending WHERE project_id=$1)`, project);
const queueTraces = sql<'write', TraceIds & { epoch: string }, never>('write', 'observation.visibility.queue-traces',
  `INSERT INTO observation_trace_visibility_pending(project_id,trace_id,epoch)
  SELECT $1,value,CAST($3 AS bigint) FROM unnest($2::varchar[]) value WHERE TRUE
  ON CONFLICT(project_id,trace_id) DO UPDATE SET epoch=excluded.epoch`,
  key => [key.projectId, key.traceIds, key.epoch]);
const getPending = sql<'read', Project, Pending>('read', 'observation.visibility.pending',
  `SELECT trace_id,CAST(epoch AS varchar(32)) AS epoch FROM observation_trace_visibility_pending
   WHERE project_id=$1 ORDER BY epoch,trace_id LIMIT ${batchSize}`, project);
const ackTraces = sql<'write', TraceIds & { epoch: string }, never>('write', 'observation.visibility.ack-traces',
  `DELETE FROM observation_trace_visibility_pending
   WHERE project_id=$1 AND trace_id=ANY($2::varchar[]) AND epoch<=CAST($3 AS bigint)`,
  key => [key.projectId, key.traceIds, key.epoch]);
const startProjectBackfill = sql<'write', Project & { generation: string }, never>('write', 'observation.visibility.begin-backfill',
  'UPDATE observation_trace_visibility_projects SET generation=$2,epoch=epoch+1,ready=FALSE WHERE project_id=$1',
  key => [key.projectId, key.generation]);
const clearBackfilled = sql<'write', CheckpointKey, never>('write', 'observation.visibility.clear-backfilled',
  'DELETE FROM observation_trace_visibility_pending WHERE project_id=$1 AND epoch<=CAST($2 AS bigint)',
  key => [key.projectId, key.epoch]);
const finishProjectBackfill = sql<'write', Project & { generation: string }, never>('write', 'observation.visibility.finish-backfill',
  'UPDATE observation_trace_visibility_projects SET ready=TRUE WHERE project_id=$1 AND generation=$2',
  key => [key.projectId, key.generation]);
const tracePage = sql<'read', Project & { after: string }, { trace_id: string }>('read', 'observation.visibility.trace-page',
  `SELECT DISTINCT trace_id FROM observation_trace_batches WHERE project_id=$1 AND trace_id>$2
   ORDER BY trace_id LIMIT ${batchSize}`, key => [key.projectId, key.after]);
const receiptsForTraces = sql<'read', TraceIds, Receipt>('read', 'observation.visibility.indexed-receipts',
  `SELECT t.trace_id,t.receipt_id,b.principal_id,b.artifact_ref::json->>'observedIp' AS observed_ip
   FROM observation_trace_batches t JOIN observation_batches b ON (b.project_id,b.receipt_id)=(t.project_id,t.receipt_id)
   WHERE t.project_id=$1 AND t.trace_id=ANY($2::varchar[]) AND b.state='indexed'
   ORDER BY t.trace_id,b.sequence_id`, traces);
const masksForTraces = sql<'read', TraceIds, Mask>('read', 'observation.visibility.trace-masks',
  `SELECT trace_id,span_id FROM observation_trace_deletions WHERE project_id=$1 AND trace_id=ANY($2::varchar[])`, traces);

export async function markTraceVisibilityDirty(session: WriteSession, context: WorkspaceContext, traceIds: readonly string[]) {
  if (!traceIds.length) return;
  let [state] = (await session.execute(advanceProject, context)).rows;
  if (!state) {
    await session.execute(insertProject, { ...context, generation: randomUUID() });
    [state] = (await session.execute(advanceProject, context)).rows;
  }
  await session.execute(queueTraces, { ...context, traceIds: [...new Set(traceIds)], epoch: state.epoch });
  await notifyWork(session, 'trace-visibility');
}

function groupByTrace<T extends { trace_id: string }>(items: readonly T[]) {
  const groups = new Map<string, T[]>();
  for (const item of items) {
    const group = groups.get(item.trace_id);
    if (group) group.push(item);
    else groups.set(item.trace_id, [item]);
  }
  return groups;
}

async function snapshotVisibility(session: ReadSession, context: WorkspaceContext, generation: string, entries: readonly Pending[]) {
  const key = { ...context, traceIds: entries.map(entry => entry.trace_id) };
  const receipts = groupByTrace(await session.query(receiptsForTraces, key));
  const masks = groupByTrace(await session.query(masksForTraces, key));
  return entries.map(({ trace_id, epoch }): VisibilityRow => {
    const deletedSpans = (masks.get(trace_id) ?? []).map(mask => mask.span_id);
    const indexed = deletedSpans.includes('') ? [] : receipts.get(trace_id) ?? [];
    const byOwner = new Map<string, Receipt[]>();
    for (const receipt of indexed) {
      const own = byOwner.get(receipt.principal_id);
      if (own) own.push(receipt);
      else byOwner.set(receipt.principal_id, [receipt]);
    }
    const revisionFor = (rows: readonly Receipt[]) =>
      rows.length ? traceRevision(rows.map(row => row.receipt_id), deletedSpans) : '';
    const ipFor = (rows: readonly Receipt[]) => rows.find(row => row.observed_ip)?.observed_ip ?? null;
    return {
      project_id: context.projectId,
      generation,
      trace_id,
      epoch,
      project_revision: revisionFor(indexed),
      project_observed_ip: ipFor(indexed),
      owners: [...byOwner].map(([owner, rows]) => [owner, revisionFor(rows), ipFor(rows)]),
    };
  });
}

export function createTraceVisibilityProjection(runner: TransactionRunner<WorkspaceContext>, client: ClickHouseHttp):
  TraceVisibilityReader & {
    workOnce(context: WorkspaceContext): Promise<boolean>;
    backfill(context: WorkspaceContext): Promise<void>;
  } {
  const tx = registerTransactions(runner, 'workspace', 'observation.visibility');
  const analytics = registerAnalyticalOperations('workspace', 'observation.visibility');

  const active = tx.snapshot('ready-checkpoint', async (session, context) => (await session.query(readyProject, context))[0]);
  const pending = tx.snapshot('pending-snapshot', async (session, context) => {
    const [state] = await session.query(projectState, context);
    if (!state?.ready) return;
    const entries = await session.query(getPending, context);
    const rows = entries.length ? await snapshotVisibility(session, context, state.generation, entries) : [];
    return { state, entries, rows };
  });
  const acknowledge = tx.transaction('acknowledge', async (session, context, snapshot: TraceVisibilityCheckpoint, entries: readonly Pending[]) => {
    const [state] = await session.lockRows(lockProject, context, 'exclusive');
    if (state?.generation !== snapshot.generation || !state.ready) return;
    await session.execute(ackTraces, { projectId: context.projectId, traceIds: entries.map(entry => entry.trace_id), epoch: snapshot.epoch });
    return (await session.query(readyProject, context))[0];
  });
  const begin = tx.transaction('begin-backfill', async (session, context) => {
    const generation = randomUUID();
    await session.execute(insertProject, { ...context, generation });
    const [previous] = await session.lockRows(lockProject, context, 'exclusive');
    await session.execute(startProjectBackfill, { ...context, generation });
    const [state] = await session.query(projectState, context);
    return { state, previous: previous.generation === generation ? undefined : previous.generation };
  });
  const page = tx.snapshot('backfill-page', async (session, context, state: TraceVisibilityCheckpoint, after: string) => {
    const ids = await session.query(tracePage, { ...context, after });
    return ids.length ? snapshotVisibility(session, context, state.generation,
      ids.map(id => ({ ...id, epoch: state.epoch }))) : [];
  });
  const finish = tx.transaction('finish-backfill', async (session, context, state: TraceVisibilityCheckpoint) => {
    const [actual] = await session.lockRows(lockProject, context, 'exclusive');
    if (actual?.generation !== state.generation) throw new Error('Trace visibility backfill was superseded');
    await session.execute(clearBackfilled, { ...context, ...state });
    await session.execute(finishProjectBackfill, { ...context, ...state });
  });
  const writeRows = analytics.append('write-rows', async (_context, rows: readonly VisibilityRow[]) => {
    await client.execute('INSERT INTO observation_trace_visibility FORMAT JSONEachRow', {}, rows);
  });
  const readCheckpoint = analytics.query('read-checkpoint', async (context, generation: string) => {
    const result = (await client.execute(
      `SELECT toString(epoch) AS epoch,ready FROM observation_trace_visibility_checkpoints FINAL
       WHERE project_id={project:String} AND generation={generation:String} FORMAT JSONEachRow`,
      { project: context.projectId, generation })).trim();
    return result ? JSON.parse(result) as { epoch: string; ready: number } : undefined;
  });
  const writeCheckpoint = analytics.append('write-checkpoint', async (context, state: TraceVisibilityCheckpoint, ready: boolean) => {
    await client.execute('INSERT INTO observation_trace_visibility_checkpoints FORMAT JSONEachRow', {}, [
      { project_id: context.projectId, generation: state.generation, epoch: state.epoch, ready: Number(ready) },
    ]);
  });
  const discardGeneration = analytics.remove('discard-generation', async (context, generation: string) => {
    const params = { project: context.projectId, generation };
    await client.execute(`DELETE FROM observation_trace_visibility_checkpoints
      WHERE project_id={project:String} AND generation={generation:String} SETTINGS lightweight_deletes_sync=1`, params);
    await client.execute(`DELETE FROM observation_trace_visibility
      WHERE project_id={project:String} AND generation={generation:String} SETTINGS lightweight_deletes_sync=1`, params);
  });

  async function ensureCheckpoint(context: WorkspaceContext, state: TraceVisibilityCheckpoint) {
    const stored = await readCheckpoint(context, state.generation);
    if (stored?.epoch === state.epoch && !stored.ready) {
      await writeCheckpoint(context, state, true);
    }
  }

  async function current(context: WorkspaceContext) {
    const state = await active(context);
    if (!state) return;
    const stored = await readCheckpoint(context, state.generation);
    if (stored?.ready && stored.epoch === state.epoch) return state;
  }

  return {
    current,
    async isCurrent(context, expected) {
      const state = await active(context);
      return state?.generation === expected.generation && state.epoch === expected.epoch;
    },
    async workOnce(context) {
      const snapshot = await pending(context);
      if (!snapshot) return false;
      if (!snapshot.rows.length) {
        // A crash can occur after the last transactional acknowledgement, before the ClickHouse checkpoint.
        await ensureCheckpoint(context, snapshot.state);
        return false;
      }
      // Invalidate the previous analytical checkpoint before any newer rows can be read.
      await writeCheckpoint(context, snapshot.state, false);
      await writeRows(context, snapshot.rows);
      const ready = await acknowledge(context, snapshot.state, snapshot.entries);
      if (ready) await ensureCheckpoint(context, ready);
      return true;
    },
    async backfill(context) {
      if (await current(context)) return;
      const { state, previous } = await begin(context);
      let after = '';
      for (;;) {
        const rows = await page(context, state, after);
        if (!rows.length) break;
        await writeRows(context, rows);
        after = rows[rows.length - 1].trace_id;
      }
      await writeCheckpoint(context, state, true);
      await finish(context, state);
      if (previous) await discardGeneration(context, previous);
    },
  };
}
