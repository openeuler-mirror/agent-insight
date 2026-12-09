import { notifyWork } from '../../foundation/storage/runtime/work-notifications';
import { registerTransactions } from '../../foundation/storage/runtime/operation-host';
import { hasStorageUniqueConflict } from '../../foundation/storage/runtime/transaction-failure';
import type { WorkspaceContext } from '../../foundation/common/context/call-context';
import { defineStatement as statement } from '../../foundation/storage/runtime/statements';
import type { ReadSession, TransactionRunner } from '../../foundation/storage/interfaces/transactional/session';
import type {
  BatchCommand, BatchWork, ClaimedRecordedBatch, RecordedBatchRepository, RecordedBatchSnapshot, RunReceipt,
  SavedBatchRow,
} from '../interfaces/internal/recorded-batch';
import { batchOutputRequired, recordedBatchConflict, recordedBatchNotFound } from '../application/recorded-batch';
import { invalidEvaluationRequest } from '../validation/evaluation-request-input';
import type { EvaluationBatchConfig, EvaluationBatchTask, RecordedTraceSelection } from '../interfaces/evaluation-batch-service';

type Scope = { projectId: string; workspaceId: string; ownerId: string };
type Batch = Scope & { id: string };
type Run = Batch & { runId: string };
type Lease = Run & { token: string; leaseMs?: number };
type Operation = Batch & { key: string };
type Key = Scope & { key: string };

interface StoredTask {
  batch_id: string;
  name: string;
  created_at: string;
  config_json: string;
  rows_json: string;
}
interface JoinedTask extends StoredTask {
  run_id: string | null;
  active_sources: string | null;
  executing: boolean;
}
interface ActiveRun {
  run_id: string;
  sources_json: string;
}
interface Runnable extends ActiveRun {
  owner_id: string;
  batch_id: string;
}

const workspace = 'project_id=$1 AND workspace_id=$2';
const owned = workspace + ' AND owner_id=$3';
const batch = owned + ' AND batch_id=$4';
const running = "state IN ('queued', 'running')";
const claimable = "(state='queued' OR (state='running' AND lease_until<=clock_timestamp()))";
const lease = "state='running' AND lease_token=$6 AND lease_until>clock_timestamp()";
const workspaceValues = (s: Pick<Scope, 'projectId' | 'workspaceId'>) => [s.projectId, s.workspaceId];
const ownerValues = (s: Scope) => [...workspaceValues(s), s.ownerId];
const batchValues = (s: Batch) => [...ownerValues(s), s.id];
const runValues = (s: Run) => [...batchValues(s), s.runId];
const operationValues = (s: Operation) => [...batchValues(s), s.key];
const scope = (c: WorkspaceContext): Scope => ({ projectId: c.projectId, workspaceId: c.workspaceId, ownerId: c.principalId });
const taskFields = 'batch_id, name, created_at, config_json, rows_json';
const joinActive = ' FROM evaluation_recorded_batches b LEFT JOIN evaluation_recorded_batch_runs r ON ' +
  '(b.project_id,b.workspace_id,b.owner_id,b.batch_id)=(r.project_id,r.workspace_id,r.owner_id,r.batch_id) AND r.' + running;
const executing = `COALESCE(r.sources_json LIKE '{"kind":"execute"%', false) AS executing`;
const readBatch = statement<'read', Batch, JoinedTask>('read', 'evaluation.read-recorded-batch',
  'SELECT b.*, r.run_id, r.sources_json AS active_sources, ' + executing + joinActive +
  ' WHERE b.project_id=$1 AND b.workspace_id=$2 AND b.owner_id=$3 AND b.batch_id=$4', batchValues);
const readConfig = statement<'read', Batch, Pick<StoredTask, 'config_json'>>('read', 'evaluation.read-recorded-batch-config',
  'SELECT config_json FROM evaluation_recorded_batches WHERE ' + batch, batchValues);
const listBatches = statement<'read', Scope, JoinedTask>('read', 'evaluation.list-recorded-batches',
  "SELECT b.batch_id, b.name, b.created_at, b.config_json, '[]' AS rows_json, r.run_id, NULL AS active_sources, " + executing + joinActive +
  ' WHERE b.project_id=$1 AND b.workspace_id=$2 AND b.owner_id=$3 ORDER BY b.created_at DESC, b.batch_id DESC LIMIT 200', ownerValues);
const lockBatch = statement<'lock', Batch, StoredTask>('lock', 'evaluation.lock-recorded-batch',
  'SELECT ' + taskFields + ' FROM evaluation_recorded_batches WHERE ' + batch, batchValues);
const createBatch = statement<'write', Batch & { task: EvaluationBatchTask; key: string; digest: string; rows: readonly SavedBatchRow[] }, never>('write', 'evaluation.create-recorded-batch',
  'INSERT INTO evaluation_recorded_batches (project_id,workspace_id,owner_id,batch_id,name,created_at,config_json,rows_json,create_key,create_digest)' +
  ' VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)',
  s => [...batchValues(s), s.task.taskName, s.task.createdAt, JSON.stringify(s.task.config), JSON.stringify(s.rows), s.key, s.digest], { utcParams: [6] });
const findCreated = statement<'read', Key, StoredTask & { create_digest: string }>('read', 'evaluation.read-recorded-batch-create',
  "SELECT batch_id, name, created_at, config_json, '[]' AS rows_json, create_digest FROM evaluation_recorded_batches WHERE " + owned + ' AND create_key=$4',
  s => [...ownerValues(s), s.key]);
const renameBatch = statement<'write', Batch & { name: string }, never>('write', 'evaluation.rename-recorded-batch',
  'UPDATE evaluation_recorded_batches SET name=$5 WHERE ' + batch, s => [...batchValues(s), s.name]);
const saveRows = statement<'write', Batch & { rows: readonly SavedBatchRow[] }, never>('write', 'evaluation.recorded-batch-save-results',
  'UPDATE evaluation_recorded_batches SET rows_json=$5 WHERE ' + batch, s => [...batchValues(s), JSON.stringify(s.rows)]);
const activeRun = statement<'read', Batch, ActiveRun>('read', 'evaluation.recorded-batch-active-run',
  'SELECT run_id, sources_json FROM evaluation_recorded_batch_runs WHERE ' + batch + ' AND ' + running, batchValues);
const listActive = statement<'read', Scope, { batch_id: string }>('read', 'evaluation.recorded-batch-active-owner',
  'SELECT batch_id FROM evaluation_recorded_batch_runs WHERE ' + owned + ' AND ' + running + ' ORDER BY batch_id', ownerValues);
const queue = statement<'write', Run & { work: BatchWork }, never>('write', 'evaluation.queue-recorded-batch-run',
  'INSERT INTO evaluation_recorded_batch_runs (project_id,workspace_id,owner_id,batch_id,run_id,sources_json,state,queued_at)' +
  " VALUES ($1,$2,$3,$4,$5,$6,'queued',clock_timestamp())", s => [...runValues(s), JSON.stringify(s.work)]);
const cancel = statement<'write', Run, never>('write', 'evaluation.cancel-recorded-batch-run',
  "UPDATE evaluation_recorded_batch_runs SET state='cancelled', lease_token=NULL, lease_until=NULL, sources_json='[]' WHERE " +
  batch + ' AND run_id=$5 AND ' + running, runValues);
const receipt = statement<'read', Operation, { request_digest: string; result_json: string }>('read', 'evaluation.read-recorded-batch-operation',
  'SELECT request_digest,result_json FROM evaluation_recorded_batch_operations WHERE ' + batch + ' AND operation_key=$5', operationValues);
const saveReceipt = statement<'write', Operation & { digest: string; receipt: RunReceipt }, never>('write', 'evaluation.record-recorded-batch-operation',
  'INSERT INTO evaluation_recorded_batch_operations (project_id,workspace_id,owner_id,batch_id,operation_key,request_digest,result_json)' +
  ' VALUES ($1,$2,$3,$4,$5,$6,$7)', s => [...operationValues(s), s.digest, JSON.stringify(s.receipt)]);
const claimRun = statement<'write', Pick<Scope, 'projectId' | 'workspaceId'> & { token: string; leaseMs: number }, Runnable>(
  'write', 'evaluation.claim-recorded-batch-run',
  "UPDATE evaluation_recorded_batch_runs SET state='running', lease_token=$3, lease_until=clock_timestamp()+($4::integer*interval '1 millisecond') WHERE " +
  workspace + ' AND ' + claimable + ' AND (owner_id,batch_id,run_id)=(SELECT owner_id,batch_id,run_id FROM evaluation_recorded_batch_runs WHERE ' +
  workspace + ' AND ' + claimable + ' ORDER BY queued_at,run_id LIMIT 1) RETURNING owner_id,batch_id,run_id,sources_json',
  s => [...workspaceValues(s), s.token, s.leaseMs]);
const renew = statement<'write', Lease, never>('write', 'evaluation.renew-recorded-batch-run',
  "UPDATE evaluation_recorded_batch_runs SET lease_until=clock_timestamp()+($7::integer*interval '1 millisecond') WHERE " +
  batch + ' AND run_id=$5 AND ' + lease, s => [...runValues(s), s.token, s.leaseMs]);
const finish = statement<'write', Lease, never>('write', 'evaluation.finish-recorded-batch-run',
  "UPDATE evaluation_recorded_batch_runs SET state='completed', lease_token=NULL, lease_until=NULL, sources_json='[]' WHERE " +
  batch + ' AND run_id=$5 AND ' + lease, s => [...runValues(s), s.token]);
const setWork = statement<'write', Lease & { work: BatchWork }, never>('write', 'evaluation.checkpoint-recorded-batch-run',
  'UPDATE evaluation_recorded_batch_runs SET sources_json=$7 WHERE ' + batch + ' AND run_id=$5 AND ' + lease,
  s => [...runValues(s), s.token, JSON.stringify(s.work)]);

function readWork(json: string): BatchWork {
  const value = JSON.parse(json) as BatchWork | RecordedTraceSelection[];
  return Array.isArray(value) ? { kind: 'evaluate', items: value.map(source => ({ source })) } : value;
}

function view(stored: StoredTask, activeId?: string | null, isExecuting = false): EvaluationBatchTask {
  return { id: stored.batch_id, kind: 'batch', taskName: stored.name, createdAt: new Date(stored.created_at).toISOString(),
    config: JSON.parse(stored.config_json) as EvaluationBatchConfig,
    activeRun: activeId ? { id: activeId, state: isExecuting ? 'running' : 'evaluating' } : null };
}

function snapshot(row: JoinedTask): RecordedBatchSnapshot {
  return { task: view(row, row.run_id, row.executing), rows: JSON.parse(row.rows_json) as SavedBatchRow[],
    work: row.active_sources ? readWork(row.active_sources) : undefined };
}

function selectWork(task: StoredTask, command: Exclude<BatchCommand, { cancel: true }>): BatchWork {
  const { sourceMode } = JSON.parse(task.config_json) as EvaluationBatchConfig;
  if ('sources' in command) {
    if (sourceMode !== 'trace') throw invalidEvaluationRequest();
    return { kind: 'evaluate', items: command.sources.map(source => ({ source })) };
  }
  const { action, caseIds } = command.selection;
  const kind = action === 'retry-evaluate' ? 'evaluate' : 'execute';
  if (sourceMode !== 'dataset' && kind === 'execute') throw invalidEvaluationRequest();
  const rows = new Map((JSON.parse(task.rows_json) as SavedBatchRow[]).map(row => [row.row.id, row]));
  return {
    kind,
    items: caseIds.map(id => {
      const saved = rows.get(id);
      if (!saved) throw recordedBatchNotFound();
      if (kind === 'execute') return { source: saved.source };
      if ('caseId' in saved.source && !saved.execution) throw batchOutputRequired();
      return { source: saved.source, execution: saved.execution };
    }),
  };
}

function unique(error: unknown) {
  return hasStorageUniqueConflict(error);
}

export function createRecordedBatchPostgresql(runner: TransactionRunner<WorkspaceContext>): RecordedBatchRepository {
  const storage = registerTransactions(runner, 'workspace', 'evaluation.recorded-batch');
  const findCreateOperation = storage.snapshot('find-create', async (session, context, key: string, digest: string) => {
    const [saved] = await session.query(findCreated, { ...scope(context), key });
    if (!saved) return;
    if (saved.create_digest !== digest) throw recordedBatchConflict();
    return view(saved);
  });
  const createOperation = storage.transaction('create',
    async (
      session, _context,
      input: { id: string; task: EvaluationBatchTask; key: string; digest: string; rows: readonly SavedBatchRow[]; projectId: string; workspaceId: string; ownerId: string; },
    ) => { await session.execute(createBatch, input); });
  const listOperation = storage.snapshot('list',
    async (session, context) =>
      (await session.query(listBatches, scope(context))).map(snapshot));
  const readOperation = storage.snapshot('read', (session, context, id: string) => readOne(session, { ...scope(context), id }));
  const renameOperation = storage.transaction('rename',
    async (
      session, _context,
      key: { id: string; projectId: string; workspaceId: string; ownerId: string; },
      name: string,
    ) => {
      if (!(await session.execute(renameBatch, { ...key, name })).affectedRows) return;
      return readOne(session, key);
    });
  const commandOperation = storage.transaction('command',
    async (
      session, _context,
      operation: { id: string; key: string; projectId: string; workspaceId: string; ownerId: string; },
      digest: string,
      command: BatchCommand,
      id: string,
    ) => {
      const [task] = await session.lockRows(lockBatch, operation, 'exclusive');
      if (!task) throw recordedBatchNotFound();
      const [saved] = await session.query(receipt, operation);
      if (saved) {
        if (saved.request_digest !== digest) throw recordedBatchConflict();
        return JSON.parse(saved.result_json) as RunReceipt;
      }
      const [active] = await session.query(activeRun, operation);
      let result: RunReceipt;
      if ('cancel' in command) {
        if (active) await session.execute(cancel, { ...operation, runId: active.run_id });
        result = { id: active?.run_id ?? id, state: 'cancelled' };
      } else {
        if (active) throw recordedBatchConflict();
        const work = selectWork(task, command);
        await session.execute(queue, { ...operation, runId: command.runId, work });
        await notifyWork(session, 'recorded-batch');
        result = { id: command.runId, state: 'queued' };
      }
      await session.execute(saveReceipt, { ...operation, digest, receipt: result });
      return result;
    });
  const listActiveOperation = storage.snapshot('list-active',
    (session, _context, owner: Scope) =>
      session.query(listActive, owner));
  const cancelActiveOperation = storage.transaction('cancel-active', async (session, _context, owner: Scope, id: string) => {
    const key = { ...owner, id };
    if (!(await session.lockRows(lockBatch, key, 'exclusive')).length) return;
    const [current] = await session.query(activeRun, key);
    if (!current || !(await session.execute(cancel, { ...key, runId: current.run_id })).affectedRows) return;
    return readWork(current.sources_json).items.length;
  });
  const claimOperation = storage.transaction('claim', async (session, context, token: string, leaseMs: number) => {
    const { rows: [claimed] } = await session.execute(claimRun, { ...context, token, leaseMs });
    if (!claimed) return;
    const [task] = await session.query(readConfig, { ...scope(context), id: claimed.batch_id, ownerId: claimed.owner_id });
    if (!task) throw recordedBatchNotFound();
    return { ownerId: claimed.owner_id, batchId: claimed.batch_id, runId: claimed.run_id,
      config: JSON.parse(task.config_json) as EvaluationBatchConfig, work: readWork(claimed.sources_json) };
  });
  const renewOperation = storage.transaction('renew',
    async (session, context, job: ClaimedRecordedBatch, token: string, leaseMs: number) => {
      const result = await session.execute(renew, { ...scope(context), ownerId: job.ownerId, id: job.batchId, runId: job.runId, token, leaseMs });
      return result.affectedRows > 0;
    });
  const saveProgressOperation = storage.transaction('save-progress',
    async (
      session, _context,
      key: { ownerId: string; id: string; projectId: string; workspaceId: string; },
      job: ClaimedRecordedBatch,
      token: string,
      work: BatchWork,
      row: SavedBatchRow | undefined,
    ) => {
      const [task] = await session.lockRows(lockBatch, key, 'exclusive');
      if (!task) return false;
      const activeLease = { ...key, runId: job.runId, token };
      const updated = work.items.length
        ? await session.execute(setWork, { ...activeLease, work })
        : await session.execute(finish, activeLease);
      if (!updated.affectedRows) return false;
      if (row) {
        const prior = JSON.parse(task.rows_json) as SavedBatchRow[];
        const rows = new Map(prior.map(item => [item.row.id, item]));
        rows.set(row.row.id, row);
        await session.execute(saveRows, { ...key, rows: [...rows.values()] });
      }
      return true;
    });

  async function readOne(session: ReadSession, key: Batch) {
    const [row] = await session.query(readBatch, key);
    return row && snapshot(row);
  }

  function findCreate(context: WorkspaceContext, key: string, digest: string) {
    return findCreateOperation(context, key, digest);
  }

  return {
    findCreate,
    async create(context, task, key, digest, rows) {
      const owner = scope(context);
      const input = { ...owner, id: task.id, task, key, digest, rows };
      try {
        await createOperation(context, input);
        return task;
      } catch (error) {
        if (!unique(error)) throw error;
        const existing = await findCreate(context, key, digest);
        if (!existing) throw error;
        return existing;
      }
    },
    list: listOperation,
    read: readOperation,
    async rename(context, id, name) {
      const key = { ...scope(context), id };
      return renameOperation(context, key, name);
    },
    async command(context, id, key, digest, command) {
      const operation = { ...scope(context), id, key };
      return commandOperation(context, operation, digest, command, id);
    },
    async cancelOwned(context) {
      const owner = scope(context);
      const active = await listActiveOperation(context, owner);
      let abortedBatchRuns = 0;
      let resetCases = 0;
      for (const { batch_id: id } of active) {
        const count = await cancelActiveOperation(context, owner, id);
        if (count !== undefined) {
          abortedBatchRuns++;
          resetCases += count;
        }
      }
      return { abortedBatchRuns, resetCases };
    },
    claim: claimOperation,
    renew: renewOperation,
    saveProgress(context, job, token, work, row) {
      const key = { ...scope(context), ownerId: job.ownerId, id: job.batchId };
      return saveProgressOperation(context, key, job, token, work, row);
    },
  };
}
