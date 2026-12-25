import { ApplicationError } from '../../foundation/common/errors/runtime';
import type { WorkspaceContext } from '../../foundation/common/context/call-context';
import type { TransactionalStore } from '../../foundation/storage';
import { notifyWork } from '../../foundation/storage/runtime/work-notifications';
import { createTransactionalStore } from '../../foundation/storage/runtime/operation-host';
import type { StorageOperationRegistry } from '../../foundation/storage/interfaces/operation-registry';
import { defineStatement as statement } from '../../foundation/storage/runtime/statements';
import { hasStorageUniqueConflict } from '../../foundation/storage/runtime/transaction-failure';
import type { OperationArgs, OperationResult, StorageOperation } from '../../foundation/storage/interfaces/operations';
import type { ReadSession, TransactionHandlers, TransactionRunner } from '../../foundation/storage/interfaces/transactional/session';
import type { AcceptedBatch, BatchRow, SkillSnapshot, ObservationOperations as Catalog, ResolveTraceReadPrincipal } from '../interfaces/internal/storage-operations';
import type { TraceEvidence } from '../interfaces/trace-service';
import { lockTraceMutations, readTraceDeletions, receiptContainsDeleted } from './trace-deletion-records';
import { readSummaryInputs } from './trace-summary-versions';
import { markTraceVisibilityDirty } from './trace-visibility-projection';

type QueryInput<K extends keyof Catalog> = Catalog[K]['input'] & { projectId: string };
type TraceReadScope = { readonly principalId?: string };
type PersistenceOperations = Catalog & {
  'observation.find-duplicate-batch': StorageOperation<'snapshot', 'workspace', AcceptedBatch, BatchRow | undefined>;
};
type SnapshotEvidence = TraceEvidence & { readonly receiptOwner?: string };

const priorSkillReceipts = statement<'read', { projectId: string; principalId: string; traceIds: string[] }, { artifact_ref: string }>(
  'read', 'observation.prior-skill-receipts', `SELECT b.artifact_ref FROM (
      SELECT DISTINCT receipt_id FROM observation_trace_batches WHERE project_id=$1 AND trace_id=ANY($2::varchar[])
    ) AS t JOIN observation_batches b ON b.receipt_id=t.receipt_id
    WHERE b.project_id=$1 AND b.principal_id=$3 AND b.source='otlp' AND b.artifact_ref LIKE '%"spanKey":%'
    ORDER BY b.sequence_id`,
  input => [input.projectId, input.traceIds, input.principalId],
);

async function pinSkillCalls(session: ReadSession, context: WorkspaceContext, batch: AcceptedBatch) {
  const calls = batch.skillCalls;
  if (!calls?.length) return batch.raw;
  const traceIds = [...new Set(calls.map(call => call.traceId))];
  const history = await session.query(priorSkillReceipts, { projectId: context.projectId, principalId: context.principalId, traceIds });
  const active = new Map(batch.raw.skillBindings?.map(binding => [binding.name, binding]));
  const exact = new Map(calls.map(call => [call.spanKey, call.callKey]));
  const pending = new Set(exact.values());
  const previous = new Map<string, SkillSnapshot>();
  for (const row of history) {
    const raw = JSON.parse(row.artifact_ref) as AcceptedBatch['raw'];
    for (const binding of raw.skillBindings ?? []) {
      const key = (binding.spanKey && exact.get(binding.spanKey)) ?? binding.callKey;
      if (key && pending.delete(key)) previous.set(key, binding);
    }
    if (!pending.size) break;
  }
  const skillBindings = calls.map(({ spanKey, callKey, name }): SkillSnapshot => {
    // A later registration cannot establish which version ran before the first receipt.
    const binding = previous.get(callKey) ?? active.get(name);
    if (binding) return { ...binding, spanKey, callKey };
    // A successful lookup with no active version returns an empty list.
    return { name, spanKey, callKey, unbound: true, reason: batch.raw.skillBindings ? 'no_active_version' : 'lookup_failed' };
  });
  return { ...batch.raw, skillBindings };
}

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
const receipt = statement<'read', QueryInput<'observation.receipt'> & TraceReadScope, BatchRow>(
  'read', 'observation.receipt', `SELECT * FROM observation_batches WHERE project_id=$1 AND receipt_id=$2
    AND ($3::varchar IS NULL OR principal_id=$3)`, input => [input.projectId,input.id,input.principalId ?? null],
);
const traceBatches = statement<'read', QueryInput<'observation.trace-batches'> & TraceReadScope, { receipt_id: string; principal_id: string; state: BatchRow['state'] }>(
  'read', 'observation.trace-batches', `SELECT b.receipt_id, b.principal_id, b.state FROM observation_trace_batches t
    JOIN observation_batches b ON (b.project_id,b.receipt_id)=(t.project_id,t.receipt_id)
    WHERE t.project_id=$1 AND t.trace_id=$2 AND ($3::varchar IS NULL OR b.principal_id=$3)
      AND NOT EXISTS (SELECT 1 FROM observation_trace_deletions d
        WHERE d.project_id=t.project_id AND d.trace_id=t.trace_id AND d.span_id='')
    ORDER BY b.sequence_id`, input => [input.projectId,input.traceId,input.principalId ?? null],
);
const relatedLogTraceBatches = statement<'read', QueryInput<'observation.related-log-trace-batches'>, { trace_id: string; receipt_id: string }>(
  'read', 'observation.related-log-trace-batches', `SELECT t.trace_id,b.receipt_id FROM observation_trace_batches t
    JOIN observation_batches b ON (b.project_id,b.receipt_id)=(t.project_id,t.receipt_id)
    WHERE t.project_id=$1 AND t.trace_id=ANY($2::varchar[]) AND b.principal_id=$3 AND b.state='indexed'
      AND NOT EXISTS (SELECT 1 FROM observation_trace_deletions d
        WHERE d.project_id=t.project_id AND d.trace_id=t.trace_id AND d.span_id='')
    ORDER BY t.trace_id,b.sequence_id`, input => [input.projectId,input.traceIds,input.expectedOwner],
);
const listTraces = statement<'read', QueryInput<'observation.list'>, { trace_id: string; receipt_id: string }>(
  'read', 'observation.list', `WITH indexed_traces AS (
    SELECT DISTINCT t.trace_id FROM observation_trace_batches t JOIN observation_batches b ON (b.project_id,b.receipt_id)=(t.project_id,t.receipt_id)
    WHERE t.project_id=$1 AND t.trace_id>$2 AND b.state='indexed' AND ($4::varchar IS NULL OR b.principal_id=$4)
      AND ($5::integer=0 OR NOT EXISTS (
        SELECT 1 FROM observation_trace_batches pending
        JOIN observation_batches batch ON (batch.project_id,batch.receipt_id)=(pending.project_id,pending.receipt_id)
        WHERE pending.project_id=t.project_id AND pending.trace_id=t.trace_id AND batch.state<>'indexed'
          AND ($4::varchar IS NULL OR batch.principal_id=$4)
      ))
      AND NOT EXISTS (SELECT 1 FROM observation_trace_deletions d WHERE d.project_id=t.project_id AND d.trace_id=t.trace_id AND d.span_id='')
    ORDER BY t.trace_id LIMIT $3)
    SELECT t.trace_id,t.receipt_id FROM indexed_traces i JOIN observation_trace_batches t ON t.project_id=$1 AND t.trace_id=i.trace_id
    JOIN observation_batches b ON (b.project_id,b.receipt_id)=(t.project_id,t.receipt_id) WHERE t.project_id=$1 AND b.state='indexed'
    AND ($4::varchar IS NULL OR b.principal_id=$4)
    ORDER BY t.trace_id,b.sequence_id`,
    input => [input.projectId, input.after, input.limit, input.principalId ?? null, Number(input.fullyIndexedOnly === true)],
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
    input.projectId,input.id,input.token,input.retryMs !== undefined ? 'accepted' : input.errorId ? 'failed' : 'indexed',
    input.errorId ?? null,input.retryMs ?? 0,
  ],
);
const batchTraces = statement<'read', QueryInput<'observation.finish'>, { trace_id: string }>(
  'read', 'observation.trace-visibility.batch-traces',
  'SELECT trace_id FROM observation_trace_batches WHERE project_id=$1 AND receipt_id=$2 ORDER BY trace_id',
  input => [input.projectId, input.id],
);
type SnapshotScope = { projectId: string; principalId: string; key: string };
const findSnapshot = statement<'read', SnapshotScope, { evidence: string }>(
  'read', 'observation.find-snapshot', `SELECT evidence FROM observation_trace_snapshots
    WHERE project_id=$1 AND principal_id=$2 AND operation_key=$3`,
  input => [input.projectId, input.principalId, input.key],
);
const findSnapshotByArtifact = statement<'read', Omit<SnapshotScope, 'key'> & { traceId?: string; artifactId: string }, { evidence: string }>(
  'read', 'observation.find-snapshot-by-artifact', `SELECT evidence FROM observation_trace_snapshots
    WHERE project_id=$1 AND principal_id=$2 AND ($3::text IS NULL OR evidence::json->>'traceId'=$3)
      AND evidence::json->'artifact'->>'id'=$4 LIMIT 1`,
  input => [input.projectId, input.principalId, input.traceId ?? null, input.artifactId],
);
const legacySnapshotOwner = statement<'read', Omit<SnapshotScope, 'key'> & { traceId: string }, { owned: boolean | null }>(
  'read', 'observation.verify-legacy-snapshot-owner', `SELECT bool_and(b.principal_id=$3) AS owned
    FROM observation_trace_batches t JOIN observation_batches b ON (b.project_id,b.receipt_id)=(t.project_id,t.receipt_id)
    WHERE t.project_id=$1 AND t.trace_id=$2 AND b.state='indexed'`,
  input => [input.projectId, input.traceId, input.principalId],
);
const saveSnapshot = statement<'write', SnapshotScope & { evidence: SnapshotEvidence }, never>(
  'write', 'observation.save-snapshot', `INSERT INTO observation_trace_snapshots
    (project_id, principal_id, operation_key, evidence) VALUES ($1,$2,$3,$4)`,
  input => [input.projectId, input.principalId, input.key, JSON.stringify(input.evidence)],
);

const guards = [{ resource: 'observation_batches', keyFields: ['project_id', 'receipt_id'], strategy: 'conditional-write' }] as const;
const handlers = {
  'observation.accept': {
    guards: [{ resource: 'observation_batches', keyFields: ['project_id','principal_id','source','receipt_key'], strategy: 'unique-key' }],
    async run(context, session, input) {
      const scope = { projectId: context.projectId, traceIds: input.traceIds };
      await lockTraceMutations(session, scope);
      if ((await session.query(readTraceDeletions, scope)).length > 0) {
        throw new ApplicationError({ code: 'OBSERVATION_TRACE_DELETED', category: 'conflict',
          safeMessage: 'A Trace in this batch was previously deleted.', retryable: false });
      }
      // The trace lock also covers concurrent re-batching before the first receipt is indexed.
      const raw = await pinSkillCalls(session, context, input);
      const inserted = await session.execute(insertBatch, { ...input, raw, projectId: context.projectId, principalId: context.principalId });
      await session.execute(linkBatch, { projectId: context.projectId, batch: input });
      await notifyWork(session, 'trace-index');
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
    let retryMs = input.retryMs;
    if (input.summaryBasis) {
      const scope = { projectId: context.projectId, traceIds: input.summaryBasis.traceIds };
      await lockTraceMutations(session, scope);
      const current = await readSummaryInputs(session, { ...scope, pendingReceipt: input.id });
      if (current.signature !== input.summaryBasis.signature) retryMs = 0;
    }
    const finished = (await session.execute(finish, { ...input, projectId: context.projectId, retryMs })).affectedRows === 1;
    if (finished && retryMs === undefined && !input.errorId) {
      const traces = await session.query(batchTraces, { ...input, projectId: context.projectId });
      await markTraceVisibilityDirty(session, context, traces.map(row => row.trace_id));
    }
    return finished;
  } },
  'observation.snapshot-save': {
    guards: [{ resource: 'observation_trace_snapshots', keyFields: ['project_id', 'principal_id', 'operation_key'], strategy: 'unique-key' }],
    async run(context, session, input: Catalog['observation.snapshot-save']['input'] & { receiptOwner?: string }) {
      await session.execute(saveSnapshot, {
        key: input.key, projectId: context.projectId, principalId: context.principalId,
        evidence: { ...input.evidence, receiptOwner: input.receiptOwner },
      });
      return input.evidence;
    },
  },
} satisfies TransactionHandlers<Catalog>;

export function createObservationTransactions(runner: TransactionRunner<WorkspaceContext>, projectId: string,
  traceReadPrincipal: ResolveTraceReadPrincipal = context => context.principalId,
): TransactionalStore<Catalog> {
  function authorize(context: WorkspaceContext) {
    if (context.projectId !== projectId || context.workspaceId !== projectId) throw new ApplicationError({
      code: 'PROJECT_FORBIDDEN', category: 'forbidden', safeMessage: '没有该项目的访问权限。', retryable: false,
    });
  }

  async function visibleSnapshot(session: ReadSession, context: WorkspaceContext, row: { evidence: string } | undefined) {
    if (!row) return;
    const { receiptOwner, ...evidence } = JSON.parse(row.evidence) as SnapshotEvidence;
    const principalId = traceReadPrincipal(context);
    if (principalId === undefined || receiptOwner === principalId) return evidence;
    if (receiptOwner !== undefined) return;
    const [ownership] = await session.query(legacySnapshotOwner, { projectId, traceId: evidence.traceId, principalId });
    return ownership?.owned === true ? evidence : undefined;
  }

  const scope = 'workspace';
  function input<T>(value: unknown): T {
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new ApplicationError({
      code: 'TRACE_STORAGE_INPUT_INVALID', category: 'invalid-input', safeMessage: '无效的观测存储参数。', retryable: false,
    });
    return value as T;
  }

  const registry = {
    'observation.snapshot-get': { kind: 'snapshot', scope, parseInput: input, handler: {
      async run(context, session, { key }) {
        const [row] = await session.query(findSnapshot, { projectId, principalId: context.principalId, key });
        return visibleSnapshot(session, context, row);
      },
    } },
    'observation.snapshot-by-artifact': { kind: 'snapshot', scope, parseInput: input, handler: {
      async run(context, session, input) {
        const [row] = await session.query(findSnapshotByArtifact, { ...input, projectId, principalId: context.principalId });
        return visibleSnapshot(session, context, row);
      },
    } },
    'observation.receipt': { kind: 'snapshot', scope, parseInput: input, handler: {
      async run(context, session, input) {
        return (await session.query(receipt, { ...input, projectId, principalId: traceReadPrincipal(context) })).at(0);
      },
    } },
    'observation.trace-batches': { kind: 'snapshot', scope, parseInput: input, handler: {
      async run(context, session, input) {
        return session.query(traceBatches, { ...input, projectId, principalId: traceReadPrincipal(context) });
      },
    } },
    'observation.related-log-trace-batches': { kind: 'snapshot', scope, parseInput: input, handler: {
      async run(context, session, input) {
        const visiblePrincipal = traceReadPrincipal(context);
        if (visiblePrincipal !== undefined && visiblePrincipal !== input.expectedOwner) return [];
        return session.query(relatedLogTraceBatches, { ...input, projectId });
      },
    } },
    'observation.list': { kind: 'snapshot', scope, parseInput: input, handler: {
      async run(context, session, input) {
        return session.query(listTraces, { ...input, projectId, principalId: traceReadPrincipal(context) ?? input.principalId });
      },
    } },
    'observation.deletion-masks': { kind: 'snapshot', scope, parseInput: input, handler: {
      async run(_context, session, input) {
        return session.query(readTraceDeletions, { ...input, projectId });
      },
    } },
    'observation.deleted-receipt': { kind: 'snapshot', scope, parseInput: input, handler: {
      async run(_context, session, input) {
        return (await session.query(receiptContainsDeleted, { ...input, projectId }))[0]?.contains ?? false;
      },
    } },
    'observation.find-duplicate-batch': { kind: 'snapshot', scope, parseInput: input, handler: {
      async run(context, session, input) {
        return (await session.query(findKey, { ...input, projectId, principalId: context.principalId })).at(0);
      },
    } },
    'observation.accept': { kind: 'transaction', scope, parseInput: input, handler: handlers['observation.accept'] },
    'observation.claim': { kind: 'transaction', scope, parseInput: input, handler: handlers['observation.claim'] },
    'observation.renew': { kind: 'transaction', scope, parseInput: input, handler: handlers['observation.renew'] },
    'observation.finish': { kind: 'transaction', scope, parseInput: input, handler: handlers['observation.finish'] },
    'observation.snapshot-save': { kind: 'transaction', scope, parseInput: input, handler: {
      guards: handlers['observation.snapshot-save'].guards,
      run(context, session, input) {
        return handlers['observation.snapshot-save'].run(context, session, { ...input, receiptOwner: traceReadPrincipal(context) });
      },
    } },
  } satisfies StorageOperationRegistry<PersistenceOperations, 'snapshot' | 'transaction'>;
  const store = createTransactionalStore<PersistenceOperations>(runner, registry, authorize);

  return {
    read: (...args) => store.read(...args),
    async transaction<A extends OperationArgs<Catalog, 'transaction'>>(...args: A) {
      try {
        return await store.transaction(...args);
      } catch (error) {
        if (!hasStorageUniqueConflict(error)) throw error;
        const [operation, context, input] = args;
        if (operation === 'observation.snapshot-save') {
          const previous = await store.read('observation.snapshot-get', context, { key: input.key });
          if (!previous) throw error;
          return previous as OperationResult<Catalog, A>;
        }
        if (operation !== 'observation.accept') throw error;
        const previous = await store.read('observation.find-duplicate-batch', context, input);
        if (!previous) throw error;
        if (previous.content_digest !== input.raw.digest.slice(7)) throw new ApplicationError({
          code: 'TRACE_RECEIPT_CONFLICT', category: 'conflict', retryable: false, safeMessage: '该上报编号已用于另一份数据。',
        });
        return previous as OperationResult<Catalog, A>;
      }
    },
  };
}
