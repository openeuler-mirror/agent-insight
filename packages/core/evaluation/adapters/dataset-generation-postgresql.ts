import { notifyWork } from '../../foundation/storage/runtime/work-notifications';
import { registerTransactions } from '../../foundation/storage/runtime/operation-host';
import { randomUUID } from 'node:crypto';
import type { WorkspaceContext } from '../../foundation/common/context/call-context';
import { defineStatement as statement } from '../../foundation/storage/runtime/statements';
import type { TransactionRunner, WriteSession } from '../../foundation/storage/interfaces/transactional/session';
import { requestError } from '../validation/evaluation-request-input';
import type { DatasetWrite } from '../application/datasets';
import type { DatasetGenerationProgress, TraceDatasetGenerationConfig } from '../interfaces/dataset-generation-service';
import { deleteGeneratedDataset, publishGeneratedDataset } from './dataset-transactions';

type Project = { projectId: string; workspaceId: string };
type Scope = Project & { ownerId: string };
type Dataset = Scope & { id: string };
type Lease = Dataset & { token: string; leaseMs: number };
type Stage = DatasetGenerationProgress['stage'];
type Failure = NonNullable<DatasetGenerationProgress['error']>;
type Summary = NonNullable<DatasetGenerationProgress['summary']>;
interface Row {
  dataset_id: string;
  job_id: string;
  owner_id: string;
  status: 'queued' | 'running' | 'published' | 'failed' | 'deleted';
  stage: Stage;
  config_json: string;
  request_digest: string;
  source_json: string | null;
  summary_json: string | null;
  error_json: string | null;
  generated_count: number;
  deletion_id: string | null;
}
type Submission = Scope & { config: TraceDatasetGenerationConfig; digest: string; id: string; jobId: string };
const project = (context: WorkspaceContext): Project => ({ projectId: context.projectId, workspaceId: context.workspaceId });
const owner = (context: WorkspaceContext): Scope => ({ ...project(context), ownerId: context.principalId });
const projectValues = (row: Project) => [row.projectId, row.workspaceId];
const ownedValues = (row: Scope) => [...projectValues(row), row.ownerId];
const selector = (row: Dataset) => [...ownedValues(row), row.id];
const owned = 'project_id=$1 AND workspace_id=$2 AND owner_id=$3';
const identified = owned + ' AND dataset_id=$4';
const current = identified + " AND status='running' AND lease_token=$5 AND lease_until>clock_timestamp()";
const interval = 'make_interval(secs => $6::double precision / 1000)';
const payload = 'dataset_id, job_id, owner_id, status, stage, config_json, request_digest, source_json, summary_json, error_json, generated_count, deletion_id';

const readRow = statement<'read', Dataset, Row>('read', 'evaluation.generation-get',
  'SELECT ' + payload + ' FROM evaluation_dataset_generations WHERE ' + identified, selector);
const readKey = statement<'read', Submission, Row>('read', 'evaluation.generation-replay',
  'SELECT ' + payload + ' FROM evaluation_dataset_generations WHERE ' + owned + ' AND request_key=$4',
  r => [...ownedValues(r), r.config.requestId]);
const readId = statement<'read', Dataset, { dataset_id: string }>('read', 'evaluation.generation-exists',
  'SELECT dataset_id FROM evaluation_dataset_generations WHERE ' + identified, selector);
const readDeletion = statement<'read', Dataset, { deletion_id: string }>('read', 'evaluation.generation-deletion',
  'SELECT deletion_id FROM evaluation_dataset_generations WHERE ' + owned + ' AND deletion_id=$4', selector);
const lockRow = statement<'lock', Dataset, Pick<Row, 'status' | 'deletion_id'>>('lock', 'evaluation.generation-lock',
  'SELECT status,deletion_id FROM evaluation_dataset_generations WHERE ' + identified, selector);
const insert = statement<'write', Submission, never>('write', 'evaluation.generation-create',
  `INSERT INTO evaluation_dataset_generations
    (project_id,workspace_id,owner_id,dataset_id,job_id,request_key,request_digest,config_json,status,stage)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'queued','queued') ON CONFLICT DO NOTHING`,
  r => [...selector(r), r.jobId, r.config.requestId, r.digest, JSON.stringify(r.config)]);
const claim = statement<'write', Project & { token: string; leaseMs: number }, Row>('write', 'evaluation.generation-claim',
  `WITH next AS (
      SELECT owner_id,dataset_id FROM evaluation_dataset_generations WHERE project_id=$1 AND workspace_id=$2
        AND (status='queued' OR (status='running' AND lease_until<=clock_timestamp()))
      ORDER BY created_at,dataset_id LIMIT 1 FOR UPDATE SKIP LOCKED
    )
    UPDATE evaluation_dataset_generations j SET status='running',lease_token=$3,
      lease_until=clock_timestamp()+make_interval(secs => $4::double precision / 1000)
    FROM next WHERE j.project_id=$1 AND j.workspace_id=$2 AND j.owner_id=next.owner_id AND j.dataset_id=next.dataset_id
    RETURNING ${payload.split(', ').map(col => 'j.' + col).join(', ')}`, r => [...projectValues(r), r.token, r.leaseMs]);
const checkpoint = statement<'write', Lease & { stage: Stage; source?: string }, never>('write', 'evaluation.generation-checkpoint',
  `UPDATE evaluation_dataset_generations SET stage=$7,lease_until=clock_timestamp()+${interval},
      source_json=COALESCE($8,source_json) WHERE ${current}`,
  r => [...selector(r), r.token, r.leaseMs, r.stage, r.source ?? null]);
const publish = statement<'write', Lease & { data: DatasetWrite; summary: Summary }, never>('write', 'evaluation.generation-publish',
  `UPDATE evaluation_dataset_generations SET status='published',stage='complete',source_json=NULL,summary_json=$6,
     generated_count=$7,lease_token=NULL,lease_until=NULL WHERE ${current}`,
  r => [...selector(r), r.token, JSON.stringify(r.summary), r.data.document.cases.length]);
const fail = statement<'write', Lease & { error: Failure }, never>('write', 'evaluation.generation-fail',
  `UPDATE evaluation_dataset_generations SET status='failed',stage='failed',source_json=NULL,error_json=$6,
     lease_token=NULL,lease_until=NULL WHERE ${current}`, r => [...selector(r), r.token, JSON.stringify(r.error)]);
const deleteRow = statement<'write', Dataset & { deletionId: string }, never>('write', 'evaluation.generation-delete',
  `UPDATE evaluation_dataset_generations SET status='deleted',deletion_id=$5,source_json=NULL,summary_json=NULL,error_json=NULL,
     lease_token=NULL,lease_until=NULL WHERE ${identified}`, r => [...selector(r), r.deletionId]);
const clearSummary = statement<'write', Dataset, never>('write', 'evaluation.generation-clear-summary',
  `UPDATE evaluation_dataset_generations SET summary_json=NULL WHERE ${identified} AND status='published'`, selector);

const missing = () => requestError('DATASET_GENERATION_NOT_FOUND', 'not-found', '找不到该评测集生成任务。');
const conflict = () => requestError('DATASET_GENERATION_CONFLICT', 'conflict', '生成任务的状态或操作编号与请求不匹配。');

export function createDatasetGenerationRecords(runner: TransactionRunner<WorkspaceContext>) {
  const storage = registerTransactions(runner, 'workspace', 'evaluation.dataset-generation');
  const startOperation = storage.transaction('start',
    async (
      session, _context,
      input: { config: TraceDatasetGenerationConfig; digest: string; id: string; jobId: string; projectId: string; workspaceId: string; ownerId: string; },
      digest: string,
    ) => {
      if ((await session.execute(insert, input)).affectedRows) {
        await notifyWork(session, 'dataset-generation');
        return { datasetId: input.id, jobId: input.jobId };
      }
      const [previous] = await session.query(readKey, input);
      if (!previous || previous.request_digest !== digest) throw conflict();
      return { datasetId: previous.dataset_id, jobId: previous.job_id };
    });
  const getJobOperation = storage.snapshot('get-job',
    (session, context, id: string) =>
      session.query(readRow, { ...owner(context), id }));
  const jobExistsOperation = storage.snapshot('job-exists',
    async (session, context, id: string) =>
      !!(await session.query(readId, { ...owner(context), id }))[0]);
  const claimOperation = storage.transaction('claim',
    async (session, context, token: string, leaseMs: number) =>
      (await session.execute(claim, { ...project(context), token, leaseMs })).rows);
  const checkpointOperation = storage.transaction('checkpoint',
    async (
      session, _context,
      lease: Lease,
      stage: 'queued' | 'read' | 'dedup' | 'stratify' | 'sample' | 'convert' | 'save' | 'complete' | 'failed',
      source: string | undefined,
    ) =>
      !!(await session.execute(checkpoint, { ...lease, stage, source })).affectedRows);
  const publishOperation = storage.transaction('publish',
    async (
      session, _context,
      lease: Lease,
      data: DatasetWrite,
      summary: { readonly version: 1; readonly sourceTraces: number; readonly retainedTraces: number; readonly candidateCount: number; readonly duplicateCount: number; readonly sampledOutCount: number | null; readonly exclusions: readonly { code: string; traceCount: number; turnCount: number; }[]; },
    ) => {
      const saved = await session.execute(publish, { ...lease, data, summary });
      if (saved.affectedRows) await publishGeneratedDataset(session, lease, data);
    });
  const failOperation = storage.transaction('fail',
    (
      session, _context,
      lease: Lease,
      error: { readonly code: string; readonly message: string; readonly requestId: string; readonly errorId: string; },
    ) =>
      session.execute(fail, { ...lease, error }));
  const releaseSummaryOperation = storage.transaction('release-summary',
    async (session, _context, key: { id: string; projectId: string; workspaceId: string; ownerId: string; }) => {
      const row = await lock(session, key);
      if (row.status === 'deleted') throw missing();
      if (row.status !== 'published') throw conflict();
      await session.execute(clearSummary, key);
    });
  const removeOperation = storage.transaction('remove',
    async (
      session, _context,
      key: { id: string; projectId: string; workspaceId: string; ownerId: string; },
      activeOnly: boolean,
    ) => {
      const row = await lock(session, key);
      if (row.deletion_id) return { deletionId: row.deletion_id, status: 'deleted' as const };
      if (activeOnly && row.status !== 'queued' && row.status !== 'running') throw conflict();
      if (row.status === 'published') await deleteGeneratedDataset(session, key);
      const deletionId = randomUUID();
      await session.execute(deleteRow, { ...key, deletionId });
      return { deletionId, status: 'deleted' as const };
    });
  const readDeletionOperation = storage.snapshot('read-deletion',
    (session, context, id: string) =>
      session.query(readDeletion, { ...owner(context), id }));

  async function lock(session: WriteSession, key: Dataset) {
    const [row] = await session.lockRows(lockRow, key, 'exclusive');
    if (!row) throw missing();
    return row;
  }

  return {
    async start(context: WorkspaceContext, config: TraceDatasetGenerationConfig, digest: string) {
      const input = { ...owner(context), config, digest, id: randomUUID(), jobId: randomUUID() };
      return startOperation(context, input, digest);
    },
    async get(context: WorkspaceContext, id: string) {
      const [row] = await getJobOperation(context, id);
      if (!row || row.status === 'deleted') throw missing();
      return row;
    },
    exists: jobExistsOperation,
    async claim(context: WorkspaceContext, leaseMs: number) {
      const token = randomUUID();
      const [row] = await claimOperation(context, token, leaseMs);
      return row ? { row, lease: { ...project(context), ownerId: row.owner_id, id: row.dataset_id, token, leaseMs } } : undefined;
    },
    checkpoint: checkpointOperation,
    publish: publishOperation,
    async fail(context: WorkspaceContext, lease: Lease, error: Failure) {
      await failOperation(context, lease, error);
    },
    async releaseSummary(context: WorkspaceContext, id: string) {
      const key = { ...owner(context), id };
      await releaseSummaryOperation(context, key);
    },
    async remove(context: WorkspaceContext, id: string, activeOnly: boolean) {
      const key = { ...owner(context), id };
      return removeOperation(context, key, activeOnly);
    },
    async readDeletion(context: WorkspaceContext, id: string) {
      const [row] = await readDeletionOperation(context, id);
      if (!row) throw missing();
      return { deletionId: row.deletion_id, status: 'deleted' as const };
    },
  };
}

export type DatasetGenerationRecords = ReturnType<typeof createDatasetGenerationRecords>;
