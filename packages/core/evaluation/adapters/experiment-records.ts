import { registerTransactions } from '../../foundation/storage/operation-host';
import { hasStorageUniqueConflict } from '../../foundation/storage/transaction-failure';
import type { WorkspaceContext } from '../../foundation/common/context/call-context';
import type { ErrorCategory } from '../../foundation/common/errors/error-code';
import { ApplicationError } from '../../foundation/common/errors/runtime';
import { defineStatement as statement } from '../../foundation/storage/statements';
import type { ReadSession, TransactionRunner } from '../../foundation/storage/storage-interfaces/transaction-session';
import type { ExperimentRecords, ExperimentWrite } from '../application/experiment-records';
import { experimentView } from '../experiment-service';
import type { CaseResult, Experiment, ExperimentReport, FrozenExperimentPlan } from '../experiment-service';

interface WorkspaceScope {
  projectId: string;
  workspaceId: string;
}

interface OwnerScope extends WorkspaceScope {
  ownerId: string;
}

interface ViewRow {
  experiment_id: string;
  name: string;
  view_plan_json: string;
  created_at: string;
  state: Experiment['state'];
}

interface ReportRow extends ViewRow {
  job_id: string | null;
  completed_cases: number;
  total_cases: number;
  results_json: string | null;
  error_id: string | null;
  error_code: string | null;
}

interface ClaimedRow extends ViewRow {
  job_id: string;
  plan_json: string;
}

interface StartRow {
  experiment_id: string;
  job_id: string;
}

type OwnedExperiment = OwnerScope & { id: string };
type OperationKey = OwnerScope & { key: string };
type Job = WorkspaceScope & { jobId: string; leaseToken: string };
type JobClaim = WorkspaceScope & { leaseToken: string; leaseMs: number; runtimes: readonly { key: string; version: string }[] };
type JobCompletion = Job & { results: CaseResult[]; errorId?: string; errorCode?: string };
const workspaceValues = (input: WorkspaceScope) => [input.projectId, input.workspaceId];
const ownerValues = (input: OwnerScope) => [...workspaceValues(input), input.ownerId];
const experimentValues = (input: OwnedExperiment) => [...ownerValues(input), input.id];
const operationValues = (input: OperationKey) => [...ownerValues(input), input.key];
const jobValues = (input: Job) => [...workspaceValues(input), input.jobId, input.leaseToken];
const workspace = 'project_id=$1 AND workspace_id=$2';
const owner = `${workspace} AND owner_id=$3`;
const owned = `${owner} AND experiment_id=$4 AND deleted_at IS NULL`;
const viewColumns = 'experiment_id, name, view_plan_json, created_at, state';
const eligible = "(deleted_at IS NULL AND (state='queued' OR (state='running' AND lease_until<=clock_timestamp())))";
const supportsExecution = "(execution_target IS NULL OR (execution_target || '@' || runtime_version) = ANY($5::varchar[]))";
const ownsJob = `${workspace} AND deleted_at IS NULL AND job_id=$3 AND state='running' AND lease_token=$4 AND lease_until>clock_timestamp()`;

const insertExperiment = statement<'write', OwnerScope & ExperimentWrite, ViewRow>(
  'write', 'evaluation.insert-experiment', `INSERT INTO evaluation_experiments
    (project_id, workspace_id, owner_id, experiment_id, name, plan_json, view_plan_json,
      create_key, request_digest, created_at, total_cases, execution_target, runtime_version)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) RETURNING ${viewColumns}`,
  input => [
    ...ownerValues(input), input.id, input.name, JSON.stringify(input.plan),
    JSON.stringify(experimentView({ ...input, state: 'draft' }).plan),
    input.key, input.requestDigest, input.createdAt, input.plan.cases.length,
    input.plan.mode !== 'score_only' ? input.plan.executionTarget : null,
    input.plan.mode !== 'score_only' ? input.plan.runtimeVersion : null,
  ],
);
const findCreated = statement<'read', OperationKey, ViewRow & { request_digest: string }>(
  'read', 'evaluation.find-experiment-create', `SELECT ${viewColumns}, request_digest
    FROM evaluation_experiments WHERE ${owner} AND create_key=$4`,
  operationValues,
);
const listExperiments = statement<'read', OwnerScope, ViewRow>(
  'read', 'evaluation.list-experiments', `SELECT ${viewColumns}
    FROM evaluation_experiments WHERE ${owner} AND deleted_at IS NULL ORDER BY created_at DESC, experiment_id DESC LIMIT 100`,
  ownerValues,
);
const findReport = statement<'read', OwnedExperiment, ReportRow>(
  'read', 'evaluation.experiment-report', `SELECT ${viewColumns}, job_id, completed_cases, total_cases, results_json, error_id, error_code
    FROM evaluation_experiments WHERE ${owned}`,
  experimentValues,
);
const renameExperiment = statement<'write', OwnedExperiment & { name: string }, ViewRow>(
  'write', 'evaluation.rename-experiment', `UPDATE evaluation_experiments SET name=$5 WHERE ${owned} RETURNING ${viewColumns}`,
  input => [...experimentValues(input), input.name],
);
const lockExperiment = statement<'lock', OwnedExperiment, { state: Experiment['state']; job_id: string | null }>(
  'lock', 'evaluation.lock-experiment', `SELECT state, job_id FROM evaluation_experiments WHERE ${owned}`,
  experimentValues,
);
type CopyOperation = OwnedExperiment & {
  copyId: string; name: string; createdAt: string; runId: string; key: string; requestDigest: string;
};
const copyExperiment = statement<'write', CopyOperation, StartRow>(
  'write', 'evaluation.copy-and-queue-experiment', `INSERT INTO evaluation_experiments
    (project_id, workspace_id, owner_id, experiment_id, name, plan_json, view_plan_json, create_key,
      request_digest, created_at, state, job_id, queued_at, execution_target, runtime_version, total_cases)
    SELECT project_id, workspace_id, owner_id, $5, $6, plan_json, view_plan_json, $7,
      $8, $9, 'queued', $10, clock_timestamp(), execution_target, runtime_version, total_cases
    FROM evaluation_experiments WHERE ${owned} RETURNING experiment_id, job_id`,
  input => [...experimentValues(input), input.copyId, input.name, input.key, input.requestDigest, input.createdAt, input.runId],
);
const findCopied = statement<'read', OperationKey, { experiment_id: string; job_id: string | null; request_digest: string }>(
  'read', 'evaluation.find-copied-experiment', `SELECT experiment_id, job_id, request_digest
    FROM evaluation_experiments WHERE ${owner} AND create_key=$4`,
  operationValues,
);
const queueExperiment = statement<'write', OwnedExperiment & { jobId: string }, never>(
  'write', 'evaluation.queue-experiment', `UPDATE evaluation_experiments
    SET state='queued', job_id=$5, queued_at=clock_timestamp()
    WHERE ${owned} AND state='draft'`,
  input => [...experimentValues(input), input.jobId],
);
const insertStart = statement<'write', OperationKey & { id: string; jobId: string }, never>(
  'write', 'evaluation.insert-experiment-start', `INSERT INTO evaluation_experiment_starts
    (project_id, workspace_id, owner_id, operation_key, experiment_id, job_id) VALUES ($1,$2,$3,$4,$5,$6)`,
  input => [...operationValues(input), input.id, input.jobId],
);
const findStart = statement<'read', OperationKey, StartRow>(
  'read', 'evaluation.find-experiment-start', `SELECT experiment_id, job_id FROM evaluation_experiment_starts
    WHERE ${owner} AND operation_key=$4`,
  operationValues,
);
const cancelExperiment = statement<'write', OwnedExperiment, never>(
  'write', 'evaluation.cancel-experiment', `UPDATE evaluation_experiments
    SET state='cancelled', lease_token=NULL, lease_until=NULL
    WHERE ${owned} AND state IN ('draft', 'queued', 'running')`,
  experimentValues,
);
const claimExperiment = statement<'write', JobClaim, ClaimedRow>(
  'write', 'evaluation.claim-experiment', `UPDATE evaluation_experiments
    SET state='running', lease_token=$3, lease_until=clock_timestamp()+($4::integer*interval '1 millisecond')
    WHERE ${workspace} AND ${eligible} AND job_id=(SELECT job_id FROM evaluation_experiments
      WHERE ${workspace} AND ${eligible} AND ${supportsExecution} ORDER BY queued_at, job_id LIMIT 1)
    RETURNING ${viewColumns}, job_id, plan_json`,
  input => [...workspaceValues(input), input.leaseToken, input.leaseMs, input.runtimes.map(({ key, version }) => `${key}@${version}`)],
);
const renewExperiment = statement<'write', Job & { leaseMs: number }, never>(
  'write', 'evaluation.renew-experiment', `UPDATE evaluation_experiments
    SET lease_until=clock_timestamp()+($5::integer*interval '1 millisecond') WHERE ${ownsJob}`,
  input => [...jobValues(input), input.leaseMs],
);
const finishExperiment = statement<'write', JobCompletion, never>(
  'write', 'evaluation.finish-experiment', `UPDATE evaluation_experiments SET
    state=$5, completed_cases=$6, results_json=$7, error_id=$8, error_code=$9, lease_token=NULL, lease_until=NULL
    WHERE ${ownsJob}`,
  input => [
    ...jobValues(input), input.errorId ? 'failed' : 'completed',
    new Set(input.results.map(item => item.caseId)).size, JSON.stringify(input.results), input.errorId ?? null, input.errorCode ?? null,
  ],
);

function failure(code: string, category: ErrorCategory, safeMessage: string) {
  return new ApplicationError({ code, category, safeMessage, retryable: false });
}

function isUniqueViolation(error: unknown) {
  return hasStorageUniqueConflict(error);
}

function view(row: ViewRow): Experiment {
  return {
    id: row.experiment_id, name: row.name, plan: JSON.parse(row.view_plan_json) as Experiment['plan'],
    createdAt: new Date(row.created_at).toISOString(), state: row.state,
  };
}

async function readCreate(session: ReadSession, selector: OperationKey) {
  const [row] = await session.query(findCreated, selector);
  return row ? { experiment: view(row), requestDigest: row.request_digest } : undefined;
}

async function readReport(session: ReadSession, selector: OwnedExperiment): Promise<ExperimentReport | undefined> {
  const [row] = await session.query(findReport, selector);
  if (!row) return undefined;
  const experiment = view(row);
  const results = row.results_json ? JSON.parse(row.results_json) as CaseResult[] : [];
  if (!row.job_id || row.state === 'draft') return { experiment, results };
  return {
    experiment,
    job: {
      id: row.job_id, state: row.state, completedCases: row.completed_cases, totalCases: row.total_cases,
      ...(row.error_id ? { errorId: row.error_id } : {}),
      ...(row.error_code ? { errorCode: row.error_code } : {}),
    },
    results,
  };
}

async function readCopy(session: ReadSession, selector: OperationKey & { requestDigest: string }) {
  const [row] = await session.query(findCopied, selector);
  if (!row) return;
  if (!row.job_id || row.request_digest !== selector.requestDigest) {
    throw failure('EXPERIMENT_OPERATION_CONFLICT', 'conflict', '该操作编号已用于其他实验请求。');
  }
  return { id: row.experiment_id, runId: row.job_id };
}

function startReceipt(row: StartRow, id: string) {
  if (row.experiment_id !== id) throw failure('EXPERIMENT_OPERATION_CONFLICT', 'conflict', '该操作编号已用于启动其他实验。');
  return { id: row.job_id };
}

export function createExperimentRecords(runner: TransactionRunner<WorkspaceContext>, projectId: string): ExperimentRecords {
  const storage = registerTransactions(runner, 'workspace', 'evaluation.experiment');
  const createOperation = storage.transaction('create',
    async (
      session, _context,
      selector: OwnerScope & ExperimentWrite,
    ) => {
      const { rows: [row] } = await session.execute(insertExperiment, selector);
      return view(row);
    });
  const replayCreateOperation = storage.snapshot('replay-create',
    async (
      session, _context,
      selector: OwnerScope & ExperimentWrite,
      error: unknown,
      input: ExperimentWrite,
    ) => {
      const existing = await readCreate(session, selector);
      if (!existing) throw error;
      if (existing.requestDigest !== input.requestDigest) {
        throw failure('EXPERIMENT_OPERATION_CONFLICT', 'conflict', '该操作编号已用于其他实验请求。');
      }
      return existing.experiment;
    });
  const findCreateOperation = storage.snapshot('find-create',
    (
      session, _context,
      selector: OperationKey,
    ) =>
      readCreate(session, selector));
  const listOperation = storage.snapshot('list',
    async (session, _context, selector: OwnerScope) =>
      (await session.query(listExperiments, selector)).map(view));
  const reportOperation = storage.snapshot('report',
    (session, _context, selector: OwnedExperiment) =>
      readReport(session, selector));
  const renameOperation = storage.transaction('rename', async (session, context, id: string, name: string) => {
    const { rows: [row] } = await session.execute(renameExperiment, { ...scope(context), id, name });
    return row && view(row);
  });
  const startOperation = storage.transaction('start',
    async (
      session, _context,
      selector: OwnedExperiment & OperationKey,
      id: string,
      runId: string,
    ) => {
      const [row] = await session.lockRows(lockExperiment, selector, 'exclusive');
      if (!row) throw failure('EXPERIMENT_NOT_FOUND', 'not-found', '找不到该实验。');
      const [previous] = await session.query(findStart, selector);
      if (previous) return startReceipt(previous, id);
      const jobId = row.job_id ?? runId;
      if (!row.job_id) {
        if (row.state !== 'draft') throw failure('EXPERIMENT_STATE_CONFLICT', 'conflict', '当前状态无法启动实验。');
        const queued = await session.execute(queueExperiment, { ...selector, jobId });
        if (!queued.affectedRows) throw failure('EXPERIMENT_STATE_CONFLICT', 'conflict', '当前状态无法启动实验。');
      }
      await session.execute(insertStart, { ...selector, jobId });
      return { id: jobId };
    });
  const replayStartOperation = storage.snapshot('replay-start',
    async (
      session, _context,
      selector: OwnedExperiment & OperationKey,
      error: unknown,
      id: string,
    ) => {
      const [previous] = await session.query(findStart, selector);
      if (!previous) throw error;
      return startReceipt(previous, id);
    });
  const copyAndStartOperation = storage.transaction('copy-and-start',
    async (
      session, _context,
      selector: CopyOperation,
    ) => {
      const previous = await readCopy(session, selector);
      if (previous) return previous;
      const { rows: [copied] } = await session.execute(copyExperiment, selector);
      if (!copied) throw failure('EXPERIMENT_NOT_FOUND', 'not-found', '找不到该实验。');
      return { id: copied.experiment_id, runId: copied.job_id };
    });
  const replayCopyOperation = storage.snapshot('replay-copy',
    (
      session, _context,
      selector: CopyOperation,
    ) =>
      readCopy(session, selector));
  const cancelOperation = storage.transaction('cancel',
    async (session, _context, selector: OwnedExperiment) => {
      await session.execute(cancelExperiment, selector);
      return readReport(session, selector);
    });
  const claimOperation = storage.transaction('claim',
    async (
      session, _context,
      selector: JobClaim,
    ) => {
      const { rows: [row] } = await session.execute(claimExperiment, selector);
      return row ? {
        experiment: view(row), plan: JSON.parse(row.plan_json) as FrozenExperimentPlan, jobId: row.job_id,
      } : undefined;
    });
  const renewOperation = storage.transaction('renew',
    async (
      session, _context,
      selector: Job & { leaseMs: number },
    ) =>
      (await session.execute(renewExperiment, selector)).affectedRows === 1);
  const finishOperation = storage.transaction('finish',
    async (
      session, _context,
      selector: JobCompletion,
    ) =>
      (await session.execute(finishExperiment, selector)).affectedRows === 1);

  function scope(context: WorkspaceContext): OwnerScope {
    if (context.projectId !== projectId || context.workspaceId !== projectId || !context.principalId) {
      throw failure('PROJECT_FORBIDDEN', 'forbidden', '没有该项目的访问权限。');
    }
    return { projectId, workspaceId: context.workspaceId, ownerId: context.principalId };
  }

  return {
    async create(context, input) {
      const selector = { ...scope(context), ...input };
      try {
        return await createOperation(context, selector);
      } catch (error) {
        if (!isUniqueViolation(error)) throw error;
        return replayCreateOperation(context, selector, error, input);
      }
    },
    async findCreate(context, key) {
      const selector = { ...scope(context), key };
      return findCreateOperation(context, selector);
    },
    async list(context) {
      const selector = scope(context);
      return listOperation(context, selector);
    },
    async report(context, id) {
      const selector = { ...scope(context), id };
      return reportOperation(context, selector);
    },
    rename: renameOperation,
    async start(context, id, { runId, key }) {
      const selector = { ...scope(context), id, key };
      try {
        return await startOperation(context, selector, id, runId);
      } catch (error) {
        if (!isUniqueViolation(error)) throw error;
        return replayStartOperation(context, selector, error, id);
      }
    },
    async copyAndStart(context, id, input) {
      const selector = { ...scope(context), id, ...input };
      try {
        return await copyAndStartOperation(context, selector);
      } catch (error) {
        if (!isUniqueViolation(error)) throw error;
        const previous = await replayCopyOperation(context, selector);
        if (!previous) throw error;
        return previous;
      }
    },
    async cancel(context, id) {
      const selector = { ...scope(context), id };
      return cancelOperation(context, selector);
    },
    async claim(context, leaseToken, leaseMs, runtimes) {
      const selector = { ...scope(context), leaseToken, leaseMs, runtimes };
      return claimOperation(context, selector);
    },
    async renew(context, jobId, leaseToken, leaseMs) {
      const selector = { ...scope(context), jobId, leaseToken, leaseMs };
      return renewOperation(context, selector);
    },
    async finish(context, jobId, leaseToken, result) {
      const selector = { ...scope(context), jobId, leaseToken, ...result };
      return finishOperation(context, selector);
    },
  };
}
