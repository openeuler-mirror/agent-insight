import { notifyWork } from '../../foundation/storage/runtime/work-notifications';
import { registerTransactions } from '../../foundation/storage/runtime/operation-host';
import { randomUUID } from 'node:crypto';
import type { WorkspaceContext } from '../../foundation/common/context/call-context';
import { defineStatement as statement } from '../../foundation/storage/runtime/statements';
import type { ReadSession, TransactionRunner } from '../../foundation/storage/interfaces/transactional/session';
import { workbenchError } from '../validation/workbench-evaluation-input';
import type {
  RepairRecord, WorkbenchQualityEntry as Entry, WorkbenchQualityQuery, WorkbenchQualityRecords,
} from '../interfaces/internal/workbench-quality-records';

type Scope = { projectId: string; workspaceId: string; ownerId: string };
type Selector = Scope & { id: string };
type Operation = Scope & { kind: Entry['kind']; key: string; digest: string };
type Row = { state_json: string; status: string; owner_id: string; updated_at: Date | string };
type List = Scope & WorkbenchQualityQuery;
const owned = 'project_id=$1 AND workspace_id=$2 AND owner_id=$3';
const values = (s: Scope) => [s.projectId, s.workspaceId, s.ownerId];
const selected = owned + ' AND record_id=$4';
const byId = (s: Selector) => [...values(s), s.id];
const operationValues = (s: Operation) => [...values(s), s.kind, s.key];
const readSql = 'SELECT state_json,status,owner_id,updated_at FROM workbench_quality_records WHERE ' + selected;
const get = statement<'read', Selector, Row>('read', 'workbench.quality-get', readSql, byId);
const lock = statement<'lock', Selector, Row>('lock', 'workbench.quality-lock', readSql, byId);
const list = statement<'read', List, Row>('read', 'workbench.quality-list',
  'SELECT state_json,status,owner_id,updated_at FROM workbench_quality_records WHERE ' + owned +
  ' AND record_kind=$4 AND ($5::text IS NULL OR asset_name=$5 AND asset_version=$6)' +
  ' AND ($7::text IS NULL OR session_id=$7) ORDER BY created_at DESC, record_id DESC LIMIT $8',
  q => [...values(q), q.kind, q.asset?.name ?? null, q.asset?.version ?? null, q.sessionId ?? null, q.limit]);
const insert = statement<'write', Scope & { entry: Entry }, never>('write', 'workbench.quality-create',
  'INSERT INTO workbench_quality_records(project_id,workspace_id,owner_id,record_id,record_kind,asset_name,asset_version,session_id,content_digest,status,state_json)' +
  ' VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) ON CONFLICT DO NOTHING',
  s => [...values(s), s.entry.id, s.entry.kind, s.entry.asset.name, s.entry.asset.version, s.entry.asset.sessionId ?? '',
    s.entry.contentHash, s.entry.kind === 'static' ? s.entry.overview.evaluation?.status ?? 'completed' : s.entry.status, JSON.stringify(s.entry)]);
const findOperation = statement<'read', Operation, { request_digest: string; response_id: string }>('read', 'workbench.quality-operation',
  'SELECT request_digest,response_id FROM workbench_quality_operations WHERE ' + owned + ' AND operation_kind=$4 AND operation_key=$5', operationValues);
const saveOperation = statement<'write', Operation & { responseId: string }, never>('write', 'workbench.quality-save-operation',
  'INSERT INTO workbench_quality_operations(project_id,workspace_id,owner_id,operation_kind,operation_key,request_digest,response_id)' +
  ' VALUES($1,$2,$3,$4,$5,$6,$7) ON CONFLICT DO NOTHING', s => [...operationValues(s), s.digest, s.responseId]);
const update = statement<'write', Selector & { entry: RepairRecord }, never>('write', 'workbench.quality-update',
  'UPDATE workbench_quality_records SET status=$5,state_json=$6,updated_at=clock_timestamp(),lease_token=NULL,lease_until=NULL WHERE ' + selected,
  s => [...byId(s), s.entry.status, JSON.stringify(s.entry)]);
const ready = "(status='queued' OR (status='running' AND lease_until<=clock_timestamp()))";
const claim = statement<'write', Pick<Scope, 'projectId' | 'workspaceId'> & { token: string; leaseMs: number }, Row>(
  'write', 'workbench.quality-claim',
  "UPDATE workbench_quality_records SET status='running',lease_token=$3,lease_until=clock_timestamp()+($4::integer*interval '1 millisecond')," +
  "updated_at=clock_timestamp() WHERE project_id=$1 AND workspace_id=$2 AND record_kind='repair' AND " + ready +
  " AND (owner_id,record_id)=(SELECT owner_id,record_id FROM workbench_quality_records WHERE project_id=$1 AND workspace_id=$2" +
  " AND record_kind='repair' AND " + ready + ' ORDER BY created_at,record_id LIMIT 1) RETURNING *',
  s => [s.projectId, s.workspaceId, s.token, s.leaseMs]);
const currentLease = selected + " AND status='running' AND lease_token=$5 AND lease_until>clock_timestamp()";
const renew = statement<'write', Selector & { token: string; leaseMs: number }, never>('write', 'workbench.quality-renew',
  "UPDATE workbench_quality_records SET lease_until=clock_timestamp()+($6::integer*interval '1 millisecond') WHERE " +
  currentLease, s => [...byId(s), s.token, s.leaseMs]);
// Reserve an attempt before the external call without releasing the current worker's lease.
const checkpoint = statement<'write', Selector & { token: string; entry: RepairRecord }, never>('write', 'workbench.quality-checkpoint',
  'UPDATE workbench_quality_records SET state_json=$6,updated_at=clock_timestamp() WHERE ' + currentLease,
  s => [...byId(s), s.token, JSON.stringify(s.entry)]);
const finish = statement<'write', Selector & { token: string; entry: RepairRecord }, never>('write', 'workbench.quality-finish',
  'UPDATE workbench_quality_records SET status=$6,state_json=$7,updated_at=clock_timestamp(),lease_token=NULL,lease_until=NULL WHERE ' +
  currentLease, s => [...byId(s), s.token, s.entry.status, JSON.stringify(s.entry)]);

const missing = () => workbenchError('WORKBENCH_QUALITY_NOT_FOUND', 'The workbench evaluation or repair was not found.', 'not-found');
const keyConflict = () => workbenchError('WORKBENCH_QUALITY_IDEMPOTENCY_CONFLICT', 'The operation key is already used for a different request.', 'conflict');
const scope = (s: WorkspaceContext): Scope => ({ projectId: s.projectId, workspaceId: s.workspaceId, ownerId: s.principalId });

function unpack(row: Row): Entry {
  const data = JSON.parse(row.state_json) as Entry;
  return data.kind === 'repair' ? { ...data, status: row.status as RepairRecord['status'], updatedAt: new Date(row.updated_at).toISOString() } : data;
}

async function find(db: ReadSession, selector: Selector) {
  const [row] = await db.query(get, selector);
  if (!row) throw missing();
  return unpack(row);
}

export function createWorkbenchQualityRecords(runner: TransactionRunner<WorkspaceContext>): WorkbenchQualityRecords {
  const storage = registerTransactions(runner, 'workspace', 'evaluation.workbench-quality');
  const getOperation = storage.snapshot('get', (db, context, id: string) => find(db, { ...scope(context), id }));
  const listOperation = storage.snapshot('list',
    async (db, context, query: WorkbenchQualityQuery) =>
      (await db.query(list, { ...scope(context), ...query })).map(unpack));
  async function readReceipt(db: ReadSession, operation: Operation) {
    const [prior] = await db.query(findOperation, operation);
    if (!prior) return;
    if (prior.request_digest !== operation.digest) throw keyConflict();
    return find(db, { ...operation, id: prior.response_id });
  }
  const findReceiptOperation = storage.snapshot('find-operation', (db, context, kind: Entry['kind'], key: string, digest: string) =>
    readReceipt(db, { ...scope(context), kind, key, digest }));
  const saveRecordOperation = storage.transaction('save', async (db, context, entry: Entry, key: string, digest: string) => {
    const scoped = scope(context);
    const operation = { ...scoped, kind: entry.kind, key, digest };
    const prior = await readReceipt(db, operation);
    if (prior) return { record: prior, reused: true };
    const created = await db.execute(insert, { ...scoped, entry });
    const receipt = await db.execute(saveOperation, { ...operation, responseId: entry.id });
    if (!receipt.affectedRows) {
      const [record] = await db.query(findOperation, operation);
      if (!record || record.request_digest !== digest || record.response_id !== entry.id) throw keyConflict();
    }
    const selector = { ...scoped, id: entry.id };
    let reused = !created.affectedRows;
    if (entry.kind === 'repair' && entry.status === 'queued') {
      // A repair has a stable ID per session and evaluation. Only a new user action can restart it.
      if (reused && receipt.affectedRows) {
        const [existing] = await db.lockRows(lock, selector, 'exclusive');
        if (!existing) throw missing();
        if (existing.status === 'optimization_failed' || existing.status === 'optimization_cancelled') {
          await db.execute(update, { ...selector, entry });
          reused = false;
        }
      }
      if (!reused) await notifyWork(db, 'workbench-repair');
    }
    return { record: await find(db, selector), reused };
  });
  const changeOperation = storage.transaction('change',
    async (db, context, id: string, transform: (prior: RepairRecord) => RepairRecord) => {
      const selector = { ...scope(context), id };
      const [row] = await db.lockRows(lock, selector, 'exclusive');
      if (!row) throw missing();
      const record = unpack(row);
      if (record.kind !== 'repair') throw missing();
      const entry = transform(record);
      if (entry !== record) {
        await db.execute(update, { ...selector, entry });
        if (entry.status === 'queued') await notifyWork(db, 'workbench-repair');
      }
      return entry;
    });
  const claimOperation = storage.transaction('claim',
    async (db, context, token: string, leaseMs: number) => {
      const [row] = (await db.execute(claim, { projectId: context.projectId, workspaceId: context.workspaceId, token, leaseMs })).rows;
      if (!row) return;
      return { context: { ...context, principalId: row.owner_id }, token, record: unpack(row) as RepairRecord };
    });
  const renewOperation = storage.transaction('renew',
    async (db, context, id: string, token: string, leaseMs: number) =>
      Boolean((await db.execute(renew, { ...scope(context), id, token, leaseMs })).affectedRows));
  const checkpointOperation = storage.transaction('checkpoint',
    async (db, context, entry: RepairRecord, token: string) =>
      Boolean((await db.execute(checkpoint, { ...scope(context), id: entry.id, token, entry })).affectedRows));
  const finishOperation = storage.transaction('finish',
    async (db, context, entry: RepairRecord, token: string) =>
      Boolean((await db.execute(finish, { ...scope(context), id: entry.id, token, entry })).affectedRows));

  return {
    get: getOperation,
    list: listOperation,
    findOperation: findReceiptOperation,
    save: saveRecordOperation,
    change: changeOperation,
    claim(context: WorkspaceContext, leaseMs: number) {
      const token = randomUUID();
      return claimOperation(context, token, leaseMs);
    },
    renew: renewOperation,
    checkpoint: checkpointOperation,
    finish: finishOperation,
  };
}
