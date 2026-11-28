import type { WorkspaceContext } from '../../foundation/common/context/call-context';
import type { ErrorCategory } from '../../foundation/common/errors/error-code';
import { ApplicationError } from '../../foundation/common/errors/runtime';
import { defineStatement as statement } from '../../foundation/storage/adapters/transactional/postgresql/session';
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
const workspaceValues = (input: WorkspaceScope) => [input.projectId, input.workspaceId];
const ownerValues = (input: OwnerScope) => [...workspaceValues(input), input.ownerId];
const experimentValues = (input: OwnedExperiment) => [...ownerValues(input), input.id];
const operationValues = (input: OperationKey) => [...ownerValues(input), input.key];
const jobValues = (input: Job) => [...workspaceValues(input), input.jobId, input.leaseToken];
const workspace = 'project_id=$1 AND workspace_id=$2';
const owner = `${workspace} AND owner_id=$3`;
const owned = `${owner} AND experiment_id=$4`;
const viewColumns = 'experiment_id, name, view_plan_json, created_at, state';
const eligible = "(state='queued' OR (state='running' AND lease_until<=clock_timestamp()))";
const supportsExecution = '(execution_target IS NULL OR (execution_target=$5::varchar AND runtime_version=$6::varchar))';
const ownsJob = `${workspace} AND job_id=$3 AND state='running' AND lease_token=$4 AND lease_until>clock_timestamp()`;

const insertExperiment = statement<'write', OwnerScope & ExperimentWrite, ViewRow>(
  'write', 'evaluation.insert-experiment', `INSERT INTO evaluation_experiments
    (project_id, workspace_id, owner_id, experiment_id, name, plan_json, view_plan_json,
      create_key, request_digest, created_at, total_cases, execution_target, runtime_version)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) RETURNING ${viewColumns}`,
  input => [
    ...ownerValues(input), input.id, input.name, JSON.stringify(input.plan),
    JSON.stringify(experimentView({ ...input, state: 'draft' }).plan),
    input.key, input.requestDigest, input.createdAt, input.plan.cases.length,
    input.plan.mode === 'execute_then_score' ? input.plan.executionTarget : null,
    input.plan.mode === 'execute_then_score' ? input.plan.runtimeVersion : null,
  ],
);
const findCreated = statement<'read', OperationKey, ViewRow & { request_digest: string }>(
  'read', 'evaluation.find-experiment-create', `SELECT ${viewColumns}, request_digest
    FROM evaluation_experiments WHERE ${owner} AND create_key=$4`,
  operationValues,
);
const listExperiments = statement<'read', OwnerScope, ViewRow>(
  'read', 'evaluation.list-experiments', `SELECT ${viewColumns}
    FROM evaluation_experiments WHERE ${owner} ORDER BY created_at DESC, experiment_id DESC LIMIT 100`,
  ownerValues,
);
const findReport = statement<'read', OwnedExperiment, ReportRow>(
  'read', 'evaluation.experiment-report', `SELECT ${viewColumns}, job_id, completed_cases, total_cases, results_json, error_id, error_code
    FROM evaluation_experiments WHERE ${owned}`,
  experimentValues,
);
const lockExperiment = statement<'lock', OwnedExperiment, { state: Experiment['state']; job_id: string | null }>(
  'lock', 'evaluation.lock-experiment', `SELECT state, job_id FROM evaluation_experiments WHERE ${owned}`,
  experimentValues,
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
const claimExperiment = statement<'write', WorkspaceScope & {
  leaseToken: string; leaseMs: number; runtime?: { key: string; version: string };
}, ClaimedRow>(
  'write', 'evaluation.claim-experiment', `UPDATE evaluation_experiments
    SET state='running', lease_token=$3, lease_until=clock_timestamp()+($4::integer*interval '1 millisecond')
    WHERE ${workspace} AND ${eligible} AND job_id=(SELECT job_id FROM evaluation_experiments
      WHERE ${workspace} AND ${eligible} AND ${supportsExecution} ORDER BY queued_at, job_id LIMIT 1)
    RETURNING ${viewColumns}, job_id, plan_json`,
  input => [...workspaceValues(input), input.leaseToken, input.leaseMs, input.runtime?.key ?? null, input.runtime?.version ?? null],
);
const renewExperiment = statement<'write', Job & { leaseMs: number }, never>(
  'write', 'evaluation.renew-experiment', `UPDATE evaluation_experiments
    SET lease_until=clock_timestamp()+($5::integer*interval '1 millisecond') WHERE ${ownsJob}`,
  input => [...jobValues(input), input.leaseMs],
);
const finishExperiment = statement<'write', Job & { results: CaseResult[]; errorId?: string; errorCode?: string }, never>(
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
  return (error as { code?: string } | undefined)?.code === '23505';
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

function startReceipt(row: StartRow, id: string) {
  if (row.experiment_id !== id) throw failure('EXPERIMENT_OPERATION_CONFLICT', 'conflict', '该操作编号已用于启动其他实验。');
  return { id: row.job_id };
}

export function createExperimentRecords(runner: TransactionRunner<WorkspaceContext>, projectId: string): ExperimentRecords {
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
        return await runner.transaction(context, async session => {
          const { rows: [row] } = await session.execute(insertExperiment, selector);
          return view(row);
        });
      } catch (error) {
        if (!isUniqueViolation(error)) throw error;
        return runner.read(context, async session => {
          const existing = await readCreate(session, selector);
          if (!existing) throw error;
          if (existing.requestDigest !== input.requestDigest) {
            throw failure('EXPERIMENT_OPERATION_CONFLICT', 'conflict', '该操作编号已用于其他实验请求。');
          }
          return existing.experiment;
        });
      }
    },
    async findCreate(context, key) {
      const selector = { ...scope(context), key };
      return runner.read(context, session => readCreate(session, selector));
    },
    async list(context) {
      const selector = scope(context);
      return runner.read(context, async session => (await session.query(listExperiments, selector)).map(view));
    },
    async report(context, id) {
      const selector = { ...scope(context), id };
      return runner.read(context, session => readReport(session, selector));
    },
    async start(context, id, { runId, key }) {
      const selector = { ...scope(context), id, key };
      try {
        return await runner.transaction(context, async session => {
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
      } catch (error) {
        if (!isUniqueViolation(error)) throw error;
        return runner.read(context, async session => {
          const [previous] = await session.query(findStart, selector);
          if (!previous) throw error;
          return startReceipt(previous, id);
        });
      }
    },
    async cancel(context, id) {
      const selector = { ...scope(context), id };
      return runner.transaction(context, async session => {
        await session.execute(cancelExperiment, selector);
        return readReport(session, selector);
      });
    },
    async claim(context, leaseToken, leaseMs, runtime) {
      const selector = { ...scope(context), leaseToken, leaseMs, runtime };
      return runner.transaction(context, async session => {
        const { rows: [row] } = await session.execute(claimExperiment, selector);
        return row ? {
          experiment: view(row), plan: JSON.parse(row.plan_json) as FrozenExperimentPlan, jobId: row.job_id,
        } : undefined;
      });
    },
    async renew(context, jobId, leaseToken, leaseMs) {
      const selector = { ...scope(context), jobId, leaseToken, leaseMs };
      return runner.transaction(context, async session => (await session.execute(renewExperiment, selector)).affectedRows === 1);
    },
    async finish(context, jobId, leaseToken, result) {
      const selector = { ...scope(context), jobId, leaseToken, ...result };
      return runner.transaction(context, async session => (await session.execute(finishExperiment, selector)).affectedRows === 1);
    },
  };
}
