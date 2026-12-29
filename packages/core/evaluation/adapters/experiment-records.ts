import { pendingTraceLink } from '../application/experiment-trace-links';
import { readTraceLinks, traceSchedule, type TraceSchedule } from './experiment-trace-links';
import { notifyWork } from '../../foundation/storage/runtime/work-notifications';
import { registerTransactions } from '../../foundation/storage/runtime/operation-host';
import { hasStorageUniqueConflict } from '../../foundation/storage/runtime/transaction-failure';
import type { WorkspaceContext } from '../../foundation/common/context/call-context';
import type { ErrorCategory } from '../../foundation/common/errors/error-code';
import { isEnterpriseEvaluationAgent } from '../../foundation/device-protocol/evaluation-execution';
import { ApplicationError } from '../../foundation/common/errors/runtime';
import { defineStatement as statement } from '../../foundation/storage/runtime/statements';
import type { ReadSession, TransactionRunner } from '../../foundation/storage/interfaces/transactional/session';
import { experimentBaselineKey, experimentBaselinePoint } from '../application/experiment-baseline';
import { summarizeExperimentList } from '../application/experiment-list';
import { countCompletedCases, resultKey, sameExperimentEvaluator } from '../application/experiment-case-progress';
import { managedExperimentResultId } from '../application/experiment-management';
import { experimentView } from '../application/experiment-records';
import type { ExperimentRecords, ExperimentWrite } from '../interfaces/internal/experiment-records';
import type { CaseResult, Experiment, ExperimentPlan, ExperimentReport, FrozenExperimentPlan, OrdinaryCaseExecution, OrdinaryExperimentTraceSource } from '../interfaces/experiment-service';
import { readRetryViews } from './experiment-retry-postgresql';
import { activateExperimentWatch, experimentWatchEnabled } from './experiment-watch-postgresql';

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

interface ListRow extends ViewRow {
  total_cases: number;
  results_json: string | null;
  target_agent: string | null;
  watch_mode: boolean;
}

interface ReportRow extends ViewRow, TraceSchedule {
  case_progress_json: string | null;
  job_id: string | null;
  completed_cases: number;
  total_cases: number;
  results_json: string | null;
  error_id: string | null;
  error_code: string | null;
}

interface BaselineRow extends ViewRow {
  case_ids: string | null;
  total_cases: number;
}

interface BaselineScoreRow {
  experiment_id: string;
  case_id: string;
  evaluator_key: string;
  evaluator_version: string;
  score: number;
}

interface ClaimedRow extends ViewRow {
  job_id: string;
  owner_id: string;
  plan_json: string;
  results_json: string | null;
  case_progress_json: string | null;
}

interface StartRow {
  experiment_id: string;
  job_id: string;
}

type OwnedExperiment = OwnerScope & { id: string };
type OperationKey = OwnerScope & { key: string };
type Job = WorkspaceScope & { jobId: string; leaseToken: string };
type JobClaim = WorkspaceScope & { leaseToken: string; leaseMs: number; runtimes: readonly { key: string; version: string }[] };
type CaseCheckpoint = Job & { caseId: string; results: readonly CaseResult[]; caseOrder: ReadonlyMap<string, number> };
type JobCompletion = Job & { errorId?: string; errorCode?: string };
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
const ownsCheckpoint = `${ownsJob} AND completed_cases<total_cases`;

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
  ], { utcParams: [10] },
);
const findCreated = statement<'read', OperationKey, ViewRow & { request_digest: string }>(
  'read', 'evaluation.find-experiment-create', `SELECT ${viewColumns}, request_digest
    FROM evaluation_experiments WHERE ${owner} AND create_key=$4`,
  operationValues,
);
const listExperiments = statement<'read', OwnerScope & { ids?: readonly string[] }, ListRow>(
  'read', 'evaluation.list-experiments', `SELECT ${viewColumns}, total_cases,
      CASE WHEN state IN ('completed','failed') THEN results_json ELSE NULL END AS results_json,
      (${experimentWatchEnabled}) AS watch_mode,
      (SELECT r.target_agent FROM evaluation_dataset_revisions r
        WHERE r.project_id=e.project_id AND r.workspace_id=e.workspace_id AND r.owner_id=e.owner_id
          AND r.dataset_id=e.view_plan_json::json->'dataset'->>'id'
          AND r.revision::text=e.view_plan_json::json->'dataset'->>'revision') AS target_agent
    FROM evaluation_experiments e WHERE ${owner} AND deleted_at IS NULL
      AND ($4::varchar[] IS NULL OR experiment_id=ANY($4::varchar[]))
    ORDER BY created_at DESC, experiment_id DESC LIMIT 100`,
  input => [...ownerValues(input), input.ids ?? null],
);
const listScoreAdjustments = statement<'read', OwnerScope & { ids: string[] }, { result_id: string; score: string }>(
  'read', 'evaluation.experiment-list-adjustments', `SELECT result_id, score FROM evaluation_experiment_score_adjustments
    WHERE ${owner} AND experiment_id=ANY($4::varchar[])`,
  input => [...ownerValues(input), input.ids],
);
const findReport = statement<'read', OwnedExperiment, ReportRow>(
  'read', 'evaluation.experiment-report', `SELECT ${viewColumns}, job_id, completed_cases, total_cases, results_json, error_id, error_code, case_progress_json, trace_links_json, trace_link_due_ms
    FROM evaluation_experiments WHERE ${owned}`,
  experimentValues,
);
const listBaselineCandidates = statement<'read', OwnedExperiment & {
  plan: ExperimentPlan; totalCases: number;
}, BaselineRow>(
  'read', 'evaluation.experiment-baseline-candidates',
  `WITH current_experiment AS (
      SELECT created_at AS cutoff FROM evaluation_experiments WHERE ${owned}
    )
    SELECT ${viewColumns}, total_cases,
      CASE WHEN $5='score_only' THEN NULL ELSE (
        SELECT jsonb_agg(item->>'id')::text FROM jsonb_array_elements(e.plan_json::jsonb->'cases') AS c(item)
      ) END AS case_ids
    FROM evaluation_experiments e CROSS JOIN current_experiment
    WHERE ${owner} AND deleted_at IS NULL AND state='completed'
      AND (created_at<cutoff OR (created_at=cutoff AND experiment_id<=$4))
      AND view_plan_json::json->>'mode'=$5 AND total_cases=$6
      AND view_plan_json::json->'dataset'->>'id' IS NOT DISTINCT FROM $7
      AND view_plan_json::json->'dataset'->>'revision' IS NOT DISTINCT FROM $8
      AND view_plan_json::json->'dataset'->>'digest' IS NOT DISTINCT FROM $9
    ORDER BY created_at DESC, experiment_id DESC LIMIT 200`,
  input => [...experimentValues(input), input.plan.mode, input.totalCases,
    input.plan.dataset?.id ?? null, input.plan.dataset?.revision ?? null, input.plan.dataset?.digest ?? null], {
    sql: `WITH current_experiment AS ( SELECT created_at AS cutoff
      FROM evaluation_experiments
      WHERE project_id=$1 AND workspace_id=$2 AND owner_id=$3 AND experiment_id=$4 AND deleted_at IS NULL ) SELECT experiment_id, name, view_plan_json, created_at, state, total_cases, CASE WHEN $5='score_only' THEN NULL ELSE ( SELECT JSON_ARRAYAGG(item.id
      ORDER BY item.idx)
      FROM JSON_TABLE(e.plan_json,'$.cases[*]' COLUMNS(idx FOR ORDINALITY,id VARCHAR(512) PATH '$.id')) item ) END AS case_ids
      FROM evaluation_experiments e
      CROSS JOIN current_experiment
      WHERE project_id=$1 AND workspace_id=$2 AND owner_id=$3 AND deleted_at IS NULL AND state='completed' AND (created_at<cutoff OR (created_at=cutoff AND experiment_id<=$4)) AND view_plan_json::json->>'mode'=$5 AND total_cases=$6 AND view_plan_json::json->'dataset'->>'id' IS NOT DISTINCT
      FROM $7 AND view_plan_json::json->'dataset'->>'revision' IS NOT DISTINCT
      FROM $8 AND view_plan_json::json->'dataset'->>'digest' IS NOT DISTINCT
      FROM $9
      ORDER BY created_at DESC, experiment_id DESC LIMIT 200`
  },
);
const listBaselineScores = statement<'read', OwnerScope & { ids: string[] }, BaselineScoreRow>(
  'read', 'evaluation.experiment-baseline-scores',
  `SELECT experiment_id, result->>'caseId' AS case_id, result->'evaluator'->>'key' AS evaluator_key,
      result->'evaluator'->>'version' AS evaluator_version, (result->>'score')::double precision AS score
    FROM evaluation_experiments e
      CROSS JOIN jsonb_array_elements(e.results_json::jsonb) AS r(result)
    WHERE ${owner} AND deleted_at IS NULL AND state='completed' AND experiment_id=ANY($4::varchar[])
      AND result->>'status'='scored'`,
  input => [...ownerValues(input), input.ids], {
    sql: `SELECT experiment_id, result->>'caseId' AS case_id, result->'evaluator'->>'key' AS evaluator_key, result->'evaluator'->>'version' AS evaluator_version, (result->>'score')::double precision AS score
      FROM evaluation_experiments e
      CROSS JOIN JSON_TABLE(e.results_json,'$[*]' COLUMNS(result JSON PATH '$')) AS r
      WHERE project_id=$1 AND workspace_id=$2 AND owner_id=$3 AND deleted_at IS NULL AND state='completed' AND experiment_id=ANY($4::varchar[]) AND result->>'status'='scored'`
  },
);

const enterpriseTraceSourceRows = statement<'read', OwnerScope, Pick<ClaimedRow, 'plan_json' | 'results_json' | 'case_progress_json'>>(
  'read', 'evaluation.ordinary-enterprise-trace-sources',
  `SELECT plan_json,results_json,case_progress_json FROM evaluation_experiments
    WHERE ${owner} AND deleted_at IS NULL
      AND view_plan_json::json->>'mode'='device_execute_then_score'
      AND view_plan_json::json->'deviceSelection'->>'platform'='openjiuwen'
      AND (view_plan_json::json->'deviceSelection'->>'agent' LIKE 'jiuwen-ee-%'
        OR view_plan_json::json->'deviceSelection'->>'agent'='jiuwenswarm-enterprise')
      AND (results_json IS NOT NULL OR case_progress_json IS NOT NULL)
    ORDER BY created_at DESC,experiment_id DESC`,
  ownerValues,
);

export function createOrdinaryExperimentTraceSourceReader(runner: TransactionRunner<WorkspaceContext>) {
  return registerTransactions(runner, 'workspace', 'evaluation.experiment').snapshot('enterprise-trace-sources',
    async (db, context, traceIds?: readonly string[]): Promise<OrdinaryExperimentTraceSource[]> => {
      const selected = traceIds && new Set(traceIds);
      if (selected?.size === 0) return [];
      const rows = await db.query(enterpriseTraceSourceRows, { ...context, ownerId: context.principalId });
      const sources = new Map<string, OrdinaryExperimentTraceSource>();
      const ambiguous = new Set<string>();
      for (const row of rows) {
        const results = (JSON.parse(row.results_json ?? 'null') ?? []) as CaseResult[];
        const progress = (JSON.parse(row.case_progress_json ?? 'null') ?? {}) as Record<string, OrdinaryCaseExecution>;
        const links = [...results.map(item => [item.caseId, item.traceId] as const),
          ...Object.entries(progress).map(([caseId, item]) => [caseId, item.traceId] as const)]
          .filter(([, traceId]) => traceId && /^[a-f0-9]{32}$/.test(traceId) && (!selected || selected.has(traceId)));
        if (!links.length) continue;
        const plan = JSON.parse(row.plan_json) as FrozenExperimentPlan;
        if (plan.mode !== 'device_execute_then_score' || !isEnterpriseEvaluationAgent(plan.deviceSelection.agent)) continue;
        const agentId = plan.deviceSelection.agent;
        const inputs = new Map(plan.cases.map(item => [item.id, item.input]));
        for (const [caseId, traceId] of links) {
          const input = inputs.get(caseId);
          if (!traceId || !input) continue;
          const previous = sources.get(traceId);
          if (!previous) sources.set(traceId, { traceId, agentId, agentLabel: plan.agentLabel, input });
          else if (previous.agentId !== agentId || previous.input !== input) ambiguous.add(traceId);
        }
      }
      return [...sources.values()].filter(item => !ambiguous.has(item.traceId));
    });
}
const renameExperiment = statement<'write', OwnedExperiment & { name: string }, ViewRow>(
  'write', 'evaluation.rename-experiment', `UPDATE evaluation_experiments SET name=$5 WHERE ${owned} RETURNING ${viewColumns}`,
  input => [...experimentValues(input), input.name],
);
type StartTarget = { state: Experiment['state']; job_id: string | null };
const targetSql = `SELECT state, job_id FROM evaluation_experiments WHERE ${owned}`;
const findTarget = statement<'read', OwnedExperiment, StartTarget>(
  'read', 'evaluation.find-start-target', targetSql, experimentValues,
);
const lockExperiment = statement<'lock', OwnedExperiment, StartTarget>(
  'lock', 'evaluation.lock-experiment', targetSql, experimentValues,
);
type CopyOperation = OwnedExperiment & {
  copyId: string; name: string; createdAt: string; runId: string; key: string; requestDigest: string;
};
const copyExperiment = statement<'write', CopyOperation, StartRow>(
  'write', 'evaluation.copy-and-queue-experiment', `INSERT INTO evaluation_experiments
    (project_id, workspace_id, owner_id, experiment_id, name, plan_json, view_plan_json, create_key,
      request_digest, created_at, state, job_id, queued_at, execution_target, runtime_version, total_cases, case_progress_json)
    SELECT project_id, workspace_id, owner_id, $5, $6, plan_json, view_plan_json, $7,
      $8, $9, 'queued', $10, clock_timestamp(), execution_target, runtime_version, total_cases, '{}'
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
    SET state='queued', case_progress_json='{}', job_id=$5, queued_at=clock_timestamp()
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
    SET state='cancelled', lease_token=NULL, lease_until=NULL, trace_links_json=NULL, trace_link_due_ms=NULL
    WHERE ${owned} AND state IN ('draft', 'queued', 'running')`,
  experimentValues,
);
const claimExperiment = statement<'write', JobClaim, ClaimedRow>(
  'write', 'evaluation.claim-experiment', `UPDATE evaluation_experiments
    SET state='running', lease_token=$3, lease_until=clock_timestamp()+($4::integer*interval '1 millisecond')
    WHERE ${workspace} AND ${eligible} AND job_id=(SELECT job_id FROM evaluation_experiments
      WHERE ${workspace} AND ${eligible} AND ${supportsExecution} ORDER BY queued_at, job_id LIMIT 1)
    RETURNING ${viewColumns}, job_id, owner_id, plan_json, results_json, case_progress_json`,
  input => [...workspaceValues(input), input.leaseToken, input.leaseMs, input.runtimes.map(({ key, version }) => `${key}@${version}`)],
);
const renewExperiment = statement<'write', Job & { leaseMs: number }, never>(
  'write', 'evaluation.renew-experiment', `UPDATE evaluation_experiments
    SET lease_until=clock_timestamp()+($5::integer*interval '1 millisecond') WHERE ${ownsJob}`,
  input => [...jobValues(input), input.leaseMs],
);
const lockProgress = statement<'lock', Job, { case_progress_json: string | null }>(
  'lock', 'evaluation.lock-case-progress', `SELECT case_progress_json FROM evaluation_experiments WHERE ${ownsJob}`, jobValues);
const writeProgress = statement<'write', Job & { json: string }, never>(
  'write', 'evaluation.write-case-progress', `UPDATE evaluation_experiments SET case_progress_json=$5 WHERE ${ownsJob}`,
  q => [...jobValues(q), q.json]);
const lockCheckpoint = statement<'lock', CaseCheckpoint, TraceSchedule & { results_json: string | null; case_progress_json: string | null }>(
  'lock', 'evaluation.lock-experiment-checkpoint', `SELECT results_json, case_progress_json, trace_links_json, trace_link_due_ms FROM evaluation_experiments WHERE ${ownsCheckpoint}`,
  jobValues,
);
const checkpointExperimentCase = statement<'write', CaseCheckpoint & TraceSchedule & { resultsJson: string; progressJson: string | null }, never>(
  'write', 'evaluation.checkpoint-experiment-case', `UPDATE evaluation_experiments
    SET completed_cases=completed_cases+1, results_json=$5, case_progress_json=$6, trace_links_json=$7, trace_link_due_ms=$8
    WHERE ${ownsCheckpoint}`,
  input => [...jobValues(input), input.resultsJson, input.progressJson, input.trace_links_json, input.trace_link_due_ms],
);
const finishExperiment = statement<'write', JobCompletion, never>(
  'write', 'evaluation.finish-experiment', `UPDATE evaluation_experiments SET
    state=$5, error_id=$6, error_code=$7, results_json=COALESCE(results_json, '[]'), lease_token=NULL, lease_until=NULL
    WHERE ${ownsJob} AND ($6::varchar IS NOT NULL OR completed_cases=total_cases)`,
  input => [...jobValues(input), input.errorId ? 'failed' : 'completed', input.errorId ?? null, input.errorCode ?? null],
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

async function readBaseline(
  session: ReadSession, selector: OwnedExperiment, experiment: Experiment, totalCases: number, results: ExperimentReport['results'],
) {
  const current = experimentBaselinePoint(experiment, totalCases, results, experiment.id);
  if (!current) return undefined;
  const rows = await session.query(listBaselineCandidates, { ...selector, plan: experiment.plan, totalCases });
  const baselineKey = (row: BaselineRow, plan: ExperimentPlan) =>
    experimentBaselineKey(plan, row.case_ids ? JSON.parse(row.case_ids) as string[] : []);
  const currentRow = rows.find(row => row.experiment_id === experiment.id);
  if (!currentRow) return [current];
  const key = baselineKey(currentRow, experiment.plan);
  const historical = rows.filter(row => row.experiment_id !== experiment.id)
    .map(row => ({ row, experiment: view(row) })).filter(item => baselineKey(item.row, item.experiment.plan) === key).slice(0, 49);
  if (!historical.length) return [current];
  const ids = historical.map(item => item.row.experiment_id);
  const scores = await session.query(listBaselineScores, { ...selector, ids });
  const retries = await readRetryViews(session, selector, ids);
  const adjustments = await session.query(listScoreAdjustments, { ...selector, ids });
  const adjusted = new Map(adjustments.map(item => [item.result_id, Number(item.score)]));
  const grouped = new Map<string, BaselineScoreRow[]>();
  for (const result of scores) {
    if (retries.get(result.experiment_id)?.published.get(resultKey({ caseId: result.case_id,
      evaluator: { key: result.evaluator_key, version: result.evaluator_version } })) === false) continue;
    const items = grouped.get(result.experiment_id) ?? [];
    items.push(result);
    grouped.set(result.experiment_id, items);
  }
  const points = historical.flatMap(item => {
    const point = experimentBaselinePoint(item.experiment, item.row.total_cases, (grouped.get(item.experiment.id) ?? []).map(row => {
      const result = { caseId: row.case_id, evaluator: { key: row.evaluator_key, version: row.evaluator_version } };
      return { ...result, status: 'scored', score: row.score, humanScore: adjusted.get(managedExperimentResultId(item.experiment.id, result)) };
    }), experiment.id);
    return point ? [point] : [];
  });
  return [...points.reverse(), current];
}

async function readReport(session: ReadSession, selector: OwnedExperiment, includeBaseline = false): Promise<ExperimentReport | undefined> {
  const [row] = await session.query(findReport, selector);
  if (!row) return undefined;
  const experiment = view(row);
  const rawResults = row.results_json ? JSON.parse(row.results_json) as CaseResult[] : [];
  const adjustments = rawResults.some(result => result.status === 'scored')
    ? await session.query(listScoreAdjustments, { ...selector, ids: [row.experiment_id] }) : [];
  const scores = new Map(adjustments.map(item => [item.result_id, Number(item.score)]));
  const retries = (await readRetryViews(session, selector, [selector.id])).get(selector.id);
  const results = rawResults.filter(result => {
    if (retries?.published.get(resultKey(result)) === false) return false;
    const retry = retries?.cases.get(result.caseId);
    if (result.status === 'scored' || !retry || (retry.state !== 'queued' && retry.state !== 'running')) return true;
    return !retry.evaluators?.some(ref => sameExperimentEvaluator(ref, result.evaluator));
  }).map(result => {
    const humanScore = scores.get(managedExperimentResultId(row.experiment_id, result));
    return result.status === 'scored' && humanScore !== undefined ? { ...result, humanScore } : result;
  });
  if (!row.job_id || row.state === 'draft') return { experiment, results };
  const progress = JSON.parse(row.case_progress_json ?? '{}') as Record<string, OrdinaryCaseExecution>;
  for (const caseId of retries?.cases.keys() ?? []) delete progress[caseId];
  const pendingIds = new Set(readTraceLinks(row, Date.now()).map(link => link.caseId));
  for (const id of pendingIds) {
    if (Object.hasOwn(progress, id)) progress[id] = { ...progress[id], traceLinkPending: true };
  }
  const completedCases = countCompletedCases(experiment.plan.evaluators, results, retries);
  // The latest operation may have succeeded for a different evaluator on the same case.
  for (const [caseId, retry] of retries?.cases ?? []) {
    if (retry.state !== 'completed' || !retry.progress) continue;
    const traceId = results.find(result => result.caseId === caseId && result.traceId)?.traceId;
    const current = { ...retry.progress, ...(pendingIds.has(caseId) && { traceLinkPending: true }),
      ...(traceId && { traceId, traceUnavailable: false }) };
    retries?.cases.set(caseId, { ...retry, progress: current });
    const pending = experiment.plan.evaluators.flatMap(evaluator => {
      const error = retries?.failed.get(resultKey({ caseId, evaluator }));
      return error ? [{ evaluator, error }] : [];
    });
    if (!pending.length) continue;
    const { code, message } = pending[0].error;
    retries?.cases.set(caseId, { ...retry, progress: { ...current, phase: 'evaluation', failed: true,
      failure: { code, message }, evaluators: [...retry.progress.evaluators,
        ...pending.map(({ evaluator }) => ({ ...evaluator, state: 'failed' as const }))] } });
  }
  const baselineTrend = includeBaseline ? await readBaseline(session, selector, experiment, row.total_cases, results) : undefined;
  return {
    experiment: { ...experiment, listSummary: summarizeExperimentList(
      row.state === 'failed' || (row.state === 'completed' && results.length < rawResults.length) ? 'partial' : row.state,
      row.total_cases, results, result => result.status === 'scored' ? scores.get(managedExperimentResultId(row.experiment_id, result)) : undefined) },
    job: {
      id: row.job_id, state: row.state, ...(row.case_progress_json && { caseProgress: progress }),
      ...(retries && { caseRetries: Object.fromEntries(retries.cases) }), completedCases, totalCases: row.total_cases,
      ...(row.error_id ? { errorId: row.error_id } : {}),
      ...(row.error_code ? { errorCode: row.error_code } : {}),
    },
    results,
    ...(pendingIds.size > 0 && { traceLinksPending: true }),
    ...(baselineTrend && { baselineTrend }),
  };
}

function requireTarget(row: StartTarget | undefined) {
  if (!row) throw failure('EXPERIMENT_NOT_FOUND', 'not-found', '找不到该实验。');
  return row;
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

async function inspectStart(session: ReadSession, selector: OwnedExperiment & OperationKey, target: StartTarget) {
  const [previous] = await session.query(findStart, selector);
  if (previous) return { kind: 'replay', receipt: startReceipt(previous, selector.id) } as const;
  if (target.job_id) return { kind: 'register-key' } as const;
  if (target.state !== 'draft') throw failure('EXPERIMENT_STATE_CONFLICT', 'conflict', '当前状态无法启动实验。');
  return { kind: 'queue' } as const;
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
    async (session, _context, selector: OwnerScope & { ids?: readonly string[] }) => {
      const rows = await session.query(listExperiments, selector);
      const ids = rows.filter(row => row.results_json).map(row => row.experiment_id);
      const retries = await readRetryViews(session, selector, ids);
      const adjustments = ids.length ? await session.query(listScoreAdjustments, { ...selector, ids }) : [];
      const scores = new Map(adjustments.map(row => [row.result_id, Number(row.score)]));
      return rows.map(row => {
        const raw = JSON.parse(row.results_json ?? '[]') as CaseResult[];
        const results = raw.filter(result => retries.get(row.experiment_id)?.published.get(resultKey(result)) !== false);
        const experiment = view(row);
        const agentName = experiment.plan.mode === 'device_execute_then_score' ? experiment.plan.deviceSelection.agent
          : row.target_agent || (experiment.plan.mode === 'execute_then_score' ? experiment.plan.executionTarget : undefined);
        const watchMode = experiment.plan.mode === 'score_only' && experiment.plan.watch !== undefined && Boolean(row.watch_mode);
        const partial = row.state === 'failed' || (row.state === 'completed' && results.length < raw.length);
        const belowMax = experiment.plan.mode === 'score_only' && row.state === 'completed' ? new Set<string>() : undefined;
        const listSummary = summarizeExperimentList(partial ? 'partial' : row.state, row.total_cases, results, result => {
          const adjusted = scores.get(managedExperimentResultId(row.experiment_id, result));
          if (belowMax && result.status === 'scored' && result.maximum > result.minimum &&
              (adjusted ?? result.score) < result.maximum) belowMax.add(result.caseId);
          return adjusted;
        });
        return { ...experiment, listSummary: { ...listSummary, watchMode, ...(agentName && { agentName }),
          ...(belowMax && { belowMaxCaseCount: belowMax.size }) } };
      });
    });
  const reportOperation = storage.snapshot('report',
    (session, _context, selector: OwnedExperiment, includeBaseline: boolean) =>
      readReport(session, selector, includeBaseline));
  const renameOperation = storage.transaction('rename', async (session, context, id: string, name: string) => {
    const { rows: [row] } = await session.execute(renameExperiment, { ...scope(context), id, name });
    return row && view(row);
  });
  // Release the snapshot before grading preparation. Recheck under lock when dispatching.
  const inspectStartOperation = storage.snapshot('inspect-start',
    async (session, _context, selector: OwnedExperiment & OperationKey) => {
      const [row] = await session.query(findTarget, selector);
      return inspectStart(session, selector, requireTarget(row));
    });
  const startOperation = storage.transaction('start',
    async (
      session, _context,
      selector: OwnedExperiment & OperationKey,
      runId: string,
    ) => {
      const [row] = await session.lockRows(lockExperiment, selector, 'exclusive');
      const action = await inspectStart(session, selector, requireTarget(row));
      if (action.kind === 'replay') return action.receipt;
      const jobId = row.job_id ?? runId;
      if (!row.job_id) {
        const queued = await session.execute(queueExperiment, { ...selector, jobId });
        if (!queued.affectedRows) throw failure('EXPERIMENT_STATE_CONFLICT', 'conflict', '当前状态无法启动实验。');
        await activateExperimentWatch(session, selector);
        await notifyWork(session, 'ordinary-experiment');
      }
      await session.execute(insertStart, { ...selector, jobId });
      return { id: jobId };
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
      await notifyWork(session, 'ordinary-experiment');
      return { id: copied.experiment_id, runId: copied.job_id };
    });
  const replayCopyOperation = storage.snapshot('replay-copy',
    async (session, _context, selector: OwnedExperiment & OperationKey & { requestDigest: string }) => {
      const [row] = await session.query(findTarget, selector);
      requireTarget(row);
      return readCopy(session, selector);
    });
  const cancelOperation = storage.transaction('cancel',
    async (session, _context, selector: OwnedExperiment) => {
      const cancelled = await session.execute(cancelExperiment, selector);
      if (cancelled.affectedRows) await notifyWork(session, 'device-execution');
      return readReport(session, selector);
    });
  const claimOperation = storage.transaction('claim',
    async (
      session, _context,
      selector: JobClaim,
    ) => {
      const { rows: [row] } = await session.execute(claimExperiment, selector);
      if (!row) return;
      const results = JSON.parse(row.results_json ?? '[]') as CaseResult[];
      const progress = JSON.parse(row.case_progress_json ?? '{}') as Record<string, OrdinaryCaseExecution>;
      return {
        experiment: view(row), plan: JSON.parse(row.plan_json) as FrozenExperimentPlan, jobId: row.job_id, ownerId: row.owner_id,
        savedCaseIds: [...new Set(results.map(result => result.caseId))],
        failedCaseIds: Object.keys(progress).filter(id => progress[id].failed),
        caseProgress: progress,
      };
    });
  const renewOperation = storage.transaction('renew',
    async (
      session, _context,
      selector: Job & { leaseMs: number },
    ) =>
      (await session.execute(renewExperiment, selector)).affectedRows === 1);
  const progressOperation = storage.transaction('case-progress', async (session, _context, q: Job, caseId: string, progress: OrdinaryCaseExecution) => {
    const [row] = await session.lockRows(lockProgress, q, 'exclusive');
    if (!row) return false;
    const previous = row.case_progress_json ? JSON.parse(row.case_progress_json) as Record<string, OrdinaryCaseExecution> : {};
    return (await session.execute(writeProgress, { ...q, json: JSON.stringify({ ...previous, [caseId]: progress }) })).affectedRows === 1;
  });
  const checkpointOperation = storage.transaction('checkpoint-case',
    async (session, _context, selector: CaseCheckpoint) => {
      const [row] = await session.lockRows(lockCheckpoint, selector, 'exclusive');
      if (!row) return false;
      const completed = row.results_json ? JSON.parse(row.results_json) as CaseResult[] : [];
      if (!selector.results.length || selector.results.some(row => row.caseId !== selector.caseId)) {
        throw new Error('Case checkpoint requires matching evaluation results');
      }
      if (completed.some(row => row.caseId === selector.caseId)) return true;
      // Grades arrive out of order. Keep reports in the frozen dataset order, including after takeover.
      const { caseOrder } = selector;
      const resultsJson = JSON.stringify([...completed, ...selector.results].sort((a, b) =>
        (caseOrder.get(a.caseId) ?? caseOrder.size) - (caseOrder.get(b.caseId) ?? caseOrder.size)));
      let progressJson = row.case_progress_json;
      const caseId = selector.results[0]?.caseId;
      if (caseId && progressJson) {
        const progress = JSON.parse(progressJson) as Record<string, OrdinaryCaseExecution>;
        if (Object.hasOwn(progress, caseId)) {
          const failure = selector.results.find(row => row.status === 'unscored' && row.failureCode);
          const { actualOutput: _output, partialResults: _results, ...caseProgress } = progress[caseId];
          progress[caseId] = { ...caseProgress, updatedAt: new Date().toISOString(),
            ...(failure?.status === 'unscored' && failure.failureCode && {
              failed: true, failure: { code: failure.failureCode, message: failure.reason },
            }) };
          progressJson = JSON.stringify(progress);
        }
      }
      const now = Date.now();
      const pending = readTraceLinks(row, now);
      const link = pendingTraceLink(selector.results, now);
      if (link) pending.push(link);
      return (await session.execute(checkpointExperimentCase, {
        ...selector, resultsJson, progressJson, ...traceSchedule(pending),
      })).affectedRows === 1;
    });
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
    async list(context, ids) {
      return listOperation(context, { ...scope(context), ids });
    },
    async report(context, id, includeBaseline = false) {
      const selector = { ...scope(context), id };
      return reportOperation(context, selector, includeBaseline);
    },
    rename: renameOperation,
    async inspectStart(context, id, key) {
      return inspectStartOperation(context, { ...scope(context), id, key });
    },
    async findCopy(context, id, key, requestDigest) {
      return replayCopyOperation(context, { ...scope(context), id, key, requestDigest });
    },
    async start(context, id, { runId, key }) {
      const selector = { ...scope(context), id, key };
      try {
        return await startOperation(context, selector, runId);
      } catch (error) {
        if (!isUniqueViolation(error)) throw error;
        const action = await inspectStartOperation(context, selector);
        if (action.kind !== 'replay') throw error;
        return action.receipt;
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
    async recordCaseProgress(context, jobId, leaseToken, caseId, progress) {
      return progressOperation(context, { ...scope(context), jobId, leaseToken }, caseId, progress);
    },
    async checkpointCase(context, jobId, leaseToken, caseId, results, caseOrder) {
      return checkpointOperation(context, { ...scope(context), jobId, leaseToken, caseId, results, caseOrder });
    },
    async finish(context, jobId, leaseToken, result) {
      const selector = { ...scope(context), jobId, leaseToken, ...result };
      return finishOperation(context, selector);
    },
  };
}
