import { readTraceLinks, traceSchedule, type TraceSchedule } from './experiment-trace-links';
import { registerTransactions } from '../../foundation/storage/runtime/operation-host';
import { hasStorageUniqueConflict } from '../../foundation/storage/runtime/transaction-failure';
import { randomUUID } from 'node:crypto';
import type { WorkspaceContext } from '../../foundation/common/context/call-context';
import { defineStatement as statement } from '../../foundation/storage/runtime/statements';
import type { ReadSession, TransactionRunner, WriteSession } from '../../foundation/storage/interfaces/transactional/session';
import { requestError } from '../validation/evaluation-request-input';
import { managedExperimentResultId } from '../application/experiment-management';
import type {
  ManagedExperimentMutationsRepository, ManagedExperimentSnapshot,
} from '../interfaces/internal/managed-experiment-mutations';
import type { CaseResult, ExperimentState, FrozenExperimentPlan } from '../interfaces/experiment-service';

type Owner = { projectId: string; workspaceId: string; ownerId: string };
type Scoped = Owner & { id: string };
type Operation = Scoped & { key: string; fingerprint: string };
type Result = { added: number; reused: number; evaluating: boolean };
type Row = TraceSchedule & { plan_revision: string; created_at: Date; state: ExperimentState; plan_json: string; results_json: string | null;
  case_progress_json: string | null; lease_until: Date | null; pending?: boolean };
const owner = (context: WorkspaceContext): Owner => ({ projectId: context.projectId, workspaceId: context.workspaceId, ownerId: context.principalId });
const args = (q: Owner) => [q.projectId, q.workspaceId, q.ownerId];
const idArgs = (q: Scoped) => [...args(q), q.id];
const opArgs = (q: Operation) => [...args(q), q.key];
const owned = 'project_id=$1 AND workspace_id=$2 AND owner_id=$3';
const keyed = owned + ' AND experiment_id=$4';
const base = 'SELECT plan_revision::varchar,created_at,state,plan_json,results_json,case_progress_json,lease_until,trace_link_due_ms,trace_links_json FROM evaluation_experiments WHERE ' + keyed;
const read = statement<'read', Scoped, Row>('read', 'evaluation.management-read', base + ' AND deleted_at IS NULL', idArgs);
const lock = statement<'lock', Scoped, Row>('lock', 'evaluation.management-lock', base + ' AND deleted_at IS NULL', idArgs);
const getOperation = statement<'read', Operation, { experiment_id: string; request_digest: string; response_json: string }>('read',
  'evaluation.management-replay', 'SELECT experiment_id,request_digest,response_json FROM evaluation_experiment_management_operations WHERE ' +
  owned + ' AND operation_key=$4', opArgs);
const putOperation = statement<'write', Operation & { result: Result }, never>('write', 'evaluation.management-save-operation',
  `INSERT INTO evaluation_experiment_management_operations(project_id,workspace_id,owner_id,operation_key,experiment_id,request_digest,
    response_json) VALUES($1,$2,$3,$4,$5,$6,$7)`, q => [...opArgs(q), q.id, q.fingerprint, JSON.stringify(q.result)]);
const activeRetry = statement<'read', Scoped, { retry_id: string }>('read', 'evaluation.management-active-retry',
  "SELECT retry_id FROM evaluation_experiment_retries WHERE " + keyed + " AND state IN ('queued','running')", idArgs);
const stopRetries = statement<'write', Scoped, { lease_until: Date | null }>('write', 'evaluation.management-stop-retries',
  "DELETE FROM evaluation_experiment_retries WHERE " + keyed + " AND state IN ('queued','running') RETURNING lease_until", idArgs);
const remove = statement<'write', Scoped, never>('write', 'evaluation.management-delete',
  `UPDATE evaluation_experiments SET deleted_at=clock_timestamp(), lease_token=NULL, lease_until=NULL, trace_links_json=NULL, trace_link_due_ms=NULL,
    state=CASE WHEN state IN ('draft','queued','running') THEN 'cancelled' ELSE state END
    WHERE ${keyed} AND deleted_at IS NULL`, idArgs);
const clearScores = statement<'write', Scoped & { resultIds: string[] }, never>('write', 'evaluation.management-clear-case-scores',
  'DELETE FROM evaluation_experiment_score_adjustments WHERE ' + keyed + ' AND result_id=ANY($5::varchar[])',
  q => [...idArgs(q), q.resultIds]);
const clearComments = statement<'write', Scoped & { caseId: string; resultIds: string[] }, never>('write', 'evaluation.management-clear-case-comments',
  'DELETE FROM evaluation_experiment_comments WHERE ' + keyed +
  " AND (target_kind='case' AND target_id=$5 OR target_kind='result' AND target_id=ANY($6::varchar[]))",
  q => [...idArgs(q), q.caseId, q.resultIds]);
const update = statement<'write', Scoped & TraceSchedule & { plan: FrozenExperimentPlan; results: readonly CaseResult[] | null; progressJson: string | null }, never>('write',
  'evaluation.management-update-plan', `UPDATE evaluation_experiments SET plan_json=$5, view_plan_json=$6,
    total_cases=$7,completed_cases=$8,results_json=$9,case_progress_json=$10,trace_links_json=$11,trace_link_due_ms=$12,plan_revision=plan_revision+1 WHERE ${keyed} AND deleted_at IS NULL`,
  q => {
    const { cases, runtimeVersion: _runtime, customEvaluatorSnapshots: _custom, ...view } = q.plan;
    return [...idArgs(q), JSON.stringify(q.plan), JSON.stringify(view), cases.length,
      new Set(q.results?.map(row => row.caseId)).size, q.results ? JSON.stringify(q.results) : null, q.progressJson, q.trace_links_json, q.trace_link_due_ms];
  });
const saveCancellation = statement<'write', Scoped & { cancellationId: string; expiresAt: string }, never>('write',
  'evaluation.management-save-cancellation',
  `INSERT INTO evaluation_experiment_cancellations(project_id,workspace_id,owner_id,experiment_id,cancellation_id,expires_at)
    VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT DO NOTHING`, q => [...idArgs(q), q.cancellationId, q.expiresAt], { utcParams: [6] });
const pending = statement<'read', Owner & { cursor?: string; limit: number }, {
  cancellation_id: string; experiment_id: string; requested_at: string; experiment_deleted: boolean;
}>(
  'read', 'evaluation.management-list-pending-cancellations', `WITH requests AS (
    SELECT cancellation_id,experiment_id,CAST(created_at AS text) AS requested_at,false AS experiment_deleted
      FROM evaluation_experiment_cancellations WHERE ${owned} AND expires_at>clock_timestamp()
    UNION ALL
    SELECT 'harbor-stop-' || e.experiment_id,e.experiment_id,e.record_json::jsonb->>'deletedAt',true
      FROM benchmark_native_experiments e
      WHERE e.project_id=$1 AND e.workspace_id=$2 AND e.owner_id=$3 AND e.record_json::jsonb->>'deletedAt' IS NOT NULL
      AND EXISTS (SELECT 1 FROM benchmark_native_cases c
        WHERE c.project_id=e.project_id AND c.workspace_id=e.workspace_id AND c.owner_id=e.owner_id AND c.experiment_id=e.experiment_id
        AND c.record_json::jsonb->'deviceDelivery'->>'acknowledgedAt' IS NOT NULL
        AND c.record_json::jsonb->'harborJob'->>'finish'='cancelled'
        AND COALESCE(c.record_json::jsonb->'harborJob'->>'stopConfirmed','false') IN ('false','0'))
    ) SELECT cancellation_id,experiment_id,requested_at,experiment_deleted FROM requests
    WHERE $4::text IS NULL OR cancellation_id>$4 ORDER BY cancellation_id LIMIT $5`, q => [...args(q), q.cursor ?? null, q.limit + 1]);
const pendingFor = statement<'read', Scoped, { pending: boolean }>('read','evaluation.management-pending-cancellation',
  'SELECT expires_at>clock_timestamp() AS pending FROM evaluation_experiment_cancellations WHERE ' + keyed, idArgs);
const deletedFor = statement<'read', Scoped, { experiment_id: string }>('read', 'evaluation.management-deleted',
  'SELECT experiment_id FROM evaluation_experiments WHERE ' + keyed + ' AND deleted_at IS NOT NULL', idArgs);
const missing = () => requestError('EXPERIMENT_NOT_FOUND', 'not-found', '未找到该实验。');
const changed = () => requestError('EXPERIMENT_STATE_CONFLICT', 'conflict', '实验状态或用例版本已变化，请刷新后再试。');

function unpack(row: Row): ManagedExperimentSnapshot {
  return { state: row.state, revision: row.plan_revision, createdAt: new Date(row.created_at).toISOString(),
    plan: JSON.parse(row.plan_json) as FrozenExperimentPlan,
    results: row.results_json ? JSON.parse(row.results_json) as CaseResult[] : [] };
}

export function createManagedExperimentRecords(runner: TransactionRunner<WorkspaceContext>): ManagedExperimentMutationsRepository {
  const storage = registerTransactions(runner, 'workspace', 'evaluation.experiment-management');
  const readOperation = storage.snapshot('read', (db, context, id: string) => db.query(read, { ...owner(context), id }));
  const replayChangeOperation = storage.snapshot('replay-change',
    (db, context, id: string, key: string, fingerprint: string) =>
      prior(db, { ...owner(context), id, key, fingerprint }));
  const appendCasesOperation = storage.transaction('append-cases',
    async (
      db, _context,
      query: { id: string; key: string; fingerprint: string; projectId: string; workspaceId: string; ownerId: string; },
      revision: string,
      expectedState: ExperimentState,
      additions: Parameters<ManagedExperimentMutationsRepository['append']>[6],
      reused: number,
    ) => {
      const [row] = await db.lockRows(lock, query, 'exclusive');
      if (!row) throw missing();
      const previous = await prior(db, query);
      if (previous) return previous;
      const snapshot = unpack(row);
      if (snapshot.revision !== revision || snapshot.state !== expectedState || snapshot.plan.mode !== 'score_only' ||
          (await db.query(activeRetry, query)).length) throw changed();
      if (additions.length) {
        const plan = { ...snapshot.plan, cases: [...snapshot.plan.cases, ...additions.map(add => add.frozen)],
          evidence: [...snapshot.plan.evidence, ...additions.map(add => add.selection)] };
        const results = row.results_json ? [...snapshot.results, ...additions.flatMap(add => add.results)] : null;
        await db.execute(update, { ...query, plan, results, ...traceSchedule([]), progressJson: row.case_progress_json });
      }
      const result = { added: additions.length, reused, evaluating: false };
      await db.execute(putOperation, { ...query, result });
      return result;
    });
  const replayAppendOperation = storage.snapshot('replay-append',
    (
      db, _context,
      query: { id: string; key: string; fingerprint: string; projectId: string; workspaceId: string; ownerId: string; },
    ) =>
      prior(db, query));
  const removeOperation = storage.transaction('remove', async (db, context, id: string) => {
    const query = { ...owner(context), id };
    const [row] = await db.lockRows(lock, query, 'exclusive');
    if (row) return removeLocked(db, query, row);
    if (!(await db.query(deletedFor, query)).length) throw missing();
    const [state] = await db.query(pendingFor, query);
    return { deleted: true as const, cancellationPending: state?.pending ?? false };
  });
  const removeCaseOperation = storage.transaction('remove-case', async (db, context, id: string, caseId: string) => {
    const query = { ...owner(context), id };
    const [row] = await db.lockRows(lock, query, 'exclusive');
    if (!row) throw missing();
    if (row.state === 'queued' || row.state === 'running' || (await db.query(activeRetry, query)).length) throw changed();
    const snapshot = unpack(row);
    if (snapshot.plan.mode === 'score_only' && snapshot.plan.comparison) {
      throw requestError('EXPERIMENT_COMPARISON_CASE_IMMUTABLE', 'conflict', '不能从模型对比中单独删除一个配对用例。');
    }
    const cases = snapshot.plan.cases.filter(item => item.id !== caseId);
    if (cases.length === snapshot.plan.cases.length) {
      throw requestError('EXPERIMENT_CASE_NOT_FOUND','not-found','未找到该实验的用例。');
    }
    if (!cases.length) {
      await removeLocked(db, query, row);
      return { deleted: true as const, experimentDeleted: true };
    }
    const plan = snapshot.plan.mode === 'score_only'
      ? { ...snapshot.plan, cases, evidence: snapshot.plan.evidence.filter(item => item.caseId !== caseId) }
      : { ...snapshot.plan, cases };
    const removed = snapshot.results.filter(item => item.caseId === caseId).map(item => managedExperimentResultId(id, item));
    const results = row.results_json ? snapshot.results.filter(item => item.caseId !== caseId) : null;
    const progress = row.case_progress_json ? JSON.parse(row.case_progress_json) as Record<string, unknown> : undefined;
    if (progress) delete progress[caseId];
    const pending = readTraceLinks(row, Date.now()).filter(link => link.caseId !== caseId);
    await db.execute(update, { ...query, plan, results, ...traceSchedule(pending), progressJson: progress ? JSON.stringify(progress) : null });
    await db.execute(clearScores, { ...query, resultIds: removed });
    await db.execute(clearComments, { ...query, caseId, resultIds: removed });
    return { deleted: true as const, experimentDeleted: false };
  });
  const listPendingOperation = storage.snapshot('list-pending',
    (db, context, page: Parameters<ManagedExperimentMutationsRepository['listPending']>[1]) =>
      db.query(pending, { ...owner(context), ...page }));

  async function prior(db: ReadSession, q: Operation) {
    const [row] = await db.query(getOperation, q);
    if (!row) return;
    if (row.experiment_id !== q.id || row.request_digest !== q.fingerprint) {
      throw requestError('EXPERIMENT_OPERATION_CONFLICT', 'conflict', '该操作编号已用于其他实验请求。');
    }
    return JSON.parse(row.response_json) as Result;
  }

  async function removeLocked(db: WriteSession, query: Scoped, row: Row) {
    const stopped = await db.execute(stopRetries, query);
    const expiresAt = Math.max(row.lease_until ? new Date(row.lease_until).getTime() : 0,
      ...stopped.rows.map(item => item.lease_until ? new Date(item.lease_until).getTime() : 0));
    await db.execute(remove, query);
    if (expiresAt) {
      await db.execute(saveCancellation, { ...query, cancellationId: randomUUID(), expiresAt: new Date(expiresAt).toISOString() });
    }
    const [state] = await db.query(pendingFor, query);
    return { deleted: true as const, cancellationPending: state?.pending ?? false };
  }

  return {
    async read(context, id) {
      const [row] = await readOperation(context, id);
      if (!row) throw missing();
      return unpack(row);
    },
    replay: replayChangeOperation,
    async append(context, id, key, fingerprint, revision, expectedState, additions, reused) {
      const query = { ...owner(context), id, key, fingerprint };
      try {
        return await appendCasesOperation(context, query, revision, expectedState, additions, reused);
      } catch (error) {
        if (!hasStorageUniqueConflict(error)) throw error;
        const existing = await replayAppendOperation(context, query);
        if (!existing) throw error;
        return existing;
      }
    },
    remove: removeOperation,
    removeCase: removeCaseOperation,
    async listPending(context, page) {
      const rows = await listPendingOperation(context, page);
      const items = rows.slice(0, page.limit).map(row => ({
        id: row.cancellation_id, experimentId: row.experiment_id, state: 'pending' as const, updatedAt: new Date(row.requested_at).toISOString(),
        ...(row.experiment_deleted && { experimentDeleted: true }),
      }));
      return { items, ...(rows.length > page.limit && { nextCursor: items.at(-1)?.id }) };
    },
  };
}
