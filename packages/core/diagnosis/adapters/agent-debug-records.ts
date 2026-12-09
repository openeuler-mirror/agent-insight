import { notifyWork } from '../../foundation/storage/runtime/work-notifications';
import { randomUUID } from 'node:crypto';
import type { WorkspaceContext } from '../../foundation/common/context/call-context';
import type { ApiError } from '../../foundation/common/errors/safe-error';
import { registerTransactions } from '../../foundation/storage/runtime/operation-host';
import { defineStatement as statement } from '../../foundation/storage/runtime/statements';
import type { ReadSession, TransactionRunner, WriteSession } from '../../foundation/storage/interfaces/transactional/session';
import { diagnosisError } from '../validation/diagnosis-input';

export type NativeDebugKind = 'debug' | 'skills' | 'workbench' | 'case-diagnosis';
type Status = 'pending' | 'running' | 'done' | 'failed' | 'skipped';
type DocumentKind = 'match' | 'imported' | 'history';
interface Scope { projectId: string; workspaceId: string; ownerId: string; kind: NativeDebugKind | DocumentKind }
interface Key extends Scope { id: string }
interface Operation extends Scope { key: string; digest: string }
interface Submission {
  subjectId?: string;
  key: string;
  digest: string;
  fingerprint: string;
  input: unknown;
  force?: boolean;
}
interface JobRow {
  owner_id: string;
  kind: NativeDebugKind;
  job_id: string;
  subject_id: string;
  request_id: string;
  fingerprint: string;
  status: Status;
  input_json: string;
  result_json: string | null;
  error_json: string | null;
  lease_token: string | null;
  created_at: Date | string;
  started_at: Date | string | null;
  finished_at: Date | string | null;
}
interface DocumentRow { record_id: string; subject_id: string; payload_json: string; created_at: Date | string }
interface OperationRow { record_id: string; fingerprint: string }

const owned = 'project_id=$1 AND workspace_id=$2 AND owner_id=$3 AND kind=$4';
export const caseDiagnosisJobPrefix = 'case-diagnosis-run-';
const scope = (context: WorkspaceContext, kind: Scope['kind']): Scope => ({
  projectId: context.projectId, workspaceId: context.workspaceId, ownerId: context.principalId, kind,
});
const scopeValues = (s: Scope) => [s.projectId, s.workspaceId, s.ownerId, s.kind];
const keyed = (s: Key) => [...scopeValues(s), s.id];
const opFields = (s: Operation) => [...scopeValues(s), s.key];
const selectJob = 'SELECT * FROM diagnosis_native_jobs WHERE ' + owned + ' AND job_id=$5';
const getJob = statement<'read', Key, JobRow>('read', 'native-debug.job', selectJob, keyed);
const listJobs = statement<'read', Key, Pick<JobRow, 'job_id' | 'status' | 'created_at'>>('read', 'native-debug.list-subject-jobs',
  'SELECT job_id,status,created_at FROM diagnosis_native_jobs WHERE ' + owned +
  ' AND subject_id=$5 ORDER BY created_at DESC,job_id DESC LIMIT 10', keyed);
const getHead = statement<'read', Key, { job_id: string | null }>('read', 'native-debug.read-head',
  'SELECT job_id FROM diagnosis_native_heads WHERE ' + owned + ' AND subject_id=$5', keyed);
const lockHead = statement<'lock', Key, { job_id: string | null }>('lock', 'native-debug.lock-head',
  'SELECT job_id FROM diagnosis_native_heads WHERE ' + owned + ' AND subject_id=$5', keyed);
const reserveHead = statement<'write', Key, never>('write', 'native-debug.reserve-head',
  'INSERT INTO diagnosis_native_heads (project_id,workspace_id,owner_id,kind,subject_id) VALUES ($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING', keyed);
const setHead = statement<'write', Key & { jobId: string | null }, never>('write', 'native-debug.set-head',
  'UPDATE diagnosis_native_heads SET job_id=$6 WHERE ' + owned + ' AND subject_id=$5', s => [...keyed(s), s.jobId]);
const newJob = statement<'write', Key & { subjectId: string; fingerprint: string; input: unknown; requestId: string }, JobRow>(
  'write', 'native-debug.insert-job', 'INSERT INTO diagnosis_native_jobs' +
  ' (project_id,workspace_id,owner_id,kind,job_id,subject_id,fingerprint,status,input_json,request_id)' +
  " VALUES ($1,$2,$3,$4,$5,$6,$7,'pending',$8,$9) RETURNING *",
  s => [...keyed(s), s.subjectId, s.fingerprint, JSON.stringify(s.input), s.requestId]);
const selectOperation = statement<'read', Operation, OperationRow>('read', 'native-debug.operation',
  'SELECT record_id,fingerprint FROM diagnosis_native_operations WHERE ' + owned + ' AND operation_key=$5', opFields);
const insertOperation = statement<'write', Operation & { recordId: string }, never>('write', 'native-debug.reserve-operation',
  'INSERT INTO diagnosis_native_operations(project_id,workspace_id,owner_id,kind,operation_key,fingerprint,record_id)' +
  ' VALUES ($1,$2,$3,$4,$5,$6,$7) ON CONFLICT DO NOTHING', s => [...opFields(s), s.digest, s.recordId]);
const updateOperation = statement<'write', Operation & { recordId: string }, never>('write', 'native-debug.update-operation',
  'UPDATE diagnosis_native_operations SET record_id=$6 WHERE ' + owned + ' AND operation_key=$5', s => [...opFields(s), s.recordId]);
const claimable = "(status='pending' OR (status='running' AND lease_until<=clock_timestamp()))";
const claimJob = statement<'write', { projectId: string; workspaceId: string; kinds: NativeDebugKind[]; token: string; leaseMs: number }, JobRow>(
  'write', 'native-debug.claim', 'UPDATE diagnosis_native_jobs SET status=\'running\', lease_token=$4,' +
  " lease_until=clock_timestamp()+($5::integer*interval '1 millisecond'), started_at=COALESCE(started_at,clock_timestamp())" +
  ' WHERE project_id=$1 AND workspace_id=$2 AND ' + claimable + ' AND (owner_id,kind,job_id)=' +
  ' (SELECT owner_id,kind,job_id FROM diagnosis_native_jobs WHERE project_id=$1 AND workspace_id=$2 AND kind=ANY($3::text[]) AND ' +
  claimable + ' ORDER BY created_at,job_id LIMIT 1 FOR UPDATE SKIP LOCKED) RETURNING *',
  s => [s.projectId, s.workspaceId, s.kinds, s.token, s.leaseMs]);
const extendJob = statement<'write', Key & { token: string; leaseMs: number }, never>('write', 'native-debug.renew',
  "UPDATE diagnosis_native_jobs SET lease_until=clock_timestamp()+($7::integer*interval '1 millisecond') WHERE " +
  owned + " AND job_id=$5 AND status='running' AND lease_token=$6 AND lease_until>clock_timestamp()",
  s => [...keyed(s), s.token, s.leaseMs]);
const updateJobProgress = statement<'write', Key & { token: string; progress: unknown }, never>('write', 'native-debug.progress',
  'UPDATE diagnosis_native_jobs SET result_json=$7 WHERE ' +
  owned + " AND job_id=$5 AND status='running' AND lease_token=$6 AND lease_until>clock_timestamp()",
  s => [...keyed(s), s.token, JSON.stringify(s.progress)]);
const settleJob = statement<'write', Key & { token: string; status: Status; result?: unknown; error?: ApiError }, never>('write', 'native-debug.settle',
  "UPDATE diagnosis_native_jobs SET status=$7,result_json=COALESCE($8, CASE WHEN kind IN ('case-diagnosis','debug') THEN result_json END)," +
  'error_json=$9,finished_at=clock_timestamp(),lease_token=NULL,lease_until=NULL WHERE ' +
  owned + " AND job_id=$5 AND status='running' AND lease_token=$6 AND lease_until>clock_timestamp()",
  s => [...keyed(s), s.token, s.status, s.result === undefined ? null : JSON.stringify(s.result), s.error ? JSON.stringify(s.error) : null]);
const cancelJob = statement<'write', Key, never>('write', 'native-debug.cancel',
  "UPDATE diagnosis_native_jobs SET status='skipped',finished_at=clock_timestamp(),lease_token=NULL,lease_until=NULL WHERE " +
  owned + " AND job_id=$5 AND status IN ('pending','running')", keyed);
const getDocument = statement<'read', Key, DocumentRow>('read', 'native-debug.document',
  'SELECT * FROM diagnosis_native_documents WHERE ' + owned + ' AND record_id=$5', keyed);
const saveDocument = statement<'write', Key & { subjectId: string; body: unknown; replace: boolean }, never>('write', 'native-debug.save-document',
  'INSERT INTO diagnosis_native_documents(project_id,workspace_id,owner_id,kind,record_id,subject_id,payload_json)' +
  ' VALUES ($1,$2,$3,$4,$5,$6,$7) ON CONFLICT(project_id,workspace_id,owner_id,kind,record_id)' +
  ' DO UPDATE SET payload_json=EXCLUDED.payload_json,subject_id=EXCLUDED.subject_id WHERE $8::boolean',
  s => [...keyed(s), s.subjectId, JSON.stringify(s.body), s.replace], {
    sql: `INSERT INTO diagnosis_native_documents(project_id,workspace_id,owner_id,kind,record_id,subject_id,payload_json) VALUES ($1,$2,$3,$4,$5,$6,$7)`,
    onDuplicate: `UPDATE diagnosis_native_documents
      SET payload_json=$7,subject_id=$6
      WHERE project_id=$1 AND workspace_id=$2 AND owner_id=$3 AND kind=$4 AND record_id=$5 AND $8`
  });
const history = statement<'read', Scope & { subjectId?: string; cursor?: DocumentRow }, DocumentRow>('read', 'native-debug.history',
  'SELECT * FROM diagnosis_native_documents WHERE ' + owned + ' AND ($5::text IS NULL OR subject_id=$5)' +
  ' AND ($6::timestamptz IS NULL OR (created_at,record_id)<($6,$7)) ORDER BY created_at DESC,record_id DESC LIMIT 21',
  s => [...scopeValues(s), s.subjectId ?? null, s.cursor?.created_at ?? null, s.cursor?.record_id ?? null], { utcParams: [6] });
const deleteDocument = statement<'write', Key, never>('write', 'native-debug.delete-document',
  'DELETE FROM diagnosis_native_documents WHERE ' + owned + ' AND record_id=$5', keyed);

const missingDebugRecord = (kind: string) => diagnosisError(
  kind === 'workbench' || kind === 'history' ? 'DEBUG_WORKBENCH_NOT_FOUND' : 'AGENT_DEBUG_REPORT_NOT_FOUND',
  'not-found', 'The diagnostic record was not found.');
const conflict = () => diagnosisError('AGENT_DEBUG_IDEMPOTENCY_CONFLICT', 'conflict', 'This idempotency key belongs to a different request.');
const iso = (value?: Date | string | null) => value ? new Date(value).toISOString() : undefined;

function decode(row: JobRow) {
  return {
    id: row.job_id, ownerId: row.owner_id, subjectId: row.subject_id, kind: row.kind, status: row.status,
    requestId: row.request_id, fingerprint: row.fingerprint, leaseToken: row.lease_token ?? undefined,
    input: JSON.parse(row.input_json) as unknown, result: row.result_json ? JSON.parse(row.result_json) as unknown : undefined,
    error: row.error_json ? JSON.parse(row.error_json) as ApiError : undefined,
    createdAt: iso(row.created_at)!, startedAt: iso(row.started_at), finishedAt: iso(row.finished_at),
  };
}
export type StoredNativeDebugJob = ReturnType<typeof decode>;

async function readOne(db: ReadSession, key: Key) {
  const [row] = await db.query(getJob, key);
  return row && decode(row);
}
async function replay(db: ReadSession, op: Operation) {
  const [row] = await db.query(selectOperation, op);
  if (row && row.fingerprint !== op.digest) throw conflict();
  return row?.record_id;
}
async function reserve(db: WriteSession, op: Operation, recordId: string) {
  if ((await db.execute(insertOperation, { ...op, recordId })).affectedRows) return undefined;
  return replay(db, op);
}

export function createAgentDebugRecords(runner: TransactionRunner<WorkspaceContext>) {
  const operations = registerTransactions(runner, 'workspace', 'diagnosis.agent-debug');
  const runLatest = operations.snapshot('latest', async (db, context, kind: NativeDebugKind, subjectId: string) => {
    const ownedKey = scope(context, kind);
    const [head] = await db.query(getHead, { ...ownedKey, id: subjectId });
    return head?.job_id ? readOne(db, { ...ownedKey, id: head.job_id }) : undefined;
  });
  const runJob = operations.snapshot('job', (db, context, kind: NativeDebugKind, id: string) => readOne(db, { ...scope(context, kind), id }));
  const runList = operations.snapshot('list-subject-jobs', async (db, context, kind: NativeDebugKind, id: string) =>
    (await db.query(listJobs, { ...scope(context, kind), id })).map(row =>
      ({ id: row.job_id, status: row.status, createdAt: iso(row.created_at)! })));
  const runPreviouslySubmitted = operations.snapshot('previously-submitted', async (db, context, kind: NativeDebugKind, key: string, digest: string) => {
    const ownedKey = scope(context, kind);
    const id = await replay(db, { ...ownedKey, key, digest });
    return id ? readOne(db, { ...ownedKey, id }) : undefined;
  });
  const runSubmit = operations.transaction('submit', async (db, context, kind: NativeDebugKind, id: string, data: Submission) => {
    const ownedKey = scope(context, kind);
    const op = { ...ownedKey, key: data.key, digest: data.digest };
    const prior = await reserve(db, op, id);
    if (prior) return (await readOne(db, { ...ownedKey, id: prior }))!;
    const subjectId = data.subjectId ?? id;
    if (data.subjectId && kind !== 'case-diagnosis') {
      const headKey = { ...ownedKey, id: subjectId };
      await db.execute(reserveHead, headKey);
      const [head] = await db.lockRows(lockHead, headKey, 'exclusive');
      const current = head?.job_id ? await readOne(db, { ...ownedKey, id: head.job_id }) : undefined;
      if (current && (current.status === 'pending' || current.status === 'running' ||
            current.status === 'done' && !data.force && current.fingerprint === data.fingerprint)) {
        await db.execute(updateOperation, { ...op, recordId: current.id });
        return current;
      }
      await db.execute(setHead, { ...headKey, jobId: id });
    }
    const { rows: [row] } = await db.execute(newJob, { ...ownedKey, id, subjectId,
      fingerprint: data.fingerprint, input: data.input, requestId: context.requestId });
    await notifyWork(db, kind === 'case-diagnosis' ? kind : kind === 'workbench' ? 'debug-workbench' : 'agent-debug');
    return decode(row);
  });
  const runClearReport = operations.transaction('clear-report', async (db, context, subjectId: string) => {
    const ownedKey = scope(context, 'debug');
    const headKey = { ...ownedKey, id: subjectId };
    const [head] = await db.lockRows(lockHead, headKey, 'exclusive');
    if (!head?.job_id) return;
    const cancelled = await db.execute(cancelJob, { ...ownedKey, id: head.job_id });
    if (!cancelled.affectedRows) await db.execute(setHead, { ...headKey, jobId: null });
  });
  const runClaim = operations.transaction('claim', async (db, context, kinds: NativeDebugKind[], leaseMs: number) => {
    const { rows: [row] } = await db.execute(claimJob, { ...context, kinds, token: randomUUID(), leaseMs });
    return row && decode(row);
  });
  const runRenew = operations.transaction('renew', async (db, context, job: StoredNativeDebugJob, leaseMs: number) => (await db.execute(extendJob,
    { ...scope(context, job.kind), id: job.id, token: job.leaseToken!, leaseMs })).affectedRows > 0);
  const runProgress = operations.transaction('progress', async (db, context, job: StoredNativeDebugJob, progress: unknown) =>
    (await db.execute(updateJobProgress, { ...scope(context, job.kind), id: job.id, token: job.leaseToken!, progress })).affectedRows > 0);
  const runSettle = operations.transaction('settle', async (
    db, context, job: StoredNativeDebugJob, error: ApiError | undefined, result: unknown,
  ) => (await db.execute(settleJob, {
    ...scope(context, job.kind), id: job.id, token: job.leaseToken!, status: error ? 'failed' : 'done', result, error,
  })).affectedRows > 0);
  const runGet = operations.snapshot('get', async (db, context, kind: DocumentKind, id: string) => {
    const [row] = await db.query(getDocument, { ...scope(context, kind), id });
    return row && JSON.parse(row.payload_json) as unknown;
  });
  const runSave = operations.transaction('save', async (
    db, context, kind: DocumentKind, options: { replace?: boolean; key?: string; fingerprint?: string; },
    id: string, body: unknown, subjectId: string,
  ) => {
    const ownedKey = scope(context, kind);
    if (options.key) {
      const prior = await reserve(db, { ...ownedKey, key: options.key, digest: options.fingerprint! }, id);
      if (prior) {
        const [priorDocument] = await db.query(getDocument, { ...ownedKey, id: prior });
        if (!priorDocument) throw missingDebugRecord(kind);
        return JSON.parse(priorDocument.payload_json) as unknown;
      }
    }
    if ((await db.execute(saveDocument, { ...ownedKey, id, body, subjectId, replace: Boolean(options.replace) })).affectedRows) return body;
    const [previous] = await db.query(getDocument, { ...ownedKey, id });
    return JSON.parse(previous.payload_json) as unknown;
  });
  const runHistory = operations.snapshot('history', async (db, context, cursorId: string | undefined, subjectId: string | undefined) => {
    const ownedKey = scope(context, 'history');
    const cursor = cursorId ? (await db.query(getDocument, { ...ownedKey, id: cursorId }))[0] : undefined;
    if (cursorId && (!cursor || subjectId && cursor.subject_id !== subjectId)) throw missingDebugRecord('history');
    const rows = await db.query(history, { ...ownedKey, subjectId, cursor });
    return { items: rows.slice(0, 20).map(row => JSON.parse(row.payload_json) as unknown),
      nextCursor: rows.length > 20 ? rows[19].record_id : undefined };
  });
  const runDeleteHistory = operations.transaction('delete-history', async (
    db, context, id: string,
  ) => (await db.execute(deleteDocument, { ...scope(context, 'history'), id })).affectedRows);

  return {
    async latest(context: WorkspaceContext, kind: NativeDebugKind, subjectId: string) {
      return runLatest(context, kind, subjectId);
    },
    job(context: WorkspaceContext, kind: NativeDebugKind, id: string) {
      return runJob(context, kind, id);
    },
    list(context: WorkspaceContext, kind: NativeDebugKind, subjectId: string) {
      return runList(context, kind, subjectId);
    },
    async previouslySubmitted(context: WorkspaceContext, kind: NativeDebugKind, key: string, digest: string) {
      return runPreviouslySubmitted(context, kind, key, digest);
    },
    async submit(context: WorkspaceContext, kind: NativeDebugKind, data: Submission) {
      const id = (kind === 'case-diagnosis' ? caseDiagnosisJobPrefix : 'diagnostic-job-') + randomUUID();
      return runSubmit(context, kind, id, data);
    },
    async clearReport(context: WorkspaceContext, subjectId: string) {
      return runClearReport(context, subjectId);
    },
    async claim(context: WorkspaceContext, kinds: NativeDebugKind[], leaseMs: number) {
      return runClaim(context, kinds, leaseMs);
    },
    async renew(context: WorkspaceContext, job: StoredNativeDebugJob, leaseMs: number) {
      return runRenew(context, job, leaseMs);
    },
    progress(context: WorkspaceContext, job: StoredNativeDebugJob, progress: unknown) {
      return runProgress(context, job, progress);
    },
    async settle(context: WorkspaceContext, job: StoredNativeDebugJob, result: unknown, error?: ApiError) {
      return runSettle(context, job, error, result);
    },
    async get<T>(context: WorkspaceContext, kind: DocumentKind, id: string): Promise<T | undefined> {
      return await runGet(context, kind, id) as T | undefined;
    },
    async save<T>(context: WorkspaceContext, kind: DocumentKind, id: string, subjectId: string, body: T, options: {
      replace?: boolean; key?: string; fingerprint?: string;
    } = {}): Promise<T> {
      return await runSave(context, kind, options, id, body, subjectId) as T;
    },
    async history<T>(context: WorkspaceContext, subjectId?: string, cursorId?: string) {
      const page = await runHistory(context, cursorId, subjectId);
      return { ...page, items: page.items as T[] };
    },
    async deleteHistory(context: WorkspaceContext, id: string) {
      const changed = await runDeleteHistory(context, id);
      if (!changed) throw missingDebugRecord('history');
    },
  };
}

export type AgentDebugRecords = ReturnType<typeof createAgentDebugRecords>;
