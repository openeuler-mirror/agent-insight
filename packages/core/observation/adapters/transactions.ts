import { ApplicationError } from '../../foundation/common/errors/runtime';
import type { WorkspaceContext } from '../../foundation/common/context/call-context';
import type { TransactionalStore } from '../../foundation/storage';
import { defineStatement as statement } from '../../foundation/storage/adapters/transactional/postgresql/session';
import type { OperationArgs, OperationResult } from '../../foundation/storage/storage-interfaces/operations';
import type { TransactionHandlers, TransactionRunner } from '../../foundation/storage/storage-interfaces/transaction-session';
import type { AcceptedBatch, BatchRow, ObservationOperations as Catalog } from '../application/storage-operations';
import type { TraceEvidence } from '../trace-service';

type QueryInput<K extends keyof Catalog> = Catalog[K]['input'] & { projectId: string };

const insertBatch = statement<'write', QueryInput<'observation.accept'> & { principalId: string }, BatchRow>(
  'write', 'observation.insert-batch', `INSERT INTO observation_batches
    (receipt_id, project_id, principal_id, source, receipt_key, content_digest, artifact_ref, raw_bytes)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *`,
  input => [input.receiptId,input.projectId,input.principalId,input.source,input.key,input.raw.digest.slice(7),JSON.stringify(input.raw),input.raw.sizeBytes],
);
const linkBatch = statement<'write', { projectId: string; batch: AcceptedBatch }, never>(
  'write', 'observation.link-batch', `INSERT INTO observation_trace_batches (project_id, trace_id, receipt_id)
    SELECT $1, unnest($2::varchar[]), $3`, input => [input.projectId,input.batch.traceIds,input.batch.receiptId],
);
const findKey = statement<'read', QueryInput<'observation.accept'> & { principalId: string }, BatchRow>(
  'read', 'observation.find-key', `SELECT * FROM observation_batches WHERE project_id=$1 AND principal_id=$2 AND source=$3 AND receipt_key=$4`,
  input => [input.projectId,input.principalId,input.source,input.key],
);
const receipt = statement<'read', QueryInput<'observation.receipt'>, BatchRow>(
  'read', 'observation.receipt', 'SELECT * FROM observation_batches WHERE project_id=$1 AND receipt_id=$2', input => [input.projectId,input.id],
);
const traceBatches = statement<'read', QueryInput<'observation.trace-batches'>, { receipt_id: string; state: BatchRow['state'] }>(
  'read', 'observation.trace-batches', `SELECT b.receipt_id, b.state FROM observation_trace_batches t
    JOIN observation_batches b ON (b.project_id,b.receipt_id)=(t.project_id,t.receipt_id)
    WHERE t.project_id=$1 AND t.trace_id=$2 ORDER BY b.sequence_id`, input => [input.projectId,input.traceId],
);
const listTraces = statement<'read', QueryInput<'observation.list'>, { trace_id: string; receipt_id: string }>(
  'read', 'observation.list', `WITH indexed_traces AS (
    SELECT DISTINCT t.trace_id FROM observation_trace_batches t JOIN observation_batches b ON b.receipt_id=t.receipt_id
    WHERE t.project_id=$1 AND t.trace_id>$2 AND b.state='indexed' ORDER BY t.trace_id LIMIT $3)
    SELECT t.trace_id,t.receipt_id FROM indexed_traces i JOIN observation_trace_batches t ON t.trace_id=i.trace_id
    JOIN observation_batches b ON b.receipt_id=t.receipt_id WHERE t.project_id=$1 AND b.state='indexed'
    ORDER BY t.trace_id,b.sequence_id`, input => [input.projectId,input.after,input.limit],
);
const eligible = "project_id=$1 AND state='accepted' AND retry_after<=clock_timestamp() AND (lease_until IS NULL OR lease_until<=clock_timestamp())";
const claim = statement<'write', QueryInput<'observation.claim'>, BatchRow>(
  'write', 'observation.claim', `UPDATE observation_batches SET lease_token=$2, attempts=attempts+1,
    lease_until=clock_timestamp()+($3::integer*interval '1 millisecond')
    WHERE receipt_id=(SELECT receipt_id FROM observation_batches WHERE ${eligible} ORDER BY sequence_id LIMIT 1) AND ${eligible}
    RETURNING *`, input => [input.projectId,input.token,input.leaseMs],
);
const active = "project_id=$1 AND receipt_id=$2 AND lease_token=$3 AND state='accepted' AND lease_until>clock_timestamp()";
const renew = statement<'write', QueryInput<'observation.renew'>, never>(
  'write', 'observation.renew', `UPDATE observation_batches SET lease_until=clock_timestamp()+($4::integer*interval '1 millisecond')
    WHERE ${active}`, input => [input.projectId,input.id,input.token,input.leaseMs],
);
const finish = statement<'write', QueryInput<'observation.finish'>, never>(
  'write', 'observation.finish', `UPDATE observation_batches SET state=$4, error_id=$5, lease_token=NULL, lease_until=NULL,
    retry_after=clock_timestamp()+($6::integer*interval '1 millisecond') WHERE ${active}`, input => [
    input.projectId,input.id,input.token,input.errorId ? (input.retryMs === undefined ? 'failed' : 'accepted') : 'indexed',
    input.errorId ?? null,input.retryMs ?? 0,
  ],
);
type SnapshotScope = { projectId: string; principalId: string; key: string };
const findSnapshot = statement<'read', SnapshotScope, { evidence: string }>(
  'read', 'observation.find-snapshot', `SELECT evidence FROM observation_trace_snapshots
    WHERE project_id=$1 AND principal_id=$2 AND operation_key=$3`,
  input => [input.projectId, input.principalId, input.key],
);
const saveSnapshot = statement<'write', SnapshotScope & { evidence: TraceEvidence }, never>(
  'write', 'observation.save-snapshot', `INSERT INTO observation_trace_snapshots
    (project_id, principal_id, operation_key, evidence) VALUES ($1,$2,$3,$4)`,
  input => [input.projectId, input.principalId, input.key, JSON.stringify(input.evidence)],
);

const guards = [{ resource: 'observation_batches', keyFields: ['project_id', 'receipt_id'], strategy: 'conditional-write' }] as const;
const handlers: TransactionHandlers<Catalog> = {
  'observation.accept': {
    guards: [{ resource: 'observation_batches', keyFields: ['project_id','principal_id','source','receipt_key'], strategy: 'unique-key' }],
    async run(context, session, input) {
      const inserted = await session.execute(insertBatch, { ...input, projectId: context.projectId, principalId: context.principalId });
      await session.execute(linkBatch, { projectId: context.projectId, batch: input });
      return inserted.rows[0];
    },
  },
  'observation.claim': { guards, async run(context, session, input) {
    return (await session.execute(claim, { ...input, projectId: context.projectId })).rows[0];
  } },
  'observation.renew': { guards, async run(context, session, input) {
    return (await session.execute(renew, { ...input, projectId: context.projectId })).affectedRows === 1;
  } },
  'observation.finish': { guards, async run(context, session, input) {
    return (await session.execute(finish, { ...input, projectId: context.projectId })).affectedRows === 1;
  } },
  'observation.snapshot-save': {
    guards: [{ resource: 'observation_trace_snapshots', keyFields: ['project_id', 'principal_id', 'operation_key'], strategy: 'unique-key' }],
    async run(context, session, input) {
      await session.execute(saveSnapshot, { ...input, projectId: context.projectId, principalId: context.principalId });
      return input.evidence;
    },
  },
};

export function createObservationTransactions(runner: TransactionRunner<WorkspaceContext>, projectId: string): TransactionalStore<Catalog> {
  function authorize(context: WorkspaceContext) {
    if (context.projectId !== projectId || context.workspaceId !== projectId) throw new ApplicationError({
      code: 'PROJECT_FORBIDDEN', category: 'forbidden', safeMessage: '没有该项目的访问权限。', retryable: false,
    });
  }

  async function snapshot(context: WorkspaceContext, key: string) {
    return runner.read(context, async session => {
      const [row] = await session.query(findSnapshot, { projectId, principalId: context.principalId, key });
      return row ? JSON.parse(row.evidence) as TraceEvidence : undefined;
    });
  }

  return {
    async read<A extends OperationArgs<Catalog, 'snapshot'>>(...args: A) {
      const [operation, context, input] = args;
      authorize(context);
      if (operation === 'observation.snapshot-get') return snapshot(context, input.key) as Promise<OperationResult<Catalog,A>>;
      return runner.read(context, async session => {
        switch (operation) {
          case 'observation.receipt': return (await session.query(receipt, { ...input, projectId })).at(0);
          case 'observation.trace-batches': return session.query(traceBatches, { ...input, projectId });
          case 'observation.list': return session.query(listTraces, { ...input, projectId });
        }
      }) as Promise<OperationResult<Catalog,A>>;
    },
    async transaction<A extends OperationArgs<Catalog, 'transaction'>>(...args: A) {
      const [operation, context, input] = args;
      authorize(context);
      return runner.transaction(context, async session => {
        switch (operation) {
          case 'observation.accept': return handlers[operation].run(context,session,input);
          case 'observation.claim': return handlers[operation].run(context,session,input);
          case 'observation.renew': return handlers[operation].run(context,session,input);
          case 'observation.finish': return handlers[operation].run(context,session,input);
          case 'observation.snapshot-save': return handlers[operation].run(context,session,input);
        }
      }).catch(async (error: unknown) => {
        if ((error as { code?: string }).code !== '23505') throw error;
        if (operation === 'observation.snapshot-save') {
          const previous = await snapshot(context, input.key);
          if (!previous) throw error;
          return previous;
        }
        if (operation !== 'observation.accept') throw error;
        const previous = await runner.read(context, async session =>
          (await session.query(findKey, { ...input, projectId, principalId: context.principalId }))[0]);
        if (!previous) throw error;
        if (previous.content_digest !== input.raw.digest.slice(7)) throw new ApplicationError({
          code: 'TRACE_RECEIPT_CONFLICT', category: 'conflict', retryable: false, safeMessage: '该上报编号已用于另一份数据。',
        });
        return previous;
      }) as Promise<OperationResult<Catalog,A>>;
    },
  };
}
