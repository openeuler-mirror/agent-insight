import { registerTransactions } from '../../foundation/storage/runtime/operation-host';
import type { WorkspaceContext } from '../../foundation/common/context/call-context';
import { defineStatement as statement } from '../../foundation/storage/runtime/statements';
import type { ReadSession, TransactionRunner } from '../../foundation/storage/interfaces/transactional/session';
import { workbenchError } from '../validation/workbench-evaluation-input';
import type {
  StaticRecord as Entry, WorkbenchQualityQuery, WorkbenchQualityRecords,
} from '../interfaces/internal/workbench-quality-records';

type Scope = { projectId: string; workspaceId: string; ownerId: string };
type Selector = Scope & { id: string };
type Operation = Scope & { kind: Entry['kind']; key: string; digest: string };
type Row = { state_json: string };
type List = Scope & WorkbenchQualityQuery;
const owned = 'project_id=$1 AND workspace_id=$2 AND owner_id=$3';
const values = (s: Scope) => [s.projectId, s.workspaceId, s.ownerId];
const selected = owned + " AND record_id=$4 AND record_kind='static'";
const byId = (s: Selector) => [...values(s), s.id];
const operationValues = (s: Operation) => [...values(s), s.kind, s.key];
const readSql = 'SELECT state_json FROM workbench_quality_records WHERE ' + selected;
const get = statement<'read', Selector, Row>('read', 'workbench.quality-get', readSql, byId);
const retiredRepair = statement<'read', Selector, Row & { asset_name: string; asset_version: number | string }>(
  'read', 'workbench.quality-retired-repair',
  'SELECT asset_name,asset_version,state_json FROM workbench_quality_records WHERE ' + owned +
  " AND record_id=$4 AND record_kind='repair' AND status='optimization_cancelled'", byId);
const list = statement<'read', List, Row>('read', 'workbench.quality-list',
  'SELECT state_json FROM workbench_quality_records WHERE ' + owned +
  ' AND record_kind=$4 AND ($5::text IS NULL OR asset_name=$5 AND asset_version=$6)' +
  " AND session_id='' ORDER BY created_at DESC, record_id DESC LIMIT $7",
  q => [...values(q), q.kind, q.asset?.name ?? null, q.asset?.version ?? null, q.limit]);
const insert = statement<'write', Scope & { entry: Entry }, never>('write', 'workbench.quality-create',
  'INSERT INTO workbench_quality_records(project_id,workspace_id,owner_id,record_id,record_kind,asset_name,asset_version,session_id,content_digest,status,state_json)' +
  ' VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) ON CONFLICT DO NOTHING',
  s => [...values(s), s.entry.id, s.entry.kind, s.entry.asset.name, s.entry.asset.version, '',
    s.entry.contentHash, s.entry.overview.evaluation?.status ?? 'completed', JSON.stringify(s.entry)]);
const findOperation = statement<'read', Operation, { request_digest: string; response_id: string }>('read', 'workbench.quality-operation',
  'SELECT request_digest,response_id FROM workbench_quality_operations WHERE ' + owned + ' AND operation_kind=$4 AND operation_key=$5', operationValues);
const saveOperation = statement<'write', Operation & { responseId: string }, never>('write', 'workbench.quality-save-operation',
  'INSERT INTO workbench_quality_operations(project_id,workspace_id,owner_id,operation_kind,operation_key,request_digest,response_id)' +
  ' VALUES($1,$2,$3,$4,$5,$6,$7) ON CONFLICT DO NOTHING', s => [...operationValues(s), s.digest, s.responseId]);

const missing = () => workbenchError('WORKBENCH_QUALITY_NOT_FOUND', 'The static evaluation was not found.', 'not-found');
const keyConflict = () => workbenchError('WORKBENCH_QUALITY_IDEMPOTENCY_CONFLICT', 'The operation key is already used for a different request.', 'conflict');
const scope = (s: WorkspaceContext): Scope => ({ projectId: s.projectId, workspaceId: s.workspaceId, ownerId: s.principalId });

function unpack(row: Row): Entry {
  return JSON.parse(row.state_json) as Entry;
}

async function find(db: ReadSession, selector: Selector) {
  const [row] = await db.query(get, selector);
  if (!row) throw missing();
  return unpack(row);
}

export function createWorkbenchQualityRecords(runner: TransactionRunner<WorkspaceContext>): WorkbenchQualityRecords {
  const storage = registerTransactions(runner, 'workspace', 'evaluation.workbench-quality');
  const getOperation = storage.snapshot('get', (db, context, id: string) => find(db, { ...scope(context), id }));
  const getRetiredRepair = storage.snapshot('get-retired-repair', async (db, context, id: string) => {
    const [row] = await db.query(retiredRepair, { ...scope(context), id });
    if (!row) return;
    // Historical snapshots also contain the entire Skill and model inputs.
    const { status, cancellationReason, updatedAt }: Record<string, unknown> = JSON.parse(row.state_json);
    if (status !== 'optimization_cancelled' || cancellationReason !== 'WORKBENCH_REPAIR_RETIRED' ||
        typeof updatedAt !== 'string') return;
    return { id, skillName: row.asset_name, baseVersion: Number(row.asset_version), status, cancellationReason, updatedAt } as const;
  });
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
    const reused = !created.affectedRows;
    return { record: await find(db, selector), reused };
  });
  return {
    get: getOperation,
    getRetiredRepair,
    list: listOperation,
    findOperation: findReceiptOperation,
    save: saveRecordOperation,
  };
}
