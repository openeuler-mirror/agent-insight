import { notifyWork } from '../../foundation/storage/runtime/work-notifications';
import { registerTransactions } from '../../foundation/storage/runtime/operation-host';
import { hasStorageUniqueConflict } from '../../foundation/storage/runtime/transaction-failure';
import { randomUUID } from 'node:crypto';
import type { WorkspaceContext } from '../../foundation/common/context/call-context';
import type { ApiError } from '../../foundation/common/errors/safe-error';
import { defineStatement as statement } from '../../foundation/storage/runtime/statements';
import type { ReadSession, TransactionRunner } from '../../foundation/storage/interfaces/transactional/session';
import { managedExperimentResultId } from '../application/experiment-management';
import { experimentError } from '../validation/experiment-input';
import type { EvaluatorRef } from '../interfaces/evaluation-service';
import type {
  ClaimedExperimentRetry, ExperimentRetryBase, ExperimentRetryOutcome, ExperimentRetryRecords, ExperimentRetrySelection, ExperimentRetryState, ExperimentRetryTarget,
} from '../interfaces/experiment-retry-service';
import type { CaseResult, ExperimentState, FrozenExperimentPlan } from '../interfaces/experiment-service';

interface Project { projectId: string; workspaceId: string }
interface Scope extends Project { ownerId: string }
interface Experiment extends Scope { experimentId: string }
interface Operation extends Scope { key: string }
interface Lease extends Project { retryId: string; token: string }
interface BaseRow { state: ExperimentState; plan_json: string; results_json: string | null }
interface RetryRow {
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
}
type Enqueue = Experiment & Operation & ExperimentRetrySelection & { target: ExperimentRetryTarget; retryId: string };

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
const baseSql = 'SELECT state, plan_json, results_json FROM evaluation_experiments WHERE ' + byExperiment + ' AND deleted_at IS NULL';
const readBase = statement<'read', Experiment, BaseRow>('read', 'evaluation.retry-read-experiment', baseSql, experimentArgs);
const lockBase = statement<'lock', Experiment, BaseRow>('lock', 'evaluation.retry-lock-experiment', baseSql, experimentArgs);
const replay = statement<'read', Operation, RetryRow>('read', 'evaluation.retry-operation',
  'SELECT * FROM evaluation_experiment_retries WHERE ' + ownership + ' AND operation_key=$4', operationArgs);
const findActive = statement<'read', Experiment, { retry_id: string }>('read', 'evaluation.retry-active',
  'SELECT retry_id FROM evaluation_experiment_retries WHERE ' + byExperiment + ' AND ' + active, experimentArgs);
const latest = statement<'read', Experiment, Pick<RetryRow, 'retry_id' | 'case_id' | 'state' | 'error_json'>>(
  'read', 'evaluation.retry-latest-per-case',
  'SELECT DISTINCT ON (case_id) retry_id,case_id,state,error_json FROM evaluation_experiment_retries WHERE ' + byExperiment
    + ' ORDER BY case_id, created_at DESC, retry_id DESC', experimentArgs);
const insert = statement<'write', Enqueue, never>('write', 'evaluation.retry-create',
  `INSERT INTO evaluation_experiment_retries(project_id,workspace_id,owner_id,experiment_id,retry_id,operation_key,
    target_kind,target_id,case_id,evaluators_json,runtime_key) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
  q => [...experimentArgs(q), q.retryId, q.key, q.target.kind, q.target.id, q.caseId, JSON.stringify(q.refs), q.runtimeKey ?? null]);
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
const complete = statement<'write', Lease & { error?: ApiError }, never>('write', 'evaluation.retry-finish',
  `UPDATE evaluation_experiment_retries SET state=$5,error_json=$6,lease_token=NULL,lease_until=NULL WHERE ${liveLease}`,
  q => [...leaseArgs(q), q.error ? 'failed' : 'completed', q.error ? JSON.stringify(q.error) : null]);
const mergeResults = statement<'write', Experiment & { results: readonly CaseResult[]; completed: boolean }, never>('write', 'evaluation.retry-merge-results',
  `UPDATE evaluation_experiments SET results_json=$5,completed_cases=$6,state=CASE WHEN $7::boolean THEN 'completed' ELSE state END,
   error_id=CASE WHEN $7 THEN NULL ELSE error_id END,error_code=CASE WHEN $7 THEN NULL ELSE error_code END
   WHERE ${byExperiment} AND state IN ('completed','failed')`,
  q => [...experimentArgs(q), JSON.stringify(q.results), new Set(q.results.map(result => result.caseId)).size, q.completed]);
const clearAdjustments = statement<'write', Experiment & { resultIds: readonly string[] }, never>('write', 'evaluation.retry-clear-adjustments',
  'DELETE FROM evaluation_experiment_score_adjustments WHERE ' + byExperiment + ' AND result_id=ANY($5::varchar[])',
  q => [...experimentArgs(q), q.resultIds]);
const missing = () => experimentError('EXPERIMENT_NOT_FOUND', 'not-found', '未找到该实验。');
const busy = () => experimentError('EXPERIMENT_RETRY_IN_PROGRESS', 'conflict', '该实验已有用例或评分正在重试。');
const incompatible = () => experimentError('EXPERIMENT_OPERATION_CONFLICT', 'conflict', '该操作编号已用于其他实验重试请求。');
const resultKey = (r: Pick<CaseResult, 'caseId' | 'evaluator'>) => JSON.stringify([r.caseId, r.evaluator.key, r.evaluator.version]);

function unpack(row: BaseRow): ExperimentRetryBase {
  return { state: row.state, plan: JSON.parse(row.plan_json) as FrozenExperimentPlan,
    results: row.results_json ? JSON.parse(row.results_json) as CaseResult[] : [] };
}

export function createExperimentRetryRecords(runner: TransactionRunner<WorkspaceContext>): ExperimentRetryRecords {
  const storage = registerTransactions(runner, 'workspace', 'evaluation.experiment-retry');
  const enqueueOperation = storage.transaction('enqueue',
    async (
      db, _context,
      query: { experimentId: string; key: string; target: ExperimentRetryTarget; ownerId: string; projectId: string; workspaceId: string; },
      select: (base: ExperimentRetryBase) => ExperimentRetrySelection,
    ) => {
      const [base] = await db.lockRows(lockBase, query, 'exclusive');
      if (!base) throw missing();
      const prior = await replayReceipt(db, query);
      if (prior) return prior;
      if ((await db.query(findActive, query)).length) throw busy();
      const retryId = randomUUID();
      await db.execute(insert, { ...query, ...select(unpack(base)), retryId });
      await notifyWork(db, 'experiment-retry');
      return { id: retryId, state: 'queued' as const };
    });
  const replayOperation = storage.snapshot('replay',
    (
      db, _context,
      query: { experimentId: string; key: string; target: ExperimentRetryTarget; ownerId: string; projectId: string; workspaceId: string; },
    ) =>
      replayReceipt(db, query));
  const recentOperation = storage.snapshot('recent', async (db, context, experimentId: string) => new Map(
    (await db.query(latest, { ...owned(context), experimentId })).map(row => [row.case_id, {
      id: row.retry_id, state: row.state, ...(row.error_json && { error: JSON.parse(row.error_json) as ApiError }),
    }]),
  ));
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
        ...(row.runtime_key && { runtimeKey: row.runtime_key }) };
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
      const saved = await db.execute(complete, { ...query, ...('error' in outcome && { error: outcome.error }) });
      if (!saved.affectedRows || 'error' in outcome) return;
      const experiment = unpack(base);
      const all = new Map(experiment.results.map(result => [resultKey(result), result]));
      outcome.results.forEach(result => all.set(resultKey(result), result));
      const completed = experiment.plan.cases.every(item => experiment.plan.evaluators.every(evaluator =>
        all.has(resultKey({ caseId: item.id, evaluator }))));
      const changed = await db.execute(mergeResults, { ...query, results: [...all.values()], completed });
      if (changed.affectedRows !== 1) throw new Error('Experiment state changed during retry completion');
      await db.execute(clearAdjustments, { ...query, resultIds: outcome.results.map(row => managedExperimentResultId(retry.experimentId, row)) });
    });

  async function replayReceipt(db: ReadSession, query: Operation & Experiment & { target: ExperimentRetryTarget }) {
    const [prior] = await db.query(replay, query);
    if (!prior) return;
    if (prior.experiment_id !== query.experimentId || prior.target_kind !== query.target.kind || prior.target_id !== query.target.id) throw incompatible();
    return { id: prior.retry_id, state: 'queued' as const };
  }

  return {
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
    async finish(context, retry, outcome) {
      const query = { ...project(context), ownerId: retry.ownerId, experimentId: retry.experimentId, retryId: retry.id, token: retry.lease };
      await finishOperation(context, query, outcome, retry);
    },
  };
}
