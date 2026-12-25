import { invalidateTraceReviews } from './experiment-feedback-postgresql';
import { pendingTraceLink, sameAnswer } from '../application/experiment-trace-links';
import { readTraceLinks, traceSchedule, type TraceSchedule } from './experiment-trace-links';
import { notifyWork } from '../../foundation/storage/runtime/work-notifications';
import { registerTransactions } from '../../foundation/storage/runtime/operation-host';
import { hasStorageUniqueConflict } from '../../foundation/storage/runtime/transaction-failure';
import { randomUUID } from 'node:crypto';
import type { WorkspaceContext } from '../../foundation/common/context/call-context';
import type { ApiError } from '../../foundation/common/errors/safe-error';
import { defineStatement as statement } from '../../foundation/storage/runtime/statements';
import type { ReadSession, TransactionRunner } from '../../foundation/storage/interfaces/transactional/session';
import { countCompletedCases, resultKey } from '../application/experiment-case-progress';
import { managedExperimentResultId } from '../application/experiment-management';
import { experimentError } from '../validation/experiment-input';
import type { EvaluatorRef } from '../interfaces/evaluation-service';
import type {
  ClaimedExperimentRetry, ExperimentRetryBase, ExperimentRetryOutcome, ExperimentRetryRecords, ExperimentRetrySelection, ExperimentRetryState, ExperimentRetryTarget,
} from '../interfaces/experiment-retry-service';
import type { CaseResult, OrdinaryCaseExecution, ExperimentState, FrozenExperimentPlan } from '../interfaces/experiment-service';

interface Project { projectId: string; workspaceId: string }
interface Scope extends Project { ownerId: string }
interface Experiment extends Scope { experimentId: string }
interface Operation extends Scope { key: string }
interface Lease extends Project { retryId: string; token: string }
interface BaseRow extends TraceSchedule { state: ExperimentState; plan_json: string; results_json: string | null }
interface RetryRow {
  created_at: string | Date;
  retry_id: string;
  experiment_id: string;
  owner_id: string;
  case_id: string;
  target_kind: ExperimentRetryTarget['kind'];
  target_id: string;
  evaluators_json: string;
  runtime_key: string | null;
  state: ExperimentRetryState['state'];
  error_json: string | null;
  case_progress_json: string | null;
}
type RetryRequest = Experiment & Operation & { target: ExperimentRetryTarget };
type Enqueue = RetryRequest & ExperimentRetrySelection & { retryId: string; createdAt: Date };

const project = (context: WorkspaceContext) => ({ projectId: context.projectId, workspaceId: context.workspaceId });
const owned = (context: WorkspaceContext) => ({ ...project(context), ownerId: context.principalId });
const projectArgs = (q: Project) => [q.projectId, q.workspaceId];
const ownerArgs = (q: Scope) => [...projectArgs(q), q.ownerId];
const experimentArgs = (q: Experiment) => [...ownerArgs(q), q.experimentId];
const leaseArgs = (q: Lease) => [...projectArgs(q), q.retryId, q.token];
const operationArgs = (q: Operation) => [...ownerArgs(q), q.key];

const scope = 'project_id=$1 AND workspace_id=$2';
const ownership = scope + ' AND owner_id=$3';
const byExperiment = ownership + ' AND experiment_id=$4';
const liveLease = scope + " AND retry_id=$3 AND lease_token=$4 AND state='running' AND lease_until>clock_timestamp()";
const active = "state IN ('queued','running')";
const baseSql = 'SELECT state, plan_json, results_json, trace_links_json, trace_link_due_ms FROM evaluation_experiments WHERE ' + byExperiment + ' AND deleted_at IS NULL';
const ownedExperiment = statement<'read', Experiment, { experiment_id: string }>('read', 'evaluation.retry-owned-experiment',
  'SELECT experiment_id FROM evaluation_experiments WHERE ' + byExperiment + ' AND deleted_at IS NULL', experimentArgs);
const readBase = statement<'read', Experiment, BaseRow>('read', 'evaluation.retry-read-experiment', baseSql, experimentArgs);
const lockBase = statement<'lock', Experiment, BaseRow>('lock', 'evaluation.retry-lock-experiment', baseSql, experimentArgs);
const replay = statement<'read', Operation, RetryRow>('read', 'evaluation.retry-operation',
  'SELECT * FROM evaluation_experiment_retries WHERE ' + ownership + ' AND operation_key=$4', operationArgs);
const findActive = statement<'read', Experiment, { retry_id: string }>('read', 'evaluation.retry-active',
  'SELECT retry_id FROM evaluation_experiment_retries WHERE ' + byExperiment + ' AND ' + active, experimentArgs);
// A Case retry may supersede its saved execution. A result retry only replaces
// its selected score when the new attempt commits successfully.
const retryHistory = statement<'read', Scope & { ids: string[] }, Pick<RetryRow,
  'created_at' | 'experiment_id' | 'retry_id' | 'case_id' | 'target_kind' | 'runtime_key' | 'evaluators_json' | 'state' | 'error_json' | 'case_progress_json'>>(
  'read', 'evaluation.retry-result-visibility',
  `SELECT created_at,experiment_id,retry_id,case_id,target_kind,runtime_key,evaluators_json,state,error_json,case_progress_json
    FROM evaluation_experiment_retries WHERE ${ownership} AND experiment_id=ANY($4::varchar[])
    ORDER BY created_at DESC,retry_id DESC`, q => [...ownerArgs(q), q.ids]);

export async function readRetryViews(db: ReadSession, scope: Scope, ids: string[]) {
  const views = new Map<string, { latestCreatedAt: number; cases: Map<string, ExperimentRetryState>; published: Map<string, boolean>; failed: Map<string, ApiError> }>();
  if (!ids.length) return views;
  for (const row of await db.query(retryHistory, { ...scope, ids })) {
    const view = views.get(row.experiment_id) ?? { latestCreatedAt: new Date(row.created_at).getTime(), cases: new Map<string, ExperimentRetryState>(), published: new Map<string, boolean>(), failed: new Map<string, ApiError>() };
    views.set(row.experiment_id, view);
    const refs = JSON.parse(row.evaluators_json) as EvaluatorRef[];
    if (!view.cases.has(row.case_id)) view.cases.set(row.case_id, {
      id: row.retry_id, state: row.state, evaluators: refs,
      ...(row.case_progress_json && { progress: JSON.parse(row.case_progress_json) as OrdinaryCaseExecution }),
      ...(row.error_json && { error: JSON.parse(row.error_json) as ApiError }),
    });
    // Only a fresh Agent execution invalidates the previous evidence. A score-only
    // retry can fail while the last committed score remains visible.
    const retain = !row.runtime_key && row.state !== 'completed';
    const error = row.state === 'failed' && row.error_json ? JSON.parse(row.error_json) as ApiError : undefined;
    for (const evaluator of refs) {
      const key = resultKey({ caseId: row.case_id, evaluator });
      if (view.published.has(key)) continue;
      if (error && !view.failed.has(key)) view.failed.set(key, error);
      if (!retain) view.published.set(key, row.state === 'completed');
    }
  }
  return views;
}

const insert = statement<'write', Enqueue, never>('write', 'evaluation.retry-create',
  `INSERT INTO evaluation_experiment_retries(project_id,workspace_id,owner_id,experiment_id,retry_id,operation_key,
    target_kind,target_id,case_id,evaluators_json,runtime_key,created_at) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,
  q => [...experimentArgs(q), q.retryId, q.key, q.target.kind, q.target.id, q.caseId, JSON.stringify(q.refs), q.runtimeKey ?? null, q.createdAt]);
const claim = statement<'write', Project & { token: string; keys: readonly string[]; leaseMs: number }, RetryRow>('write', 'evaluation.retry-claim',
  `WITH next AS (
      SELECT retry_id FROM evaluation_experiment_retries
      WHERE ${scope} AND (state='queued' OR (state='running' AND lease_until<=clock_timestamp()))
        AND (runtime_key IS NULL OR runtime_key=ANY($4::varchar[]))
      ORDER BY created_at,retry_id LIMIT 1 FOR UPDATE SKIP LOCKED
    )
    UPDATE evaluation_experiment_retries r SET state='running',lease_token=$3,
      lease_until=clock_timestamp()+($5::integer*interval '1 millisecond')
    FROM next WHERE r.project_id=$1 AND r.workspace_id=$2 AND r.retry_id=next.retry_id RETURNING r.*`,
  q => [...projectArgs(q), q.token, q.keys, q.leaseMs]);
const renew = statement<'write', Lease & { leaseMs: number }, never>('write', 'evaluation.retry-renew',
  `UPDATE evaluation_experiment_retries SET lease_until=clock_timestamp()+($5::integer*interval '1 millisecond') WHERE ${liveLease}`,
  q => [...leaseArgs(q), q.leaseMs]);
const saveProgress = statement<'write', Lease & { json: string }, never>('write', 'evaluation.retry-case-progress',
  `UPDATE evaluation_experiment_retries SET case_progress_json=$5 WHERE ${liveLease}`, q => [...leaseArgs(q), q.json]);
const complete = statement<'write', Lease & { error?: ApiError; progress?: OrdinaryCaseExecution }, never>('write', 'evaluation.retry-finish',
  `UPDATE evaluation_experiment_retries SET state=$5,error_json=$6,case_progress_json=COALESCE($7,case_progress_json),lease_token=NULL,lease_until=NULL WHERE ${liveLease}`,
  q => [...leaseArgs(q), q.error ? 'failed' : 'completed', q.error ? JSON.stringify(q.error) : null, q.progress ? JSON.stringify(q.progress) : null]);
const mergeResults = statement<'write', Experiment & TraceSchedule & { results: readonly CaseResult[]; completedCases: number; completed: boolean }, never>('write', 'evaluation.retry-merge-results',
  `UPDATE evaluation_experiments SET results_json=$5,completed_cases=$6,trace_links_json=$8,trace_link_due_ms=$9,state=CASE WHEN $7::boolean THEN 'completed' ELSE state END,
   error_id=CASE WHEN $7 THEN NULL ELSE error_id END,error_code=CASE WHEN $7 THEN NULL ELSE error_code END
   WHERE ${byExperiment} AND state IN ('completed','failed')`,
  q => [...experimentArgs(q), JSON.stringify(q.results), q.completedCases, q.completed, q.trace_links_json, q.trace_link_due_ms]);
const clearAdjustments = statement<'write', Experiment & { resultIds: readonly string[] }, never>('write', 'evaluation.retry-clear-adjustments',
  'DELETE FROM evaluation_experiment_score_adjustments WHERE ' + byExperiment + ' AND result_id=ANY($5::varchar[])',
  q => [...experimentArgs(q), q.resultIds]);
const missing = () => experimentError('EXPERIMENT_NOT_FOUND', 'not-found', '未找到该实验。');
const busy = () => experimentError('EXPERIMENT_RETRY_IN_PROGRESS', 'conflict', '该实验已有用例或评分正在重试。');
const incompatible = () => experimentError('EXPERIMENT_OPERATION_CONFLICT', 'conflict', '该操作编号已用于其他实验重试请求。');

function unpack(row: BaseRow): ExperimentRetryBase {
  return { state: row.state, plan: JSON.parse(row.plan_json) as FrozenExperimentPlan,
    results: row.results_json ? JSON.parse(row.results_json) as CaseResult[] : [] };
}

export function createExperimentRetryRecords(runner: TransactionRunner<WorkspaceContext>): ExperimentRetryRecords {
  const storage = registerTransactions(runner, 'workspace', 'evaluation.experiment-retry');
  const enqueueOperation = storage.transaction('enqueue',
    async (
      db, _context,
      query: RetryRequest,
      select: (base: ExperimentRetryBase) => ExperimentRetrySelection,
    ) => {
      const [base] = await db.lockRows(lockBase, query, 'exclusive');
      if (!base) throw missing();
      const prior = await replayReceipt(db, query);
      if (prior) return prior;
      if ((await db.query(findActive, query)).length) throw busy();
      const retryId = randomUUID();
      const snapshot = unpack(base);
      const view = (await readRetryViews(db, query, [query.experimentId])).get(query.experimentId);
      const results = query.target.kind === 'case' && view
        ? snapshot.results.filter(row => view.published.get(resultKey(row)) !== false && !view.failed.has(resultKey(row))) : snapshot.results;
      const createdAt = new Date(Math.max(Date.now(), (view?.latestCreatedAt ?? 0) + 1));
      await db.execute(insert, { ...query, ...select({ ...snapshot, results }), retryId, createdAt });
      await notifyWork(db, 'experiment-retry');
      return { id: retryId, state: 'queued' as const };
    });
  const replayOperation = storage.snapshot('replay',
    async (db, _context, query: RetryRequest) => {
      if (!(await db.query(ownedExperiment, query)).length) throw missing();
      return replayReceipt(db, query);
    });
  const recentOperation = storage.snapshot('recent', async (db, context, experimentId: string) =>
    (await readRetryViews(db, owned(context), [experimentId])).get(experimentId)?.cases ?? new Map<string, ExperimentRetryState>());
  const progressOperation = storage.transaction('case-progress', async (db, _context, q: Lease & { json: string }) => {
    await db.execute(saveProgress, q);
  });
  const claimOperation = storage.transaction('claim',
    async (
      db, context,
      token: string,
      keys: readonly string[],
      leaseMs: number,
    ) => {
      const [row] = (await db.execute(claim, { ...project(context), token, keys, leaseMs })).rows;
      if (!row) return;
      const [base] = await db.query(readBase, { ...project(context), ownerId: row.owner_id, experimentId: row.experiment_id });
      if (!base) throw missing();
      return { id: row.retry_id, lease: token, ownerId: row.owner_id, experimentId: row.experiment_id, caseId: row.case_id,
        refs: JSON.parse(row.evaluators_json) as EvaluatorRef[], plan: JSON.parse(base.plan_json) as FrozenExperimentPlan,
        ...(row.target_kind === 'result' && { previousResults: (JSON.parse(base.results_json ?? '[]') as CaseResult[])
          .filter(result => result.caseId === row.case_id) }),
        ...(row.runtime_key && { runtimeKey: row.runtime_key }),
        ...(row.case_progress_json && { progress: JSON.parse(row.case_progress_json) as OrdinaryCaseExecution }) };
    });
  const renewOperation = storage.transaction('renew',
    async (
      db, _context,
      query: { retryId: string; token: string; leaseMs: number; projectId: string; workspaceId: string; },
    ) =>
      (await db.execute(renew, query)).affectedRows > 0);
  const finishOperation = storage.transaction('finish',
    async (
      db, _context,
      query: { ownerId: string; experimentId: string; retryId: string; token: string; projectId: string; workspaceId: string; },
      outcome: ExperimentRetryOutcome,
      retry: ClaimedExperimentRetry,
    ) => {
      const [base] = await db.lockRows(lockBase, query, 'exclusive');
      if (!base) throw missing();
      const saved = await db.execute(complete, { ...query, progress: outcome.progress, ...('error' in outcome && { error: outcome.error }) });
      if (!saved.affectedRows || 'error' in outcome) return;
      const experiment = unpack(base);
      const all = new Map(experiment.results.map(result => [resultKey(result), result]));
      const now = Date.now();
      let pending = readTraceLinks(base, now);
      for (const result of outcome.results) all.set(resultKey(result), result);
      if (!retry.previousResults) {
        // A new answer supersedes any outstanding claim for the original Trial.
        pending = pending.filter(link => link.caseId !== retry.caseId);
        const link = pendingTraceLink(outcome.results, now);
        if (link) pending.push(link);
      } else {
        // A score-only retry and the linker can each find the same Trace first.
        const source = retry.previousResults.find(row => row.sourceTrial)?.sourceTrial;
        const traceId = source && [...experiment.results, ...outcome.results].find(row =>
          row.caseId === retry.caseId && sameAnswer(row.sourceTrial, source) && row.traceId)?.traceId;
        if (traceId) {
          for (const [key, row] of all) {
            if (row.caseId === retry.caseId && !row.traceId) all.set(key, { ...row, traceId });
          }
          pending = pending.filter(link => link.caseId !== retry.caseId);
        }
      }
      const visibility = (await readRetryViews(db, query, [query.experimentId])).get(query.experimentId);
      const completedCases = countCompletedCases(experiment.plan.evaluators, all.values(), visibility,
        experiment.plan.cases.map(item => item.id));
      const changed = await db.execute(mergeResults, { ...query, ...traceSchedule(pending), results: [...all.values()], completedCases,
        completed: completedCases === experiment.plan.cases.length });
      if (changed.affectedRows !== 1) throw new Error('Experiment state changed during retry completion');
      await db.execute(invalidateTraceReviews, query);
      await db.execute(clearAdjustments, { ...query, resultIds: outcome.results.map(row => managedExperimentResultId(retry.experimentId, row)) });
    });

  async function replayReceipt(db: ReadSession, query: RetryRequest) {
    const [prior] = await db.query(replay, query);
    if (!prior) return;
    if (prior.experiment_id !== query.experimentId || prior.target_kind !== query.target.kind || prior.target_id !== query.target.id) throw incompatible();
    return { id: prior.retry_id, state: 'queued' as const };
  }

  return {
    findReceipt(context, experimentId, target, key) {
      return replayOperation(context, { ...owned(context), experimentId, target, key });
    },
    async enqueue(context, experimentId, target, key, select) {
      const query = { ...owned(context), experimentId, key, target };
      try {
        return await enqueueOperation(context, query, select);
      } catch (error) {
        if (!hasStorageUniqueConflict(error)) throw error;
        const same = await replayOperation(context, query);
        if (same) return same;
        throw error;
      }
    },
    recent: recentOperation,
    async claim(context, keys, leaseMs) {
      const token = randomUUID();
      return claimOperation(context, token, keys, leaseMs);
    },
    async renew(context, retry, leaseMs) {
      const query = { ...project(context), retryId: retry.id, token: retry.lease, leaseMs };
      return renewOperation(context, query);
    },
    async recordCaseProgress(context, retry, progress) {
      await progressOperation(context, { ...project(context), retryId: retry.id, token: retry.lease, json: JSON.stringify(progress) });
    },
    async finish(context, retry, outcome) {
      const query = { ...project(context), ownerId: retry.ownerId, experimentId: retry.experimentId, retryId: retry.id, token: retry.lease };
      await finishOperation(context, query, outcome, retry);
    },
  };
}
