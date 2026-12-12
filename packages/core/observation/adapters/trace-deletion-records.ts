import { notifyWork } from '../../foundation/storage/runtime/work-notifications';
import { randomUUID } from 'node:crypto';
import type { WorkspaceContext } from '../../foundation/common/context/call-context';
import type { ClickHouseHttp } from '../../foundation/storage/adapters/analytical/clickhouse/http';
import type { SummaryBasis, TraceSummaryProjection } from '../interfaces/internal/trace-summary-projection';
import { readSummaryInputs } from './trace-summary-versions';
import { markTraceVisibilityDirty } from './trace-visibility-projection';
import { registerAnalyticalOperations, registerTransactions } from '../../foundation/storage/runtime/operation-host';
import { defineStatement as sql } from '../../foundation/storage/runtime/statements';
import type { TransactionRunner, WriteSession } from '../../foundation/storage/interfaces/transactional/session';
import type { TraceDeletion, TraceDeletionRecords } from '../interfaces/internal/trace-deletion';
import { observationError } from '../validation/observation-errors';

type TraceIds = { projectId: string; traceIds: readonly string[] };
type TraceKey = { projectId: string; traceId: string };
type Position = TraceKey & { spanId: string };
const traces = (input: TraceIds) => [input.projectId, input.traceIds];
const trace = (input: TraceKey) => [input.projectId, input.traceId];
const position = (input: Position) => [...trace(input), input.spanId];
const reserve = sql<'write', TraceIds, never>('write', 'observation.deletion.guard-create',
  `INSERT INTO observation_trace_mutation_guards(project_id,trace_id)
     SELECT $1, value FROM unnest($2::varchar[]) value ORDER BY value ON CONFLICT DO NOTHING`, traces, {
    sql: `INSERT INTO observation_trace_mutation_guards(project_id,trace_id) SELECT $1, value
      FROM unnest($2::varchar[]) value
      ORDER BY value
      ON DUPLICATE KEY UPDATE trace_id=observation_trace_mutation_guards.trace_id`
  });
const lock = sql<'lock', TraceIds, never>('lock', 'observation.deletion.guard',
  'SELECT trace_id FROM observation_trace_mutation_guards WHERE project_id=$1 AND trace_id=ANY($2::varchar[]) ORDER BY trace_id', traces, {
    sql: `SELECT g.trace_id FROM JSON_TABLE($2,'$[*]' COLUMNS(id VARCHAR(32) PATH '$')) ids
      STRAIGHT_JOIN observation_trace_mutation_guards g FORCE INDEX (PRIMARY)
        ON g.project_id=$1 AND g.trace_id=ids.id COLLATE utf8mb4_nopad_bin
      ORDER BY g.trace_id`,
  });
const owners = sql<'read', TraceIds, { trace_id: string; principal_id: string; state: string }>('read', 'observation.deletion.owner',
  `SELECT DISTINCT t.trace_id,b.principal_id,b.state FROM observation_trace_batches t
    JOIN observation_batches b ON b.receipt_id=t.receipt_id WHERE t.project_id=$1 AND t.trace_id=ANY($2::varchar[])`, traces);
export const readTraceDeletions = sql<'read', TraceIds, { trace_id: string; span_id: string }>('read', 'observation.deletion.mask',
  'SELECT trace_id,span_id FROM observation_trace_deletions WHERE project_id=$1 AND trace_id=ANY($2::varchar[]) ORDER BY trace_id,span_id', traces);
export const receiptContainsDeleted = sql<'read', { projectId: string; receiptId: string }, { contains: boolean }>('read', 'observation.deletion.receipt',
  `SELECT EXISTS(SELECT 1 FROM observation_trace_batches t JOIN observation_trace_deletions d
    ON (d.project_id,d.trace_id)=(t.project_id,t.trace_id) WHERE t.project_id=$1 AND t.receipt_id=$2) AS contains`,
  input => [input.projectId, input.receiptId]);
const record = sql<'write', Position, never>('write', 'observation.deletion.record',
  'INSERT INTO observation_trace_deletions(project_id,trace_id,span_id) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING', position);
const deleteTags = sql<'write', TraceKey, never>('write', 'observation.deletion.tags',
  'DELETE FROM observation_trace_tag_targets WHERE project_id=$1 AND trace_id=$2', trace);
const deleteChildTags = sql<'write', Position, never>('write', 'observation.deletion.child-tags',
  'DELETE FROM observation_trace_tag_bindings WHERE project_id=$1 AND trace_id=$2 AND span_id=$3', position);
const deleteAnnotations = sql<'write', Position, never>('write', 'observation.deletion.annotations',
  `DELETE FROM observation_execution_annotations WHERE project_id=$1 AND ((($3::varchar='') AND (execution_id=$2 OR execution_id LIKE $2||':%'))
    OR ($3::varchar<>'' AND execution_id=$2||':'||$3))`, position);
type Claim = { trace_id: string; span_id: string };
const claim = sql<'write', { projectId: string; token: string }, Claim>('write', 'observation.deletion.claim',
  `WITH next AS (SELECT trace_id,span_id FROM observation_trace_deletions WHERE project_id=$1 AND purged_at IS NULL
    AND (lease_until IS NULL OR lease_until<clock_timestamp()) ORDER BY removed_at,trace_id,span_id LIMIT 1 FOR UPDATE SKIP LOCKED)
    UPDATE observation_trace_deletions d SET purge_token=$2,lease_until=clock_timestamp()+interval '30 seconds'
      FROM next WHERE d.project_id=$1 AND (d.trace_id,d.span_id)=(next.trace_id,next.span_id) RETURNING d.trace_id,d.span_id`,
  input => [input.projectId, input.token]);
const complete = sql<'write', Position & { token: string }, never>('write', 'observation.deletion.complete',
  `UPDATE observation_trace_deletions SET purged_at=clock_timestamp(),purge_token=NULL,lease_until=NULL
    WHERE project_id=$1 AND trace_id=$2 AND span_id=$3 AND purge_token=$4`, input => [...position(input), input.token]);

export async function lockTraceMutations(session: WriteSession, input: TraceIds) {
  await session.execute(reserve, input);
  await session.lockRows(lock, input, 'exclusive');
}

export function createObservationDeletionRecords(runner: TransactionRunner<WorkspaceContext>, analytical: ClickHouseHttp,
  summaries?: Pick<TraceSummaryProjection, 'prepare' | 'purgeSuperseded'>): TraceDeletionRecords {
  const operations = registerTransactions(runner, 'workspace', 'observation.deletion');
  const analytics = registerAnalyticalOperations('workspace', 'observation.deletion');
  const markDeleted = operations.transaction('record-deletions', async (session, context, entries: readonly TraceDeletion[], basis?: SummaryBasis) => {
    const traceIds = entries.map(item => item.traceId).sort();
    const scope = { projectId: context.projectId, traceIds };
    await lockTraceMutations(session, scope);
    const receipts = await session.query(owners, scope);
    if (traceIds.some(id => !receipts.some(receipt => receipt.trace_id === id))) {
      throw observationError('OBSERVATION_RECORD_NOT_FOUND', 'not-found', 'Indexed execution not found.');
    }
    if (receipts.some(receipt => receipt.principal_id !== context.principalId)) {
      throw observationError('OBSERVATION_DELETE_FORBIDDEN', 'forbidden', 'Every selected Trace must belong to the caller.');
    }
    if (receipts.some(receipt => receipt.state === 'accepted')) {
      throw observationError('OBSERVATION_DELETE_INDEXING', 'conflict', 'Wait until the selected Trace finishes indexing before deleting it.', true);
    }
    if (basis && (await readSummaryInputs(session, { ...scope, traceIds: basis.traceIds })).signature !== basis.signature) {
      throw observationError('OBSERVATION_DELETE_INDEXING', 'conflict', 'Trace 已更新，请刷新后再删除。', true);
    }
    for (const item of entries) {
      const key = { projectId: context.projectId, traceId: item.traceId };
      const positions = (item.spanIds ?? ['']).map(spanId => ({ ...key, spanId }));
      await session.executeMany(record, positions);
      await session.executeMany(deleteAnnotations, positions);
      if (!item.spanIds) await session.execute(deleteTags, key);
      else await session.executeMany(deleteChildTags, positions);
    }
    if (entries.length) {
      await markTraceVisibilityDirty(session, context, traceIds);
      await notifyWork(session, 'trace-deletion');
    }
  });
  const claimPurge = operations.transaction('claim-purge', async (session, context, token: string) => {
    const [row] = (await session.execute(claim, { projectId: context.projectId, token })).rows;
    return row && { traceId: row.trace_id, spanId: row.span_id };
  });
  const purgeSpans = analytics.remove('purge-spans', async (context, target: Omit<Position, 'projectId'>) => {
    await analytical.execute(`DELETE FROM observation_spans WHERE project_id={project:String} AND trace_id={trace:String}
      AND ({span:String}='' OR span_id={span:String}) SETTINGS lightweight_deletes_sync=1`,
    { project: context.projectId, trace: target.traceId, span: target.spanId });
  });
  const finishPurge = operations.transaction('finish-purge', async (session, context, target: Omit<Position, 'projectId'>, token: string) => {
    await session.execute(complete, { projectId: context.projectId, ...target, token });
  });

  return {
    async remove(context: WorkspaceContext, entries: readonly TraceDeletion[]) {
      if (entries.length > 2000) throw observationError('OBSERVATION_DELETE_LIMIT', 'payload-too-large', 'Select no more than 2000 Traces.');
      const partial = entries.filter(entry => entry.spanIds?.length);
      const basis = partial.length && summaries
        ? await summaries.prepare(context, partial.map(entry => entry.traceId), undefined, partial.flatMap(entry =>
          entry.spanIds!.map(span_id => ({ trace_id: entry.traceId, span_id }))))
        : undefined;
      await markDeleted(context, entries, basis);
    },
    async workOnce(context: WorkspaceContext) {
      const token = randomUUID();
      const target = await claimPurge(context, token);
      if (!target) return false;
      await purgeSpans(context, target);
      await summaries?.purgeSuperseded(context, target.traceId);
      await finishPurge(context, target, token);
      return true;
    },
  };
}
