import { notifyWork } from '../../foundation/storage/runtime/work-notifications';
import { registerTransactions } from '../../foundation/storage/runtime/operation-host';
import { randomUUID } from 'node:crypto';
import type { WorkspaceContext } from '../../foundation/common/context/call-context';
import { defineStatement as statement } from '../../foundation/storage/runtime/statements';
import type { ReadSession, TransactionRunner, WriteSession } from '../../foundation/storage/interfaces/transactional/session';
import { trajectoryError, trajectoryResultMissing, trajectoryRunMissing } from '../validation/trajectory-evaluation-input';
import { canRetryTrajectoryCase, customExecutionFailed } from '../application/trajectory-judge';
import { trajectoryDatasetVersion } from '../application/trajectory-views';
import type { DatasetVersion } from '../interfaces/dataset-service';
import type { TrajectoryResult, TrajectoryResultQuery, TrajectoryRunQuery } from '../interfaces/trajectory-evaluation-service';
import type {
  ClaimedTrajectory, StoredTrajectoryRun, TrajectoryEntry, TrajectoryKind, TrajectoryRecords,
} from '../interfaces/internal/trajectory-records';

interface Scope { projectId: string; workspaceId: string; ownerId: string; kind: TrajectoryKind }
type Run = Scope & { id: string };
type Job = Scope & { resultId: string };
type Lease = Job & { token: string };
type Operation = Scope & { key: string; digest: string };
type Metadata = { metadata_json: string };
interface StoredJob {
  result_id: string;
  run_id: string;
  owner_id: string;
  run_kind: TrajectoryKind;
  status: TrajectoryResult['status'];
  result_json: string;
  input_json: string;
  updated_at: string;
}
const owned = 'project_id=$1 AND workspace_id=$2 AND owner_id=$3 AND run_kind=$4';
const keyed = owned + ' AND run_id=$5';
const inProgress = " AND status IN ('pending','running')";
const scope = (c: WorkspaceContext, kind: TrajectoryKind): Scope =>
  ({ projectId: c.projectId, workspaceId: c.workspaceId, ownerId: c.principalId, kind });
const scopeValues = (s: Scope) => [s.projectId, s.workspaceId, s.ownerId, s.kind];
const runValues = (s: Run) => [...scopeValues(s), s.id];
const jobValues = (s: Job) => [...scopeValues(s), s.resultId];
const operationValues = (s: Operation) => [...scopeValues(s), s.key];
const ownedRun = 'SELECT metadata_json FROM evaluation_trajectory_runs WHERE ' + keyed;
const getRun = statement<'read', Run, Metadata>('read', 'trajectory.get-run', ownedRun, runValues);
const lockRun = statement<'lock', Run, Metadata>('lock', 'trajectory.lock-run', ownedRun, runValues);
const runList = statement<'read', Scope & TrajectoryRunQuery, Metadata>('read', 'trajectory.list-runs',
  'SELECT metadata_json FROM evaluation_trajectory_runs WHERE ' + owned +
  " AND ($5::text IS NULL OR metadata_json::json->>'skillName'=$5)" +
  " AND ($6::text IS NULL OR metadata_json::json->>'skillVersion'=$6)" +
  " AND ($7::text IS NULL OR metadata_json::json->>'taskScope'=$7)" +
  " AND (NOT $8::boolean OR metadata_json::json->>'autoWatch'='true')" +
  ' ORDER BY created_at DESC,run_id DESC LIMIT $9 OFFSET $10',
  s => [...scopeValues(s), s.skillName ?? null, s.skillVersion?.toString() ?? null, s.scope ?? null,
    s.autoWatchOnly ?? false, (s.limit ?? 50) + 1, s.offset ?? 0]);
const listEntries = statement<'read', Scope & TrajectoryResultQuery & { id?: string }, StoredJob>('read', 'trajectory.list-results',
  'SELECT * FROM evaluation_trajectory_jobs WHERE ' + owned +
  ' AND ($5::text IS NULL OR run_id=$5) AND ($6::text IS NULL OR task_id=$6)' +
  ' AND ($7::text IS NULL OR execution_id=$7 OR (execution_id IS NULL AND task_id=$7))' +
  ' AND ($8::text IS NULL OR dataset_id=$8) AND ($9::text IS NULL OR result_id=$9)' +
  ' ORDER BY created_at DESC,result_id DESC LIMIT $10',
  s => [...scopeValues(s), s.runId ?? null, s.taskId ?? null, s.executionId ?? null, s.datasetId ?? null, s.id ?? null, s.limit ?? 500]);
const listRunEntries = statement<'read', Run, StoredJob>('read', 'trajectory.read-run-results',
  'SELECT * FROM evaluation_trajectory_jobs WHERE ' + keyed + ' ORDER BY created_at DESC,result_id DESC', runValues);
const getDataset = statement<'read', Run & { revision: string }, { dataset_json: string }>('read', 'trajectory.get-dataset',
  'SELECT dataset_json FROM evaluation_trajectory_datasets WHERE ' + keyed + ' AND revision=$6', s => [...runValues(s), s.revision]);
const saveDataset = statement<'write', Run & { dataset: DatasetVersion }, never>('write', 'trajectory.save-dataset',
  'INSERT INTO evaluation_trajectory_datasets(project_id,workspace_id,owner_id,run_kind,run_id,revision,dataset_json)' +
  ' VALUES($1,$2,$3,$4,$5,$6,$7) ON CONFLICT DO NOTHING',
  s => [...runValues(s), s.dataset.revision, JSON.stringify(s.dataset)]);
const getOperation = statement<'read', Operation, { request_digest: string; response_id: string }>('read', 'trajectory.operation',
  'SELECT request_digest,response_id FROM evaluation_trajectory_operations WHERE ' + owned + ' AND operation_key=$5', operationValues);
const saveOperation = statement<'write', Operation & { responseId: string }, never>('write', 'trajectory.save-operation',
  'INSERT INTO evaluation_trajectory_operations(project_id,workspace_id,owner_id,run_kind,operation_key,request_digest,response_id)' +
  ' VALUES($1,$2,$3,$4,$5,$6,$7) ON CONFLICT DO NOTHING',
  s => [...operationValues(s), s.digest, s.responseId]);
const createRun = statement<'write', Run & { run: StoredTrajectoryRun }, never>('write', 'trajectory.create-run',
  'INSERT INTO evaluation_trajectory_runs(project_id,workspace_id,owner_id,run_kind,run_id,metadata_json,created_at)' +
  ' VALUES($1,$2,$3,$4,$5,$6,$7)', s => [...runValues(s), JSON.stringify(s.run), s.run.createdAt], { utcParams: [7] });
const createEntry = statement<'write', Run & TrajectoryEntry, never>('write', 'trajectory.create-result',
  'INSERT INTO evaluation_trajectory_jobs(project_id,workspace_id,owner_id,run_kind,run_id,result_id,dataset_id,case_id,task_id,execution_id,trace_id,status,result_json,input_json)' +
  ' VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)',
  ({ row, evidence, revision, spanId, artifact, referencePoints, frozenSkills, ...s }) => [...runValues(s), row.id, row.datasetId ?? null, row.caseId ?? null,
    row.taskId ?? null, row.executionId ?? null, row.traceId ?? null, row.status, JSON.stringify(row), JSON.stringify({ evidence, revision, spanId, artifact, referencePoints, frozenSkills })]);
const updateRun = statement<'write', Run & { run: StoredTrajectoryRun }, never>('write', 'trajectory.update-run',
  'UPDATE evaluation_trajectory_runs SET metadata_json=$6 WHERE ' + keyed, s => [...runValues(s), JSON.stringify(s.run)]);
const cancelEntries = statement<'write', Scope & { id?: string }, { run_id: string }>('write', 'trajectory.cancel',
  "UPDATE evaluation_trajectory_jobs SET status='cancelled',lease_token=NULL,lease_until=NULL,updated_at=clock_timestamp() WHERE " +
  owned + ' AND ($5::text IS NULL OR run_id=$5)' + inProgress + ' RETURNING run_id', s => [...scopeValues(s), s.id ?? null]);
const removeRun = statement<'write', Run, never>('write', 'trajectory.delete-run',
  'DELETE FROM evaluation_trajectory_runs WHERE ' + keyed, runValues);
type ResultSelector = Scope & { runId?: string; resultId?: string; taskId?: string };
const selectedJobs = owned + ' AND ($5::text IS NULL OR run_id=$5) AND ($6::text IS NULL OR result_id=$6) AND ($7::text IS NULL OR task_id=$7)';
const selectorValues = (s: ResultSelector) => [...scopeValues(s), s.runId ?? null, s.resultId ?? null, s.taskId ?? null];
const lockSelectedJobs = statement<'lock', ResultSelector, StoredJob>('lock', 'trajectory.lock-selected-results',
  'SELECT * FROM evaluation_trajectory_jobs WHERE ' + selectedJobs + ' ORDER BY result_id', selectorValues);
const removeEntries = statement<'write', ResultSelector, never>('write', 'trajectory.delete-results',
  'DELETE FROM evaluation_trajectory_jobs WHERE ' + selectedJobs + " AND status NOT IN ('pending','running')", selectorValues);
const resetEntry = statement<'write', Run & { resultId: string; status: TrajectoryResult['status'] }, never>('write', 'trajectory.retry-result',
  "UPDATE evaluation_trajectory_jobs SET status='pending',lease_token=NULL,lease_until=NULL,updated_at=clock_timestamp() WHERE " +
  keyed + ' AND result_id=$6 AND status=$7', s => [...runValues(s), s.resultId, s.status]);
const watcherList = statement<'read', Pick<Scope, 'projectId' | 'workspaceId'> & { offset: number }, Metadata & { owner_id: string }>('read', 'trajectory.watchers',
  "SELECT owner_id,metadata_json FROM evaluation_trajectory_runs WHERE project_id=$1 AND workspace_id=$2 AND run_kind='standalone'" +
  " AND metadata_json::json->>'autoWatch'='true' ORDER BY created_at,run_id LIMIT 10 OFFSET $3", s => [s.projectId, s.workspaceId, s.offset]);
const queued = "(status='pending' OR (status='running' AND lease_until<=clock_timestamp()))";
const claimJob = statement<'write', { projectId: string; workspaceId: string; token: string; leaseMs: number }, StoredJob>(
  'write', 'trajectory.claim',
  "UPDATE evaluation_trajectory_jobs SET status='running',lease_token=$3,lease_until=clock_timestamp()+($4::integer*interval '1 millisecond'),updated_at=clock_timestamp()" +
  ' WHERE project_id=$1 AND workspace_id=$2 AND ' + queued + ' AND (owner_id,run_kind,result_id)=' +
  ' (SELECT owner_id,run_kind,result_id FROM evaluation_trajectory_jobs WHERE project_id=$1 AND workspace_id=$2 AND ' + queued +
  ' ORDER BY created_at,result_id LIMIT 1) RETURNING *', s => [s.projectId, s.workspaceId, s.token, s.leaseMs]);
const leaseCondition = owned + " AND result_id=$5 AND status='running' AND lease_token=$6 AND lease_until>clock_timestamp()";
const pinSkillSnapshot = statement<'write', Lease & { input: string }, never>('write', 'trajectory.pin-skill-snapshot',
  'UPDATE evaluation_trajectory_jobs SET input_json=$7 WHERE ' + leaseCondition,
  s => [...jobValues(s), s.token, s.input]);
const renewLease = statement<'write', Lease & { leaseMs: number }, never>('write', 'trajectory.renew',
  "UPDATE evaluation_trajectory_jobs SET lease_until=clock_timestamp()+($7::integer*interval '1 millisecond') WHERE " +
  leaseCondition, s => [...jobValues(s), s.token, s.leaseMs]);
const finishJob = statement<'write', Lease & { row: TrajectoryResult }, never>('write', 'trajectory.finish',
  'UPDATE evaluation_trajectory_jobs SET status=$7,result_json=$8,lease_token=NULL,lease_until=NULL,updated_at=clock_timestamp() WHERE ' +
  leaseCondition, s => [...jobValues(s), s.token, s.row.status, JSON.stringify(s.row)]);

const busy = () => trajectoryError('TRAJECTORY_BUSY', 'conflict', '请先等待评测完成或取消运行。');
const conflict = () => trajectoryError('TRAJECTORY_IDEMPOTENCY_CONFLICT', 'conflict', '幂等键已用于其他轨迹评测请求。');
const metadata = (row: Metadata) => JSON.parse(row.metadata_json) as StoredTrajectoryRun;

function entry(row: StoredJob): TrajectoryEntry {
  const value = JSON.parse(row.result_json) as TrajectoryResult;
  const active = row.status === 'pending' || row.status === 'running';
  return { ...JSON.parse(row.input_json), row: { ...value, status: row.status, updatedAt: new Date(row.updated_at).toISOString(),
    ...(active && { trajectoryScore: undefined, resultEvaluationScore: undefined, diagnostic: undefined, reasonText: undefined,
      errorMessage: undefined, rootCauseStep: undefined, deviationSteps: undefined, dimensionScores: undefined, rawAnalysis: undefined,
      customEvaluations: undefined, customEvaluationScore: undefined }) } };
}

async function replay(session: ReadSession, key: Operation) {
  const [prior] = await session.query(getOperation, key);
  if (!prior) return;
  if (prior.request_digest !== key.digest) throw conflict();
  return prior.response_id;
}

async function reserve(session: WriteSession, key: Operation, responseId: string) {
  if ((await session.execute(saveOperation, { ...key, responseId })).affectedRows) return;
  return replay(session, key);
}

async function requireLockedRun(session: WriteSession, key: Run) {
  const [record] = await session.lockRows(lockRun, key, 'exclusive');
  if (!record) throw trajectoryRunMissing();
  return metadata(record);
}

async function saveExperimentDataset(session: WriteSession, target: Run, run: StoredTrajectoryRun) {
  if (target.kind !== 'experiment') return;
  const current = (await session.query(listRunEntries, target)).map(entry);
  await session.execute(saveDataset, { ...target, dataset: trajectoryDatasetVersion(run, current) });
}

export function createTrajectoryRecords(runner: TransactionRunner<WorkspaceContext>): TrajectoryRecords {
  const storage = registerTransactions(runner, 'workspace', 'evaluation.trajectory');
  const replayOperation = storage.snapshot('replay',
    (session, context, kind: TrajectoryKind, key: string, digest: string) =>
      replay(session, { ...scope(context, kind), key, digest }));
  const submitOperation = storage.transaction('submit',
    async (
      session, context,
      kind: TrajectoryKind,
      run: StoredTrajectoryRun,
      key: string,
      digest: string,
      append: boolean,
      entries: readonly TrajectoryEntry[],
    ) => {
      const target = { ...scope(context, kind), id: run.runId };
      const prior = await reserve(session, { ...target, key, digest }, run.runId);
      if (prior) return prior;
      if (!append) {
        await session.execute(createRun, { ...target, run });
        await session.executeMany(createEntry, entries.map(value => ({ ...target, ...value })));
        await saveExperimentDataset(session, target, run);
        if (entries.length) await notifyWork(session, 'trajectory');
        return run.runId;
      }
      const current = await requireLockedRun(session, target);
      if (JSON.stringify(current.evaluatorIds) !== JSON.stringify(run.evaluatorIds)) {
        throw trajectoryError('TRAJECTORY_EVALUATORS_CHANGED', 'conflict', '追加 Trace 时必须沿用原评估器。');
      }
      // Task submissions keep their original key when the resolved execution ID is added.
      const targetKey = ({ row }: TrajectoryEntry) =>
        JSON.stringify([row.taskId, row.taskId ? undefined : row.executionId, row.datasetId, row.caseId]);
      const existing = (await session.query(listRunEntries, target)).map(entry);
      const activeTargets = new Set(existing.filter(({ row }) => row.status !== 'failed').map(targetKey));
      const unseen = entries.filter(value => !activeTargets.has(targetKey(value)));
      if (existing.length + unseen.length > 500) throw trajectoryError('TRAJECTORY_CASE_LIMIT', 'capacity', '每次轨迹评测最多保存 500 项结果。');
      await session.executeMany(createEntry, unseen.map(value => ({ ...target, ...value })));
      await saveExperimentDataset(session, target, current);
      if (unseen.length) await notifyWork(session, 'trajectory');
      return run.runId;
    });
  const listRunsOperation = storage.snapshot('list-runs',
    async (
      session, _context,
      key: { skillName?: string; skillVersion?: number; scope?: string; includeRunId?: string; autoWatchOnly?: boolean; excludeGrayscale?: boolean; latestByCase?: boolean; limit?: number; offset?: number; projectId: string; workspaceId: string; ownerId: string; kind: TrajectoryKind; },
      query: TrajectoryRunQuery,
    ) => {
      const found = await session.query(runList, key);
      const limit = query.limit ?? 50;
      const page = found.slice(0, limit).map(metadata);
      if (query.includeRunId && !page.some(item => item.runId === query.includeRunId)) {
        const [included] = await session.query(getRun, { ...key, id: query.includeRunId });
        if (included) page.unshift(metadata(included));
      }
      return { metadata: page, hasMore: found.length > limit };
    });
  const getRunOperation = storage.snapshot('get-run', async (session, context, kind: TrajectoryKind, id: string) => {
    const [row] = await session.query(getRun, { ...scope(context, kind), id });
    return row && metadata(row);
  });
  const listEntriesOperation = storage.snapshot('list-entries',
    async (session, context, kind: TrajectoryKind, query: TrajectoryResultQuery, id: string | undefined) => {
      const key = scope(context, kind);
      const rows = query.runId && !id && !query.limit && !query.taskId && !query.executionId && !query.datasetId
        ? await session.query(listRunEntries, { ...key, id: query.runId }) : await session.query(listEntries, { ...key, ...query, id });
      return rows.map(entry);
    });
  const readDatasetOperation = storage.snapshot('read-dataset',
    async (session, context, kind: TrajectoryKind, id: string, revision: string) => {
      const [row] = await session.query(getDataset, { ...scope(context, kind), id, revision });
      return row && JSON.parse(row.dataset_json) as DatasetVersion;
    });
  const cancelOperation = storage.transaction('cancel',
    async (session, context, kind: TrajectoryKind, id: string | undefined) => {
      const key = scope(context, kind);
      if (id) await requireLockedRun(session, { ...key, id });
      const changed = await session.execute(cancelEntries, { ...key, id });
      return { cancelledEvalRows: changed.affectedRows, abortedEvalRuns: new Set(changed.rows.map(row => row.run_id)).size };
    });
  const deleteRunOperation = storage.transaction('delete-run',
    async (session, context, kind: TrajectoryKind, id: string, allowActive: boolean) => {
      const key = { ...scope(context, kind), id };
      await requireLockedRun(session, key);
      const rows = await session.query(listRunEntries, key);
      if (!allowActive && rows.some(row => ['pending', 'running'].includes(row.status))) throw busy();
      await session.execute(removeRun, key);
      return rows.length;
    });
  const deleteEntriesOperation = storage.transaction('delete-entries',
    async (
      session, context,
      kind: TrajectoryKind,
      selector: { runId?: string; taskId?: string; resultId?: string; },
    ) => {
      const key = scope(context, kind);
      const match = { ...key, ...selector };
      const target = selector.runId ? { ...key, id: selector.runId } : undefined;
      const run = target && await requireLockedRun(session, target);
      if ((await session.lockRows(lockSelectedJobs, match, 'exclusive')).some(row => ['pending', 'running'].includes(row.status))) throw busy();
      const { affectedRows } = await session.execute(removeEntries, match);
      if (affectedRows && target && run) await saveExperimentDataset(session, target, run);
      return affectedRows;
    });
  const retryOperation = storage.transaction('retry',
    async (session, context, kind: TrajectoryKind, id: string, resultId: string, key: string, digest: string) => {
      const target = { ...scope(context, kind), id, resultId };
      const prior = await reserve(session, { ...target, key, digest }, resultId);
      if (prior) return prior;
      const run = await requireLockedRun(session, target);
      const [job] = await session.lockRows(lockSelectedJobs, { ...target, runId: id }, 'exclusive');
      if (!job) throw trajectoryResultMissing();
      const { row, evidence } = entry(job);
      if (!evidence) throw trajectoryError('TRAJECTORY_EVIDENCE_REQUIRED', 'conflict', '请先补齐 Trace 和参考用例证据。');
      if (!canRetryTrajectoryCase(run.evaluatorIds, row)) {
        throw trajectoryError('TRAJECTORY_RETRY_NOT_ALLOWED', 'conflict', '只有部分评测、失败或取消的用例可以重评。');
      }
      await session.execute(resetEntry, { ...target, status: job.status });
      await notifyWork(session, 'trajectory');
      return resultId;
    });
  const updateWatchOperation = storage.transaction('update-watch',
    async (session, context, id: string, watchedAgent: string, autoWatch: boolean) => {
      const key = { ...scope(context, 'standalone'), id };
      const current = await requireLockedRun(session, key);
      await session.execute(updateRun, { ...key, run: { ...current, watchedAgent, autoWatch,
        watchEnabledAt: autoWatch ? current.autoWatch && current.watchEnabledAt || new Date().toISOString() : undefined } });
    });
  const listWatchersOperation = storage.snapshot('list-watchers',
    async (session, context, offset: number) =>
      (await session.query(watcherList, { ...context, offset }))
      .map(row => ({ owner: row.owner_id, run: metadata(row) })));
  const appendWatchedOperation = storage.transaction('append-watched',
    async (session, context, runId: string, value: TrajectoryEntry) => {
      const key = { ...scope(context, 'standalone'), id: runId };
      const [row] = await session.lockRows(lockRun, key, 'exclusive');
      if (!row || !metadata(row).autoWatch) return false;
      const results = await session.query(listRunEntries, key);
      if (results.length >= 500 || results.some(row => entry(row).row.traceId === value.row.traceId)) return false;
      return (await session.execute(createEntry, { ...key, ...value })).affectedRows > 0;
    });
  const claimOperation = storage.transaction('claim',
    async (session, context, token: string, leaseMs: number) => {
      const { rows: [row] } = await session.execute(claimJob, { ...context, token, leaseMs });
      if (!row) return;
      const [run] = await session.query(getRun, { ...scope(context, row.run_kind), ownerId: row.owner_id, id: row.run_id });
      if (!run) throw trajectoryRunMissing();
      const previous = JSON.parse(row.result_json) as TrajectoryResult;
      return { ...entry(row), ...(previous.customEvaluations?.some(customExecutionFailed) && { previous }), kind: row.run_kind, owner: row.owner_id, token, definition: metadata(run) };
    });
  const pinSkillsOperation = storage.transaction('pin-skill-snapshot',
    async (session, context, claim: ClaimedTrajectory, frozenSkills: NonNullable<TrajectoryEntry['frozenSkills']>) => {
      const { row, owner, kind, token, definition, previous: _previous, ...input } = claim;
      return (await session.execute(pinSkillSnapshot, { ...scope(context, kind), ownerId: owner, resultId: row.id, token,
        input: JSON.stringify({ ...input, frozenSkills }) })).affectedRows > 0;
    });
  const renewOperation = storage.transaction('renew',
    async (session, context, claim: ClaimedTrajectory, leaseMs: number) =>
      (await session.execute(renewLease, {
      ...scope(context, claim.kind), ownerId: claim.owner, resultId: claim.row.id, token: claim.token, leaseMs,
    })).affectedRows > 0);
  const finishOperation = storage.transaction('finish',
    async (session, context, claim: ClaimedTrajectory, row: TrajectoryResult) =>
      (await session.execute(finishJob, {
      ...scope(context, claim.kind), ownerId: claim.owner, resultId: claim.row.id, token: claim.token, row,
    })).affectedRows > 0);

  return {
    operation: replayOperation,
    submit(context, kind, run, entries, key, digest, append) {
      return submitOperation(context, kind, run, key, digest, append, entries);
    },
    async listRuns(context, kind, query) {
      const key = { ...scope(context, kind), ...query };
      return listRunsOperation(context, key, query);
    },
    run: getRunOperation,
    entries: listEntriesOperation,
    readDataset: readDatasetOperation,
    cancel: cancelOperation,
    deleteRun: deleteRunOperation,
    deleteEntries: deleteEntriesOperation,
    retry: retryOperation,
    async watch(context, id, watchedAgent, autoWatch) {
      await updateWatchOperation(context, id, watchedAgent, autoWatch);
    },
    watchers: listWatchersOperation,
    appendWatched: appendWatchedOperation,
    claim(context, leaseMs) {
      const token = randomUUID();
      return claimOperation(context, token, leaseMs);
    },
    pinSkills: pinSkillsOperation,
    renew: renewOperation,
    finish: finishOperation,
  };
}
