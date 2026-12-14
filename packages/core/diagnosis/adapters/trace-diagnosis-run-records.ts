import { notifyWork } from '../../foundation/storage/runtime/work-notifications';
import { randomUUID } from 'node:crypto';
import type { WorkspaceContext } from '../../foundation/common/context/call-context';
import type { ApiError } from '../../foundation/common/errors/safe-error';
import { registerTransactions } from '../../foundation/storage/runtime/operation-host';
import { defineStatement as statement } from '../../foundation/storage/runtime/statements';
import type { ReadSession, TransactionRunner, WriteSession } from '../../foundation/storage/interfaces/transactional/session';
import type { DebugStatus } from '../interfaces/execution-diagnosis-service';
import {
  caseDiagnosisJobPrefix, type TraceDiagnosisRecords, type NativeDebugDocumentKind, type NativeDebugKind,
  type NativeDebugHistoryOptions, type NativeDebugSubmission, type StoredNativeDebugJob,
} from '../interfaces/internal/trace-diagnosis-records';
import { diagnosisError } from '../validation/diagnosis-input';

interface Scope { projectId: string; workspaceId: string; ownerId: string; kind: NativeDebugKind | NativeDebugDocumentKind }
interface Key extends Scope { id: string }
interface Operation extends Scope { key: string; digest: string }
interface JobRow {
  cursor_at?: string;
  owner_id: string;
  kind: NativeDebugKind;
  job_id: string;
  subject_id: string;
  request_id: string;
  fingerprint: string;
  status: DebugStatus;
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
const listAllJobs = statement<'read', Scope & { subjectId?: string }, JobRow>('read', 'native-debug.list-jobs',
  'SELECT * FROM diagnosis_native_jobs WHERE ' + owned + ' AND ($5::text IS NULL OR subject_id=$5) ORDER BY created_at DESC,job_id DESC LIMIT 100',
  s => [...scopeValues(s), s.subjectId ?? null]);
interface DiagnosisPageQuery { analyzerKeys: readonly string[]; executionId?: string; limit: number; before?: { at: string; id: string } }
const executionOf = "COALESCE(input_json::json->'submission'->>'executionId',input_json::json->'diagnosis'->>'executionId',input_json::json->'submission'->'evidence'->0->>'traceId',input_json::json->'diagnosis'->'evidence'->0->>'traceId')";
const mariaMethod = "(input_json::json->'binding'->'descriptor'->'ref'->>'key' COLLATE utf8mb4_nopad_bin)";
const mariaExecution = `(${executionOf} COLLATE utf8mb4_nopad_bin)`;
const diagnosisPage = statement<'read', { projectId: string; workspaceId: string; ownerId: string } & DiagnosisPageQuery, JobRow>(
  'read', 'native-debug.diagnosis-page',
  "SELECT *,created_at::text AS cursor_at FROM diagnosis_native_jobs WHERE project_id=$1 AND workspace_id=$2 AND owner_id=$3 AND kind='diagnosis' AND input_json::json->'binding'->'descriptor'->'ref'->>'key'=ANY($8::text[])" +
  ' AND ($4::text IS NULL OR ' + executionOf + '=$4) AND ($5::timestamptz IS NULL OR (created_at,job_id)<($5,$6))' +
  ' ORDER BY created_at DESC,job_id DESC LIMIT $7',
  q => [q.projectId,q.workspaceId,q.ownerId,q.executionId??null,q.before?.at??null,q.before?.id??null,q.limit+1,q.analyzerKeys], {
    sql: `SELECT *,DATE_FORMAT(created_at,'%Y-%m-%dT%H:%i:%s.%fZ') AS cursor_at FROM diagnosis_native_jobs
      WHERE project_id=$1 AND workspace_id=$2 AND owner_id=$3 AND kind='diagnosis'
        AND ${mariaMethod}=ANY($8::text[]) AND ($4 IS NULL OR ${mariaExecution}=$4)
        AND ($5 IS NULL OR (created_at,job_id)<($5,$6)) ORDER BY created_at DESC,job_id DESC LIMIT $7`,
    utcParams: [5],
  });
// The transactional index is a durable, coalescing outbox. A task mutation and its membership commit together.
type IndexScope = Pick<Scope, 'projectId' | 'workspaceId' | 'ownerId'>;
type Member = IndexScope & { key: string; id: string };
const indexScope = (q: IndexScope) => [q.projectId,q.workspaceId,q.ownerId];
const indexOwned = 'project_id=$1 AND workspace_id=$2 AND owner_id=$3';
const memberValues = (q: Member) => [...indexScope(q),q.key,q.id];
const reserveIndexHead = statement<'write',IndexScope,never>('write','diagnosis.execution-index-reserve',
  'INSERT INTO diagnosis_execution_index_heads(project_id,workspace_id,owner_id) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING',indexScope);
const lockIndexHead = statement<'lock',IndexScope,never>('lock','diagnosis.execution-index-lock',
  'SELECT revision FROM diagnosis_execution_index_heads WHERE '+indexOwned,indexScope);
const indexHead = statement<'read',IndexScope,{revision:string;published:string}>('read','diagnosis.execution-index-head',
  'SELECT revision::text AS revision,published_revision::text AS published FROM diagnosis_execution_index_heads WHERE '+indexOwned,indexScope);
const currentMember = statement<'read',Member,{present:number}>('read','diagnosis.execution-index-member',
  'SELECT present FROM diagnosis_execution_index WHERE '+indexOwned+' AND method_key=$4 AND execution_id=$5',memberValues);
const activeMember = statement<'read',Member,{job_id:string}>('read','diagnosis.execution-index-active',
  "SELECT job_id FROM diagnosis_native_jobs WHERE "+indexOwned+" AND kind='diagnosis' AND status IN ('pending','running','done')"+
  " AND input_json::json->'binding'->'descriptor'->'ref'->>'key'=$4 AND "+executionOf+'=$5 LIMIT 1',memberValues, {
    sql: `SELECT job_id FROM diagnosis_native_jobs WHERE ${indexOwned} AND kind='diagnosis' AND status IN ('pending','running','done')
      AND ${mariaMethod}=$4 AND ${mariaExecution}=$5 LIMIT 1`,
  });
const advanceIndex = statement<'write',IndexScope,{revision:string}>('write','diagnosis.execution-index-advance',
  'UPDATE diagnosis_execution_index_heads SET revision=revision+1 WHERE '+indexOwned+' RETURNING revision::text AS revision',indexScope);
const setMember = statement<'write',Member & {revision:string;present:number},never>('write','diagnosis.execution-index-set',
  'INSERT INTO diagnosis_execution_index(project_id,workspace_id,owner_id,method_key,execution_id,revision,present) VALUES ($1,$2,$3,$4,$5,$6,$7)'+
  ' ON CONFLICT(project_id,workspace_id,owner_id,method_key,execution_id) DO UPDATE SET revision=EXCLUDED.revision,present=EXCLUDED.present',
  q=>[...memberValues(q),q.revision,q.present]);
const indexChanges = statement<'read',IndexScope & {after:string;limit:number},{method_key:string;execution_id:string;revision:string;present:number}>('read','diagnosis.execution-index-changes',
  'SELECT method_key,execution_id,revision::text AS revision,present FROM diagnosis_execution_index WHERE '+indexOwned+' AND revision>$4::bigint ORDER BY diagnosis_execution_index.revision LIMIT $5',
  q=>[...indexScope(q),q.after,q.limit]);
const acknowledgeIndex = statement<'write',IndexScope & {from:string;to:string},never>('write','diagnosis.execution-index-acknowledge',
  'UPDATE diagnosis_execution_index_heads SET published_revision=$5::bigint WHERE '+indexOwned+' AND published_revision=$4::bigint AND revision>=$5::bigint',
  q=>[...indexScope(q),q.from,q.to]);

async function updateExecutionIndex(db: WriteSession, ownedKey: IndexScope, row: Pick<JobRow,'kind'|'input_json'>) {
  if (row.kind !== 'diagnosis') return;
  const input = JSON.parse(row.input_json);
  const submission = input.submission ?? input.diagnosis;
  const key = input.binding?.descriptor?.ref?.key;
  const id = submission?.executionId ?? submission?.evidence?.[0]?.traceId;
  if (typeof key !== 'string' || typeof id !== 'string') return;
  const member = {...ownedKey,key,id};
  await db.execute(reserveIndexHead,ownedKey);
  await db.lockRows(lockIndexHead,ownedKey,'exclusive');
  const present = (await db.query(activeMember,member)).length ? 1 : 0;
  const [previous] = await db.query(currentMember,member);
  if ((previous?.present ?? 0) === present) return;
  const {rows:[head]} = await db.execute(advanceIndex,ownedKey);
  await db.execute(setMember,{...member,revision:head.revision,present});
}
const lockRun = statement<'lock', Key, JobRow>('lock', 'native-debug.lock-diagnosis-run', selectJob, keyed);
const deleteRun = statement<'write', Key, never>('write', 'native-debug.delete-run',
  'DELETE FROM diagnosis_native_jobs WHERE ' + owned + " AND job_id=$5 AND status IN ('done','failed','skipped')", keyed);
const deleteRunOperations = statement<'write', Key, never>('write', 'native-debug.delete-run-operations',
  'DELETE FROM diagnosis_native_operations WHERE ' + owned + ' AND record_id=$5', keyed);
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
const settleJob = statement<'write', Key & { token: string; status: DebugStatus; result?: unknown; error?: ApiError }, never>('write', 'native-debug.settle',
  "UPDATE diagnosis_native_jobs SET status=$7,result_json=COALESCE($8, CASE WHEN kind IN ('case-diagnosis','debug','trace-diagnosis','diagnosis') THEN result_json END)," +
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
  kind === 'workbench' || kind === 'history' ? 'DEBUG_WORKBENCH_NOT_FOUND' : 'TRACE_DIAGNOSIS_REPORT_NOT_FOUND',
  'not-found', 'The diagnostic record was not found.');
const conflict = (kind: Scope['kind']) => diagnosisError(kind === 'diagnosis' ? 'DIAGNOSIS_IDEMPOTENCY_CONFLICT' : 'TRACE_DIAGNOSIS_IDEMPOTENCY_CONFLICT', 'conflict', 'This idempotency key belongs to a different request.');
const iso = (value?: Date | string | null) => value ? new Date(value).toISOString() : undefined;

function decode(row: JobRow): StoredNativeDebugJob {
  return {
    id: row.job_id, ownerId: row.owner_id, subjectId: row.subject_id, kind: row.kind, status: row.status,
    requestId: row.request_id, fingerprint: row.fingerprint, leaseToken: row.lease_token ?? undefined,
    input: JSON.parse(row.input_json) as unknown, result: row.result_json ? JSON.parse(row.result_json) as unknown : undefined,
    error: row.error_json ? JSON.parse(row.error_json) as ApiError : undefined,
    cursorAt: row.cursor_at??iso(row.created_at)!,
    createdAt: iso(row.created_at)!, startedAt: iso(row.started_at), finishedAt: iso(row.finished_at),
  };
}

async function readOne(db: ReadSession, key: Key) {
  const [row] = await db.query(getJob, key);
  return row && decode(row);
}
async function replay(db: ReadSession, op: Operation) {
  const [row] = await db.query(selectOperation, op);
  if (row && row.fingerprint !== op.digest) throw conflict(op.kind);
  return row?.record_id;
}
async function reserve(db: WriteSession, op: Operation, recordId: string) {
  if ((await db.execute(insertOperation, { ...op, recordId })).affectedRows) return undefined;
  return replay(db, op);
}

export function createTraceDiagnosisRecords(runner: TransactionRunner<WorkspaceContext>): TraceDiagnosisRecords {
  const operations = registerTransactions(runner, 'workspace', 'diagnosis.trace-diagnosis');
  const runLatest = operations.snapshot('latest', async (db, context, kind: NativeDebugKind, subjectId: string) => {
    const ownedKey = scope(context, kind);
    const [head] = await db.query(getHead, { ...ownedKey, id: subjectId });
    return head?.job_id ? readOne(db, { ...ownedKey, id: head.job_id }) : undefined;
  });
  const runDelete = operations.transaction('delete-runs', async (db, context, ids: readonly string[], kind: NativeDebugKind = 'trace-diagnosis') => {
    const ownedKey = scope(context, kind);
    for (const id of ids) {
      const row = await readOne(db, { ...ownedKey, id });
      if (!row) throw diagnosisError('TRACE_DIAGNOSIS_RUN_NOT_FOUND', 'not-found', 'The diagnosis run was not found.');
      if (row.status === 'pending' || row.status === 'running') throw diagnosisError('TRACE_DIAGNOSIS_RUN_ACTIVE', 'conflict', 'Stop the selected diagnosis before deleting its history.');
    }
    for (const id of ids) {
      await db.execute(deleteRunOperations, { ...ownedKey, id });
      const [row]=await db.query(getJob,{...ownedKey,id});
      await db.execute(deleteRun, { ...ownedKey, id });
      if(row) await updateExecutionIndex(db,ownedKey,row);
    }
    return { deletedIds: ids };
  });
  const runDiagnosisPage = operations.snapshot('diagnosis-page', async (db, context, query: DiagnosisPageQuery) =>
    (await db.query(diagnosisPage, { projectId:context.projectId,workspaceId:context.workspaceId,ownerId:context.principalId,...query })).map(decode));
  const runExecutionIndexBatch = operations.snapshot('execution-index-batch',async(db,context,limit:number)=>{
    const ownedKey=scope(context,'diagnosis');
    const [head]=await db.query(indexHead,ownedKey);
    if(!head) return {from:'0',to:'0',revision:'0',entries:[]};
    const rows=head.published===head.revision ? [] : await db.query(indexChanges,{...ownedKey,after:head.published,limit:Math.max(1,Math.min(256,limit))});
    return {from:head.published,to:rows.at(-1)?.revision??head.published,revision:head.revision,
      entries:rows.map(row=>({key:row.method_key,id:row.execution_id,revision:row.revision,present:row.present===1}))};
  });
  const runAcknowledgeIndex = operations.transaction('acknowledge-execution-index',async(db,context,from:string,to:string)=>{
    await db.execute(acknowledgeIndex,{...scope(context,'diagnosis'),from,to});
  });
  const runDeleteDiagnosis = operations.transaction('delete-diagnosis-history', async (db, context, entries: readonly {id:string;kind:NativeDebugKind}[]) => {
    // All rows are locked in one stable order and all validation precedes mutation.
    for (const entry of [...entries].sort((a,b)=>a.id.localeCompare(b.id))) {
      const [row] = await db.lockRows(lockRun,{...scope(context,entry.kind),id:entry.id},'exclusive');
      if (!row) throw diagnosisError('DIAGNOSIS_RUN_NOT_FOUND','not-found','The diagnosis run was not found.');
      if ((JSON.parse(row.input_json) as { origin?: { source?: { type?: string } } }).origin?.source?.type === 'experiment.case') throw diagnosisError('DIAGNOSIS_SOURCE_RECORD_RETAINED','conflict','Experiment diagnosis records are retained with their source.');
      if (row.status==='pending'||row.status==='running') throw diagnosisError('DIAGNOSIS_RUN_ACTIVE','conflict','Stop the selected diagnosis before deleting its history.');
    }
    for (const entry of entries) {
      const ownedKey={...scope(context,entry.kind),id:entry.id};
      const [row]=await db.query(getJob,ownedKey);
      await db.execute(deleteRun,ownedKey);
      if(row) await updateExecutionIndex(db,ownedKey,row);
    }
    // Keep creation receipts. Replaying a deleted task must not resurrect it.
    return {deletedIds:entries.map(entry=>entry.id)};
  });
  const runListAll = operations.snapshot('list-jobs', async (db, context, kind: NativeDebugKind, subjectId?: string) =>
    (await db.query(listAllJobs, { ...scope(context, kind), subjectId })).map(decode));
  const runCancel = operations.transaction('cancel-job', async (db, context, kind: NativeDebugKind, id: string) => {
    const ownedKey={...scope(context,kind),id};
    const [row]=await db.query(getJob,ownedKey);
    const changed=(await db.execute(cancelJob,ownedKey)).affectedRows>0;
    if(changed&&row) await updateExecutionIndex(db,ownedKey,row);
    return changed;
  });
  const runJob = operations.snapshot('job', (db, context, kind: NativeDebugKind, id: string) => readOne(db, { ...scope(context, kind), id }));
  const runList = operations.snapshot('list-subject-jobs', async (db, context, kind: NativeDebugKind, id: string) =>
    (await db.query(listJobs, { ...scope(context, kind), id })).map(row =>
      ({ id: row.job_id, status: row.status, createdAt: iso(row.created_at)! })));
  const runPreviouslySubmitted = operations.snapshot('previously-submitted', async (db, context, kind: NativeDebugKind, key: string, digest: string) => {
    const ownedKey = scope(context, kind);
    const id = await replay(db, { ...ownedKey, key, digest });
    if (!id) return undefined;
    const job=await readOne(db,{...ownedKey,id});
    if(!job) throw diagnosisError('DIAGNOSIS_RUN_DELETED','not-found','The previously submitted diagnosis was deleted. Use a new request key to start a new task.');
    return job;
  });
  const runSubmit = operations.transaction('submit', async (db, context, kind: NativeDebugKind, id: string, data: NativeDebugSubmission) => {
    const ownedKey = scope(context, kind);
    const op = { ...ownedKey, key: data.key, digest: data.digest };
    const prior = await reserve(db, op, id);
    if(prior){const previous=await readOne(db,{...ownedKey,id:prior});if(!previous)throw diagnosisError('DIAGNOSIS_RUN_DELETED','not-found','The previously submitted task was deleted.');return previous;}
    const subjectId = data.subjectId ?? id;
    if (data.subjectId && kind !== 'case-diagnosis' && kind !== 'diagnosis') {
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
    await updateExecutionIndex(db,ownedKey,row);
    await notifyWork(db, kind === 'diagnosis' || kind === 'trace-diagnosis' ? 'diagnosis' : kind === 'case-diagnosis' ? kind : kind === 'workbench' ? 'debug-workbench' : 'trace-diagnosis');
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
  ) => {
    const ownedKey=scope(context,job.kind);
    const changed=(await db.execute(settleJob, {
      ...ownedKey, id: job.id, token: job.leaseToken!, status: error ? 'failed' : 'done', result, error,
    })).affectedRows>0;
    if(changed) await updateExecutionIndex(db,ownedKey,{kind:job.kind,input_json:JSON.stringify(job.input)});
    return changed;
  });
  const runGet = operations.snapshot('get', async (db, context, kind: NativeDebugDocumentKind, id: string) => {
    const [row] = await db.query(getDocument, { ...scope(context, kind), id });
    return row && JSON.parse(row.payload_json) as unknown;
  });
  const runSave = operations.transaction('save', async (
    db, context, kind: NativeDebugDocumentKind, options: NativeDebugHistoryOptions,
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
    executionIndexBatch:runExecutionIndexBatch,
    acknowledgeExecutionIndex:runAcknowledgeIndex,
    listDiagnosisRuns(context: WorkspaceContext, query: DiagnosisPageQuery) { return runDiagnosisPage(context,query); },
    deleteDiagnosisRuns(context: WorkspaceContext, entries: readonly {id:string;kind:NativeDebugKind}[]) { return runDeleteDiagnosis(context,entries); },
    deleteRuns(context: WorkspaceContext, ids: readonly string[], kind: NativeDebugKind = 'trace-diagnosis') { return runDelete(context, ids, kind); },
    listJobs(context: WorkspaceContext, kind: NativeDebugKind, subjectId?: string) { return runListAll(context, kind, subjectId); },
    cancel(context: WorkspaceContext, kind: NativeDebugKind, id: string) { return runCancel(context, kind, id); },
    job(context: WorkspaceContext, kind: NativeDebugKind, id: string) {
      return runJob(context, kind, id);
    },
    list(context: WorkspaceContext, kind: NativeDebugKind, subjectId: string) {
      return runList(context, kind, subjectId);
    },
    async previouslySubmitted(context: WorkspaceContext, kind: NativeDebugKind, key: string, digest: string) {
      return runPreviouslySubmitted(context, kind, key, digest);
    },
    async submit(context: WorkspaceContext, kind: NativeDebugKind, data: NativeDebugSubmission) {
      const id = (kind === 'case-diagnosis' ? caseDiagnosisJobPrefix : kind === 'trace-diagnosis' ? 'trace-diagnosis-run-' : kind === 'diagnosis' ? 'diagnosis-run-' : 'diagnostic-job-') + randomUUID();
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
    async get<T>(context: WorkspaceContext, kind: NativeDebugDocumentKind, id: string): Promise<T | undefined> {
      return await runGet(context, kind, id) as T | undefined;
    },
    async save<T>(context: WorkspaceContext, kind: NativeDebugDocumentKind, id: string, subjectId: string, body: T, options: NativeDebugHistoryOptions = {}): Promise<T> {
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
