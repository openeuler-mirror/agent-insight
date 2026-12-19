import { notifyWork } from '../../foundation/storage/runtime/work-notifications';
import { registerTransactions } from '../../foundation/storage/runtime/operation-host';
import type { WorkspaceContext } from '../../foundation/common/context/call-context';
import { defineStatement as statement } from '../../foundation/storage/runtime/statements';
import type { ReadSession, TransactionRunner, WriteSession } from '../../foundation/storage/interfaces/transactional/session';
import { benchmarkError } from '../validation/benchmark-input';
import type {
  BenchmarkCaseLocator, NativeBenchmarkCase, NativeBenchmarkExperiment, NativeBenchmarkRecords, NativeHarborPreparation, NativePreparationRecord,
} from '../interfaces/internal/benchmark-native-records';
import type { BenchmarkEnvironment, BenchmarkExperiment, BenchmarkSkillRef } from '../interfaces/benchmark-service';
import { settledBenchmarkStates } from '../application/benchmark';

type Owned = { projectId: string; workspaceId: string; principalId: string };
type Select = Owned & { id: string };
type CaseWrite = Select & { experimentId: string; clientId: string; row: NativeBenchmarkCase };
type TextRow = { record_json: string };
type LocatedRow = { run_id: string; experiment_id: string; workspace_id: string; owner_id: string; client_id: string };
const owner = 'project_id=$1 AND workspace_id=$2 AND owner_id=$3';
const exp = owner + ' AND experiment_id=$4';
const experimentTable = 'benchmark_native_experiments';
const preparationTable = 'benchmark_native_preparations';
const caseTable = 'benchmark_native_cases';
const values = (c: Owned) => [c.projectId, c.workspaceId, c.principalId];
const selected = (c: Select) => [...values(c), c.id];
const experimentRead = `SELECT record_json FROM ${experimentTable} WHERE ${exp}`;
const caseRead = `SELECT record_json FROM ${caseTable} WHERE ${owner} AND run_id=$4`;
const caseList = `SELECT record_json FROM ${caseTable} WHERE ${exp} ORDER BY created_at,run_id`;
const locate = `SELECT run_id,experiment_id,workspace_id,owner_id,client_id FROM ${caseTable} WHERE project_id=$1`;

const readExperiment = statement<'read', Select, TextRow>('read', 'benchmark.experiment-read', experimentRead, selected);
const lockExperiment = statement<'lock', Select, TextRow>('lock', 'benchmark.experiment-lock', experimentRead, selected);
const listExperiments = statement<'read', Owned & { ids?: readonly string[]; skill?: BenchmarkSkillRef }, TextRow>('read', 'benchmark.experiment-list',
  `SELECT record_json FROM ${experimentTable} WHERE ${owner}
    AND (record_json::jsonb->>'deletedAt') IS NULL
    AND ($4::varchar[] IS NULL OR experiment_id=ANY($4::varchar[]))
    AND ($5::text IS NULL OR (record_json::jsonb->'experiment'->'plan'->'agentSkill'->>'name'=$5
      AND CAST(record_json::jsonb->'experiment'->'plan'->'agentSkill'->>'version' AS TEXT)=$6))
    ORDER BY created_at DESC,experiment_id LIMIT 200`,
  c => [...values(c), c.ids ?? null, c.skill?.name ?? null, c.skill?.version.toString() ?? null]);
type BaselineRow = {
  experiment_id: string;
  experiment_json: string;
  value: number;
  scored_cases: number;
  total_cases: number;
};
const baseline = statement<'read', Owned & { experiment: BenchmarkExperiment }, BaselineRow>(
  'read', 'benchmark.experiment-baseline',
  `WITH current_experiment AS (
      SELECT created_at AS cutoff FROM ${experimentTable} WHERE ${exp}
    ), comparable AS (
      SELECT experiment_id, record_json::jsonb->'experiment' AS experiment, created_at
      FROM ${experimentTable} CROSS JOIN current_experiment
      WHERE ${owner} AND (created_at<cutoff OR (created_at=cutoff AND experiment_id<=$4))
        AND (record_json::jsonb->>'runId') IS NOT NULL
        AND COALESCE(record_json::jsonb->>'cancelled', 'false')<>'true'
        AND (record_json::jsonb->>'deletedAt') IS NULL
        AND (record_json::jsonb->'experiment'->'plan'->'reliability') IS NULL
        AND (record_json::jsonb->'experiment'->'plan'->'agentSkill') IS NULL
        AND record_json::jsonb->'experiment'->'plan'->'dataset'=$5::jsonb
        AND record_json::jsonb->'experiment'->'plan'->>'adapterKey'=$6
        AND record_json::jsonb->'experiment'->'plan'->>'evaluatorKey'=$7
        AND jsonb_array_length(record_json::jsonb->'experiment'->'plan'->'caseIds')=$8
        AND record_json::jsonb->'experiment'->'plan'->'caseIds' @> $9::jsonb
      ORDER BY created_at DESC, experiment_id DESC LIMIT 200
    ), aggregates AS (
      SELECT e.experiment_id,
        AVG((c.record_json::jsonb->'result'->>'score')::double precision) FILTER (WHERE c.state='evaluated') AS value,
        COUNT(c.record_json::jsonb->'result'->>'score') FILTER (WHERE c.state='evaluated')::int AS scored_cases,
        COUNT(*)::int AS total_cases
      FROM comparable e JOIN ${caseTable} c ON e.experiment_id=c.experiment_id
      WHERE c.project_id=$1 AND c.workspace_id=$2 AND c.owner_id=$3
        AND (c.record_json::jsonb->>'superseded') IS NULL
      GROUP BY e.experiment_id
      HAVING COUNT(*)=$8 AND COUNT(*) FILTER (WHERE c.state=ANY($10::varchar[]))=$8
    )
    SELECT e.experiment::text AS experiment_json, a.* FROM comparable e
    JOIN aggregates a ON e.experiment_id=a.experiment_id WHERE a.value IS NOT NULL
    ORDER BY e.created_at DESC, e.experiment_id DESC LIMIT 50`,
  c => {
    const { id, plan } = c.experiment;
    return [...values(c), id, JSON.stringify(plan.dataset), plan.adapterKey, plan.evaluatorKey,
      plan.caseIds.length, JSON.stringify(plan.caseIds), settledBenchmarkStates];
  }, {
    sql: `WITH current_experiment AS ( SELECT created_at AS cutoff
      FROM benchmark_native_experiments
      WHERE project_id=$1 AND workspace_id=$2 AND owner_id=$3 AND experiment_id=$4 ), comparable AS ( SELECT experiment_id, record_json::jsonb->'experiment' AS experiment, created_at
      FROM benchmark_native_experiments
      CROSS JOIN current_experiment
      WHERE project_id=$1 AND workspace_id=$2 AND owner_id=$3 AND (created_at<cutoff OR (created_at=cutoff AND experiment_id<=$4)) AND record_json::jsonb->>'runId' IS NOT NULL AND COALESCE(record_json::jsonb->>'cancelled', 'false')<>'true' AND JSON_VALUE(record_json,'$.deletedAt') IS NULL AND JSON_EQUALS(JSON_EXTRACT(record_json,'$.experiment.plan.dataset'),$5) AND record_json::jsonb->'experiment'->'plan'->>'adapterKey'=$6 AND record_json::jsonb->'experiment'->'plan'->>'evaluatorKey'=$7 AND jsonb_array_length(record_json::jsonb->'experiment'->'plan'->'caseIds')=$8 AND JSON_CONTAINS(JSON_EXTRACT(record_json,'$.experiment.plan.caseIds'),$9)
      ORDER BY created_at DESC, experiment_id DESC LIMIT 200 ), aggregates AS ( SELECT e.experiment_id, AVG(IF(c.state='evaluated',CAST(JSON_VALUE(c.record_json,'$.result.score') AS DOUBLE),NULL)) AS value, COUNT(IF(c.state='evaluated',JSON_VALUE(c.record_json,'$.result.score'),NULL))::int AS scored_cases, COUNT(*)::int AS total_cases
      FROM comparable e JOIN benchmark_native_cases c ON e.experiment_id=c.experiment_id
      WHERE c.project_id=$1 AND c.workspace_id=$2 AND c.owner_id=$3 AND JSON_VALUE(c.record_json,'$.superseded') IS NULL
      GROUP BY e.experiment_id HAVING COUNT(*)=$8 AND COUNT(IF(c.state=ANY($10::varchar[]),1,NULL))=$8 ) SELECT e.experiment::text AS experiment_json, a.*
      FROM comparable e JOIN aggregates a ON e.experiment_id=a.experiment_id
      WHERE a.value IS NOT NULL
      ORDER BY e.created_at DESC, e.experiment_id DESC LIMIT 50`
  },
);
const findByKey = statement<'read', Select, TextRow & { create_digest: string }>('read', 'benchmark.experiment-receipt',
  `SELECT create_digest,record_json FROM ${experimentTable} WHERE ${owner} AND create_key=$4`, selected);
const addExperiment = statement<'write', Select & { key: string; hash: string; row: NativeBenchmarkExperiment }, never>('write',
  'benchmark.experiment-create', `INSERT INTO ${experimentTable} (project_id,workspace_id,owner_id,experiment_id,create_key,create_digest,record_json,created_at)
  VALUES ($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT (project_id,workspace_id,owner_id,create_key) DO NOTHING`,
  c => [...selected(c), c.key, c.hash, JSON.stringify(c.row), c.row.experiment.createdAt], { utcParams: [8] });
const saveExperiment = statement<'write', Select & { row: NativeBenchmarkExperiment }, never>('write', 'benchmark.experiment-save',
  `UPDATE ${experimentTable} SET record_json=$5 WHERE ${exp}`, c => [...selected(c), JSON.stringify(c.row)]);
const readPreparation = statement<'read', Select, TextRow>('read', 'benchmark.prepare-read',
  `SELECT record_json FROM ${preparationTable} WHERE ${owner} AND preparation_id=$4`, selected);
const addPreparation = statement<'write', Select & { payload: string }, never>('write', 'benchmark.prepare-save',
  `INSERT INTO ${preparationTable} (project_id,workspace_id,owner_id,preparation_id,record_json)
    VALUES ($1,$2,$3,$4,$5) ON CONFLICT (project_id,workspace_id,owner_id,preparation_id) DO NOTHING`,
  c => [...selected(c), c.payload]);
const lockPreparation = statement<'lock', Select, TextRow>('lock', 'benchmark.prepare-lock',
  `SELECT record_json FROM ${preparationTable} WHERE ${owner} AND preparation_id=$4`, selected);
const savePreparation = statement<'write', Select & { row: NativePreparationRecord }, never>('write', 'benchmark.prepare-update',
  `UPDATE ${preparationTable} SET record_json=$5 WHERE ${owner} AND preparation_id=$4`, c => [...selected(c), JSON.stringify(c.row)]);
const preparationClient = "(record_json::jsonb->'harbor'->>'clientId')";
const runnablePreparation = (at: string) =>
  `record_json::jsonb->'preparation'->>'state'='checking'
   AND (record_json::jsonb->'harbor'->>'expiresAt')::bigint>${at}
   AND COALESCE((record_json::jsonb->'harbor'->>'offeredUntil')::bigint,0)<=${at}`;
const pendingPreparation = statement<'read', Owned & { clientId: string; at: number }, { preparation_id: string }>('read',
  'benchmark.prepare-pending', `SELECT preparation_id FROM ${preparationTable} WHERE ${owner} AND ${preparationClient}=$4
   AND ${runnablePreparation('$5')} ORDER BY preparation_id LIMIT 1`, c => [...values(c), c.clientId, c.at]);
const preparationClients = statement<'read', Pick<Owned, 'projectId' | 'workspaceId'> & { clients: readonly string[]; at: number },
  { client_id: string }>('read', 'benchmark.prepare-clients',
  `SELECT DISTINCT ${preparationClient} AS client_id FROM ${preparationTable}
   WHERE project_id=$1 AND workspace_id=$2 AND ${preparationClient}=ANY($3::varchar[]) AND ${runnablePreparation('$4')}`,
  c => [c.projectId, c.workspaceId, c.clients, c.at]);
const listCases = statement<'read', Select, TextRow>('read', 'benchmark.cases-list', caseList, selected);
const lockCases = statement<'lock', Select, TextRow>('lock', 'benchmark.cases-lock', caseList, selected);
const readCase = statement<'read', Select, TextRow>('read', 'benchmark.case-read', caseRead, selected);
const lockCase = statement<'lock', Select, TextRow>('lock', 'benchmark.case-lock', caseRead, selected);
const addCase = statement<'write', CaseWrite, never>('write', 'benchmark.case-create',
  `INSERT INTO ${caseTable} (project_id,workspace_id,owner_id,run_id,experiment_id,client_id,state,available_at,record_json)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
  c => [...selected(c), c.experimentId, c.clientId, c.row.result.runStatus, new Date(c.row.availableAt), JSON.stringify(c.row)], { utcParams: [8] });
const saveCase = statement<'write', Select & { row: NativeBenchmarkCase }, never>('write', 'benchmark.case-save',
  `UPDATE ${caseTable} SET state=$5,available_at=$6,evaluation_id=$7,record_json=$8,harbor_resume_at=$9 WHERE ${owner} AND run_id=$4`,
  c => {
    const job = c.row.harborJob;
    const resumeAt = job && !job.finish ? job.recovery?.expiresAt ?? c.row.deviceDelivery?.leaseExpiresAt ?? c.row.executionDeadline : undefined;
    return [...selected(c), c.row.result.runStatus, new Date(c.row.availableAt), c.row.result.evaluation?.evaluationId ?? null,
      JSON.stringify(c.row), resumeAt === undefined ? null : new Date(resumeAt)];
  }, { utcParams: [6, 9] });
const byRun = statement<'read', { projectId: string; id: string }, LocatedRow>('read', 'benchmark.run-locate',
  locate + ' AND run_id=$2', c => [c.projectId, c.id]);
const byEvaluation = statement<'read', { projectId: string; id: string }, LocatedRow>('read', 'benchmark.evaluation-locate',
  locate + ' AND evaluation_id=$2', c => [c.projectId, c.id]);
const activeExecution = "'dispatching','running_agent','collecting','uploading','cleaning'";
const selectDevice = `SELECT c.run_id,c.experiment_id,c.workspace_id,c.owner_id,c.client_id FROM ${caseTable} c`;
const clientScope = 'c.project_id=$1 AND c.workspace_id=$2 AND c.owner_id=$3 AND c.client_id=$4';
const sameClient = 'a.project_id=c.project_id AND a.workspace_id=c.workspace_id AND a.owner_id=c.owner_id AND a.client_id=c.client_id';
const delivery = (alias: string) => `(${alias}record_json::jsonb->'deviceDelivery')`;
const acknowledged = (alias: string) => `(${alias}record_json::jsonb->'deviceDelivery'->>'acknowledgedAt')`;
const harborAnchor = "(c.record_json::jsonb->>'harborAnchorId')";
const harborLeader = "(c.record_json::jsonb->'harborJob')";
function socketCandidate(at: string, parallel: string) {
  return `(c.state='pending' OR (c.state='dispatching' AND ${delivery('c.')} IS NOT NULL
    AND ${acknowledged('c.')} IS NULL AND c.available_at<=${at}))
    AND (c.record_json::jsonb->>'superseded') IS NULL
    AND (${parallel} OR NOT EXISTS (SELECT 1 FROM ${caseTable} a WHERE ${sameClient} AND a.state IN (${activeExecution})
      AND (${delivery('a.')} IS NULL OR ${acknowledged('a.')} IS NOT NULL OR a.available_at>${at})))`;
}
const forSocket = statement<'read', Owned & { clientId: string; at: number; harbor: boolean; parallel: boolean }, LocatedRow>('read', 'benchmark.socket-find',
  `${selectDevice} WHERE ${clientScope} AND ${socketCandidate('$5', '$7')}
    AND (CASE WHEN $6 THEN ${harborLeader} IS NOT NULL ELSE ${harborAnchor} IS NULL END)
    ORDER BY (c.state='pending'),c.created_at,c.run_id LIMIT 1`, c => [...values(c), c.clientId, new Date(c.at), c.harbor, c.parallel], { utcParams: [5] });
const socketClients = statement<'read', Pick<Owned, 'projectId' | 'workspaceId'> &
  { clientIds: readonly string[]; at: number; harbor: boolean; parallel: boolean }, { client_id: string }>('read', 'benchmark.socket-ready-clients',
  `SELECT DISTINCT c.client_id FROM ${caseTable} c WHERE c.project_id=$1 AND c.workspace_id=$2 AND c.client_id=ANY($3::varchar[])
    AND ${socketCandidate('$4', '$6')}
    AND (CASE WHEN $5 THEN ${harborLeader} IS NOT NULL ELSE ${harborAnchor} IS NULL END)
    ORDER BY c.client_id`, c => [c.projectId, c.workspaceId, c.clientIds, new Date(c.at), c.harbor, c.parallel], { utcParams: [4] });
const poll = statement<'write', Owned & { clientId: string; harbor?: boolean; preparation?: boolean }, never>('write', 'benchmark.device-poll',
  `INSERT INTO benchmark_native_devices (project_id,workspace_id,owner_id,client_id,polled_at,harbor_jobs,harbor_preparation)
    VALUES ($1,$2,$3,$4,clock_timestamp(),COALESCE($5::boolean,false),COALESCE($6::boolean,false))
    ON CONFLICT (project_id,workspace_id,owner_id,client_id) DO UPDATE SET polled_at=excluded.polled_at,
      harbor_jobs=COALESCE($5::boolean,benchmark_native_devices.harbor_jobs),
      harbor_preparation=COALESCE($6::boolean,benchmark_native_devices.harbor_preparation)
    WHERE benchmark_native_devices.polled_at < clock_timestamp() - interval '15 seconds'
      OR ($5 IS NOT NULL AND benchmark_native_devices.harbor_jobs<>excluded.harbor_jobs)
      OR ($6 IS NOT NULL AND benchmark_native_devices.harbor_preparation<>excluded.harbor_preparation)`,
  c => [...values(c), c.clientId, c.harbor ?? null, c.preparation ?? null], {
    sql: `INSERT INTO benchmark_native_devices (project_id,workspace_id,owner_id,client_id,polled_at,harbor_jobs,harbor_preparation)
      VALUES ($1,$2,$3,$4,CURRENT_TIMESTAMP(6),COALESCE($5,false),COALESCE($6,false))`,
    onDuplicate: `UPDATE benchmark_native_devices SET polled_at=CURRENT_TIMESTAMP(6),
      harbor_jobs=COALESCE($5,harbor_jobs),harbor_preparation=COALESCE($6,harbor_preparation)
      WHERE project_id=$1 AND workspace_id=$2 AND owner_id=$3 AND client_id=$4
        AND (polled_at<CURRENT_TIMESTAMP(6)-INTERVAL 15 SECOND OR harbor_jobs<>$5 OR harbor_preparation<>$6)`
  });
const activeDevices = statement<'read', Owned & { harbor: boolean; preparation: boolean }, { client_id: string }>('read', 'benchmark.active-devices',
  `SELECT client_id FROM benchmark_native_devices WHERE ${owner} AND polled_at > clock_timestamp() - interval '90 seconds'
     AND (NOT $4 OR harbor_jobs) AND (NOT $5 OR harbor_preparation)`, c => [...values(c), c.harbor, c.preparation]);
const removeDevice = statement<'write', Owned & { clientId: string }, never>('write', 'benchmark.device-remove',
  `DELETE FROM benchmark_native_devices WHERE ${owner} AND client_id=$4`, c => [...values(c), c.clientId]);
const refreshDevice = statement<'write', Owned & { clientId: string }, never>('write', 'benchmark.device-refresh',
  `UPDATE benchmark_native_devices SET polled_at=clock_timestamp() WHERE ${owner} AND client_id=$4
    AND polled_at < clock_timestamp() - interval '15 seconds'`, c => [...values(c), c.clientId]);
const lockDevice = statement<'lock', Owned & { clientId: string }, { client_id: string }>('lock', 'benchmark.device-lock',
  `SELECT client_id FROM benchmark_native_devices WHERE ${owner} AND client_id=$4`, c => [...values(c), c.clientId]);
const forProcessor = statement<'read', string, LocatedRow>('read', 'benchmark.due-find',
  locate + ` AND available_at<=clock_timestamp() AND state IN ('submitted',${activeExecution})
    AND (state='submitted' OR ((record_json::jsonb->>'harborAnchorId') IS NULL
      AND (${delivery('')} IS NULL OR ${acknowledged('')} IS NOT NULL)))
    ORDER BY available_at,created_at,run_id LIMIT 1`,
  c => [c]);
const forHarborRecovery = statement<'read', string, LocatedRow>('read', 'benchmark.harbor-due',
  locate + ' AND harbor_resume_at<=clock_timestamp() ORDER BY harbor_resume_at,created_at,run_id LIMIT 1', projectId => [projectId]);
const databaseTime = statement<'read', undefined, { now_at: Date | string }>('read', 'benchmark.database-time',
  'SELECT clock_timestamp() AS now_at', () => []);

async function storageTime(session: ReadSession) {
  const [row] = await session.query(databaseTime, undefined);
  return new Date(row.now_at).getTime();
}
const forAdditionalEvaluation = statement<'read', string, LocatedRow>('read', 'benchmark.due-additional-evaluation',
  locate + ` AND available_at<=clock_timestamp() AND (state IN ('evaluated','evaluation_failed','submission_invalid') OR
    (state='execution_failed' AND CAST(record_json::jsonb->'additionalEvaluation'->'traceOnly' AS TEXT)='true'
      AND (record_json::jsonb->'enterpriseTrace') IS NOT NULL))
    AND (record_json::jsonb->'additionalEvaluation'->>'state')='pending'
    AND (record_json::jsonb->>'superseded') IS NULL ORDER BY available_at,created_at,run_id LIMIT 1`,
  c => [c]);

function missing() {
  return benchmarkError('BENCHMARK_NOT_FOUND', 'not-found', 'Benchmark resource not found.');
}

function conflict() {
  return benchmarkError('BENCHMARK_IDEMPOTENCY_CONFLICT', 'conflict', 'The operation key was already used with different input.');
}

function data<T>(result?: TextRow): T {
  if (!result) throw missing();
  return JSON.parse(result.record_json) as T;
}

function queuedScore(row: NativeBenchmarkCase) {
  if (row.result.runStatus === 'submitted') return 'verification';
  if (row.additionalEvaluation?.state === 'pending') return 'additional';
}

function jobContext(projectId: string, requestId: string): WorkspaceContext {
  return { projectId, workspaceId: projectId, principalId: 'benchmark-worker', requestId };
}

function location(context: WorkspaceContext, row?: LocatedRow): BenchmarkCaseLocator | undefined {
  return row ? { id: row.run_id, experimentId: row.experiment_id, clientId: row.client_id,
    context: { ...context, workspaceId: row.workspace_id, principalId: row.owner_id } } : undefined;
}

export function createBenchmarkRecords(runner: TransactionRunner<WorkspaceContext>): NativeBenchmarkRecords {
  const storage = registerTransactions(runner, 'workspace', 'evaluation.benchmark');
  const createExperimentOperation = storage.transaction('create-experiment',
    async (
      session, context,
      row: NativeBenchmarkExperiment,
      key: string,
      hash: string,
      cases: readonly NativeBenchmarkCase[],
    ) => {
      const inserted = await session.execute(addExperiment, { ...context, id: row.experiment.id, key, hash, row });
      if (inserted.affectedRows === 1) {
        if (cases.length) {
          await addCases(session, context, row, cases);
          await notifyWork(session, 'device-execution');
        }
        return row;
      }
      const [prior] = await session.query(findByKey, { ...context, id: key });
      if (!prior || prior.create_digest !== hash) throw conflict();
      return data<NativeBenchmarkExperiment>(prior);
    });
  const getExperimentOperation = storage.snapshot('get-experiment',
    async (session, context, id: string) =>
      data<NativeBenchmarkExperiment>((await session.query(readExperiment, { ...context, id }))[0]));
  const findCreation = storage.snapshot('find-creation',
    async (session, context, key: string, hash: string) => {
      const [prior] = await session.query(findByKey, { ...context, id: key });
      if (!prior) return;
      if (prior.create_digest !== hash) throw conflict();
      return data<NativeBenchmarkExperiment>(prior);
    });
  const listExperimentsOperation = storage.snapshot('list-experiments',
    async (session, context, ids?: readonly string[], skill?: BenchmarkSkillRef) =>
      (await session.query(listExperiments, { ...context, ids, skill })).map(row => data<NativeBenchmarkExperiment>(row)));
  const listCasesOperation = storage.snapshot('list-cases',
    async (session, context, id: string) =>
      (await session.query(listCases, { ...context, id })).map(row => data<NativeBenchmarkCase>(row)));
  const baselineOperation = storage.snapshot('experiment-baseline',
    async (session, context, experiment: BenchmarkExperiment) => {
      if (experiment.plan.reliability || experiment.plan.agentSkill) return [];
      const rows = await session.query(baseline, { ...context, experiment });
      return rows.map(row => {
        const item = JSON.parse(row.experiment_json) as BenchmarkExperiment;
        return { experimentId: row.experiment_id, name: item.name, createdAt: item.createdAt,
          agentName: item.plan.agent, model: item.plan.model, value: Math.round(row.value * 10) / 10,
          scoredCases: row.scored_cases, totalCases: row.total_cases, isCurrent: experiment.id === row.experiment_id };
      }).reverse();
    });
  function harborPreparationStatus(preparation: BenchmarkEnvironment, harbor: NativeHarborPreparation, at: number): BenchmarkEnvironment {
    if (harbor.expiresAt <= at) {
      return { ...preparation, state: 'needs_action', message: 'The execution device did not complete the environment check in time.',
        issues: [{ code: 'HARBOR_PREPARATION_TIMEOUT', message: 'Confirm the execution device is online and can receive commands.' }] };
    }
    const checking = harbor.acknowledged && (harbor.offeredUntil ?? 0) > at;
    return { ...preparation, phase: checking ? 'checking' : 'queued',
      message: checking ? preparation.message : 'Waiting for the selected execution device to receive the environment check.' };
  }

  const createPreparationOperation = storage.transaction('create-preparation',
    async (session, context, preparation: BenchmarkEnvironment, requestHash: string, harbor?: NativeHarborPreparation) => {
      const key = { ...context, id: preparation.taskId };
      const inserted = await session.execute(addPreparation, { ...key, payload: JSON.stringify({ requestHash, preparation, harbor }) });
      if (harbor && inserted.affectedRows === 1) await notifyWork(session, 'device-execution');
      const prior = data<NativePreparationRecord>((await session.query(readPreparation, key))[0]);
      if (prior.requestHash !== requestHash) throw conflict();
      return prior.harbor && prior.preparation.state === 'checking'
        ? harborPreparationStatus(prior.preparation, prior.harbor, await storageTime(session))
        : prior.preparation;
    });
  const getPreparationOperation = storage.snapshot('get-preparation',
    async (session, context, id: string) => {
      const { preparation, harbor } = data<NativePreparationRecord>((await session.query(readPreparation, { ...context, id }))[0]);
      return harbor && preparation.state === 'checking'
        ? harborPreparationStatus(preparation, harbor, await storageTime(session))
        : preparation;
    });
  const findPreparation = storage.snapshot('find-harbor-preparation', async (session, context, clientId: string) =>
    (await session.query(pendingPreparation, { ...context, clientId, at: await storageTime(session) }))[0]?.preparation_id);
  const findPreparationClients = storage.snapshot('find-harbor-preparation-clients', async (session, context, clients: readonly string[]) =>
    (await session.query(preparationClients, { ...context, clients, at: await storageTime(session) })).map(row => row.client_id));

  const changeHarborPreparation = storage.transaction('change-harbor-preparation',
    async <T>(session: WriteSession, context: WorkspaceContext, id: string, change: (record: NativePreparationRecord, at: number) => T) => {
      const key = { ...context, id };
      const [before] = await session.lockRows(lockPreparation, key, 'exclusive');
      const row = data<NativePreparationRecord>(before);
      const result = change(row, await storageTime(session));
      if (JSON.stringify(row) !== before.record_json) await session.execute(savePreparation, { ...key, row });
      return result;
    });
  const lookupCaseOperation = storage.snapshot('lookup-case',
    async (session, context, kind: 'execution' | 'evaluation', projectId: string, id: string) =>
      location(context, (await session.query(kind === 'execution' ? byRun : byEvaluation, { projectId, id }))[0]));
  const recordPollOperation = storage.transaction('record-poll', async (session, context, clientId: string, harbor?: boolean, preparation?: boolean) => {
    await session.execute(poll, { ...context, clientId, harbor, preparation });
  });
  const removeDeviceOperation = storage.transaction('remove-device', async (session, context, clientId: string) => {
    await session.execute(removeDevice, { ...context, clientId });
  });
  const refreshDevicesOperation = storage.transaction('refresh-devices', async (session, context,
    devices: readonly { clientId: string; ownerId: string }[],
  ) => {
    await session.executeMany(refreshDevice, devices.map(device => ({ ...context, clientId: device.clientId, principalId: device.ownerId })));
  });
  const activeDevicesOperation = storage.snapshot('active-devices',
    async (session, context, harbor: boolean = false, preparation: boolean = false) =>
      new Set((await session.query(activeDevices, { ...context, harbor, preparation })).map(row => row.client_id)));
  const readySocketClients = storage.snapshot('ready-socket-clients',
    async (session, context, clientIds: readonly string[], at: number, harbor: boolean, parallel: boolean) =>
      (await session.query(socketClients, { ...context, clientIds, at: harbor ? await storageTime(session) : at, harbor, parallel: harbor && parallel })).map(row => row.client_id));
  const dueCaseOperation = storage.snapshot('due-case',
    async (session, context, projectId: string) =>
      location(context, (await session.query(forProcessor, projectId))[0]));
  const dueHarborOperation = storage.snapshot('due-harbor', async (session, context) =>
    location(context, (await session.query(forHarborRecovery, context.projectId))[0]));
  const dueAdditionalOperation = storage.snapshot('due-additional-evaluation',
    async (session, context, projectId: string) =>
      location(context, (await session.query(forAdditionalEvaluation, projectId))[0]));
  const getCaseOperation = storage.snapshot('get-case',
    async (session, _context, locator: BenchmarkCaseLocator) =>
      data<NativeBenchmarkCase>((await session.query(readCase, { ...locator.context, id: locator.id }))[0]));

  const addCases = (session: WriteSession, context: WorkspaceContext, experiment: NativeBenchmarkExperiment, cases: readonly NativeBenchmarkCase[]) =>
    session.executeMany(addCase, cases.map(row => ({ ...context, id: row.result.execution.runId, row,
      experimentId: experiment.experiment.id, clientId: experiment.experiment.plan.clientId })));

  async function changeCaseIn<T>(
    session: WriteSession, context: WorkspaceContext, id: string, change: (row: NativeBenchmarkCase, at: number) => T,
  ) {
    const key = { ...context, id };
    const [before] = await session.lockRows(lockCase, key, 'exclusive');
    const row = data<NativeBenchmarkCase>(before);
    const priorWork = queuedScore(row);
    const result = change(row, await storageTime(session));
    if (JSON.stringify(row) !== before.record_json) {
      await session.execute(saveCase, { ...key, row });
      if (queuedScore(row) && queuedScore(row) !== priorWork) await notifyWork(session, 'benchmark');
    }
    return result;
  }
  const mutateCase = storage.transaction('change-case', changeCaseIn);
  const claimExecution = storage.transaction('claim-execution', async <T>(
    session: WriteSession, context: WorkspaceContext, clientId: string, delivery: 'socket' | 'harbor', at: number,
    claim: (row: NativeBenchmarkCase, experiment: NativeBenchmarkExperiment, locator: BenchmarkCaseLocator, at: number) => T,
    parallel: boolean = false,
  ) => {
    const key = { ...context, clientId, at, harbor: delivery === 'harbor', parallel: delivery === 'harbor' && parallel };
    if (!(await session.lockRows(lockDevice, key, 'exclusive')).length) return;
    if (key.harbor) key.at = await storageTime(session);
    const locator = location(context, (await session.query(forSocket, key))[0]);
    if (!locator) return;
    const experiment = data<NativeBenchmarkExperiment>((await session.query(readExperiment, { ...context, id: locator.experimentId }))[0]);
    return changeCaseIn(session, context, locator.id, (row, current) => claim(row, experiment, locator, current));
  });
  const changeExperiment = storage.transaction('change-experiment', async <T>(
    session: WriteSession, context: WorkspaceContext, id: string,
    change: (row: NativeBenchmarkExperiment, cases: NativeBenchmarkCase[], at: number) => { value: T; added?: NativeBenchmarkCase[] },
  ) => {
    const key = { ...context, id };
    const [before] = await session.lockRows(lockExperiment, key, 'exclusive');
    const exp = data<NativeBenchmarkExperiment>(before);
    const wasCancelled = exp.cancelled;
    const old = await session.lockRows(lockCases, key, 'exclusive');
    const cases = old.map(row => data<NativeBenchmarkCase>(row));
    const priorWork = cases.map(queuedScore);
    const activeJobs = cases.filter(row => row.harborJob && !row.harborJob.finish);
    const { value, added } = change(exp, cases, await storageTime(session));
    if (JSON.stringify(exp) !== before.record_json) await session.execute(saveExperiment, { ...key, row: exp });
    if (added?.length) await addCases(session, context, exp, added);
    const changed = cases.filter((row, index) => JSON.stringify(row) !== old[index].record_json);
    if (changed.length) await session.executeMany(saveCase, changed.map(row => ({ ...context, id: row.result.execution.runId, row })));
    if (added?.length || exp.cancelled && !wasCancelled || activeJobs.some(row => row.harborJob?.finish === 'cancelled')) {
      await notifyWork(session, 'device-execution');
    }
    if (cases.some((row, index) => queuedScore(row) && queuedScore(row) !== priorWork[index])) await notifyWork(session, 'benchmark');
    return value;
  });

  return {
    create: createExperimentOperation,
    created: findCreation,
    getExperiment: getExperimentOperation,
    list: listExperimentsOperation,
    listCases: listCasesOperation,
    baseline: baselineOperation,
    changeExperiment,
    createPreparation: createPreparationOperation,
    getPreparation: getPreparationOperation,
    pendingHarborPreparation: findPreparation,
    readyHarborPreparations: (context, clients) => clients.length ? findPreparationClients(context, clients) : Promise.resolve([]),
    changeHarborPreparation,
    lookup(projectId, kind, id, requestId = 'benchmark-callback') {
      const context = jobContext(projectId, requestId);
      return lookupCaseOperation(context, kind, projectId, id);
    },
    recordPoll: recordPollOperation,
    removeDevice: removeDeviceOperation,
    refreshDevices: (context, devices) => devices.length ? refreshDevicesOperation(context, devices) : Promise.resolve(),
    activeDevices: activeDevicesOperation,
    readySocketClients: (context, clients, at, harbor = false, parallel = false) => clients.length ? readySocketClients(context, clients, at, harbor, parallel) : Promise.resolve([]),
    claimExecution,
    due(projectId) {
      const context = jobContext(projectId, 'benchmark-dispatch');
      return dueCaseOperation(context, projectId);
    },
    dueHarbor: projectId => dueHarborOperation(jobContext(projectId, 'benchmark-harbor-recovery')),
    dueAdditional(projectId) {
      return dueAdditionalOperation(jobContext(projectId, 'benchmark-additional-evaluation'), projectId);
    },
    getCase: locator => getCaseOperation(locator.context, locator),
    changeCase: (locator, change) => mutateCase(locator.context, locator.id, change),
  };
}
