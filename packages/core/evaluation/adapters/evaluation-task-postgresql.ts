import { notifyWork, type WorkQueue } from '../../foundation/storage/runtime/work-notifications';
import { registerTransactions } from '../../foundation/storage/runtime/operation-host';
import { hasStorageUniqueConflict } from '../../foundation/storage/runtime/transaction-failure';
import { randomUUID } from 'node:crypto';
import type { WorkspaceContext } from '../../foundation/common/context/call-context';
import type { ApiError } from '../../foundation/common/errors/safe-error';
import { defineStatement as statement } from '../../foundation/storage/runtime/statements';
import type { ReadSession, TransactionRunner, WriteSession } from '../../foundation/storage/interfaces/transactional/session';
import { requestError } from '../validation/evaluation-request-input';
import type { ClaimedEvaluationTask, EvaluationTaskAdmission, EvaluationTaskRecord, EvaluationTaskRecords, EvaluationTaskState } from '../application/evaluation-task-records';

type Project = { projectId: string; workspaceId: string };
type Owner = Project & { ownerId: string };
type Operation = Owner & { kind: string; key: string };
type Selector = Owner & { kind: string; id: string; scopeKey?: string };
type Lease = Project & { id: string; token: string };
type Row = {
  job_id: string; job_kind: string; scope_key: string; owner_id: string; request_digest: string; state: EvaluationTaskState;
  input_json: string; view_json: string; result_json: string | null; error_json: string | null; created_at: string;
};
const project = (context: WorkspaceContext): Project => ({ projectId: context.projectId, workspaceId: context.workspaceId });
const owner = (context: WorkspaceContext): Owner => ({ ...project(context), ownerId: context.principalId });
const projectValues = (q: Project) => [q.projectId, q.workspaceId];
const ownerValues = (q: Owner) => [...projectValues(q), q.ownerId];
const opValues = (q: Operation) => [...ownerValues(q), q.kind, q.key];
const idValues = (q: Selector) => [...ownerValues(q), q.kind, q.id];
const leaseValues = (q: Lease) => [...projectValues(q), q.id, q.token];
const scope = 'project_id=$1 AND workspace_id=$2';
const owned = scope + ' AND owner_id=$3';
const identified = owned + ' AND job_kind=$4 AND job_id=$5';
const running = "state IN ('queued','running')";
const leased = scope + " AND job_id=$3 AND lease_token=$4 AND state='running' AND lease_until>clock_timestamp()";
const previous = statement<'read', Operation, Row>('read', 'evaluation.task-replay',
  'SELECT * FROM evaluation_task_jobs WHERE ' + owned + ' AND job_kind=$4 AND operation_key=$5', opValues);
const insert = statement<'write', Owner & EvaluationTaskAdmission, Row>('write', 'evaluation.task-enqueue',
  `INSERT INTO evaluation_task_jobs(project_id,workspace_id,owner_id,job_kind,operation_key,request_digest,job_id,scope_key,
    serial_key,input_json,view_json) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
    ON CONFLICT DO NOTHING RETURNING *`,
  q => [...opValues(q), q.fingerprint, q.id, q.scopeKey, q.serialKey ?? null, JSON.stringify(q.input), JSON.stringify(q.view)]);
const read = statement<'read', Selector, Row>('read', 'evaluation.task-read',
  'SELECT * FROM evaluation_task_jobs WHERE ' + identified, idValues);
const outcomes = statement<'read', Owner & { kind: string; ids: readonly string[] },
  Pick<Row, 'job_id' | 'scope_key' | 'state' | 'view_json' | 'result_json' | 'error_json'>>('read', 'evaluation.task-outcomes',
  `SELECT job_id, scope_key, state, view_json, result_json, error_json FROM evaluation_task_jobs
    WHERE ${owned} AND job_kind=$4 AND job_id=ANY($5::varchar[])`, q => [...ownerValues(q), q.kind, q.ids]);
const list = statement<'read', Owner & { kind: string; scopeKey?: string; limit: number; activeOnly?: boolean }, Row>('read', 'evaluation.task-list',
  `SELECT * FROM evaluation_task_jobs WHERE ${owned} AND job_kind=$4 AND ($5::text IS NULL OR scope_key=$5)
    AND (NOT $6::boolean OR ${running}) ORDER BY created_at DESC,job_id DESC LIMIT $7`,
  q => [...ownerValues(q), q.kind, q.scopeKey ?? null, q.activeOnly ?? false, q.limit]);
const cancel = statement<'write', Selector, Row>('write', 'evaluation.task-cancel',
  `UPDATE evaluation_task_jobs SET state='cancelled',lease_token=NULL,lease_until=NULL WHERE ${identified}
    AND ($6::text IS NULL OR scope_key=$6) AND ${running} RETURNING *`,
  q => [...idValues(q), q.scopeKey ?? null]);
const cancelAll = statement<'write', Owner & { kind: string }, never>('write', 'evaluation.task-cancel-owned',
  `UPDATE evaluation_task_jobs SET state='cancelled',lease_token=NULL,lease_until=NULL
    WHERE ${owned} AND job_kind=$4 AND ${running}`, q => [...ownerValues(q), q.kind]);
const claim = statement<'write', Project & { token: string; kinds: readonly string[]; leaseMs: number }, Row>('write', 'evaluation.task-claim',
  `WITH next AS (
      SELECT owner_id,job_id FROM evaluation_task_jobs WHERE ${scope} AND job_kind=ANY($3::varchar[])
        AND (state='queued' OR (state='running' AND lease_until<=clock_timestamp()))
      ORDER BY created_at,job_id LIMIT 1 FOR UPDATE SKIP LOCKED
    )
    UPDATE evaluation_task_jobs j SET state='running',lease_token=$4,lease_until=clock_timestamp()+($5::integer*interval '1 millisecond')
    FROM next WHERE j.project_id=$1 AND j.workspace_id=$2 AND j.owner_id=next.owner_id AND j.job_id=next.job_id RETURNING j.*`,
  q => [...projectValues(q), q.kinds, q.token, q.leaseMs]);
const renew = statement<'write', Lease & { leaseMs: number }, never>('write', 'evaluation.task-renew',
  `UPDATE evaluation_task_jobs SET lease_until=clock_timestamp()+($5::integer*interval '1 millisecond') WHERE ${leased}`,
  q => [...leaseValues(q), q.leaseMs]);
const appendView = statement<'write', Lease & { event: unknown; limit: number }, never>('write', 'evaluation.task-append-view',
  `UPDATE evaluation_task_jobs SET view_json=(view_json::jsonb || jsonb_build_array(
    $5::jsonb || jsonb_build_object('sequence', jsonb_array_length(view_json::jsonb)+1)))::text
    WHERE ${leased} AND jsonb_array_length(view_json::jsonb)<$6`,
  q => [...leaseValues(q), JSON.stringify(q.event), q.limit], {
    sql: `UPDATE evaluation_task_jobs
      SET view_json=JSON_ARRAY_APPEND(view_json,'$',JSON_SET(JSON_EXTRACT($5,'$'),'$.sequence',JSON_LENGTH(view_json)+1))
      WHERE project_id=$1 AND workspace_id=$2 AND job_id=$3 AND lease_token=$4 AND state='running' AND lease_until>clock_timestamp() AND jsonb_array_length(view_json::jsonb)<$6`
  });
const finish = statement<'write', Lease & { outcome: { result: unknown } | { error: ApiError } }, never>('write', 'evaluation.task-finish',
  `UPDATE evaluation_task_jobs SET state=$5,result_json=$6,error_json=$7,lease_token=NULL,lease_until=NULL WHERE ${leased}`,
  q => [...leaseValues(q), 'error' in q.outcome ? 'failed' : 'succeeded',
    'result' in q.outcome ? JSON.stringify(q.outcome.result) : null, 'error' in q.outcome ? JSON.stringify(q.outcome.error) : null]);

type Guard = Owner & { serialKey: string };
type CancelOperation = Operation & Guard & { scopeKey: string };
const guardValues = (q: Guard) => [...ownerValues(q), q.serialKey];
const reserveGuard = statement<'write', Guard, never>('write', 'evaluation.task-serial-reserve',
  'INSERT INTO evaluation_task_serial_guards(project_id,workspace_id,owner_id,serial_key) VALUES($1,$2,$3,$4) ON CONFLICT DO NOTHING', guardValues);
const readGuard = statement<'lock', Guard, { serial_key: string }>('lock', 'evaluation.task-serial-lock',
  'SELECT serial_key FROM evaluation_task_serial_guards WHERE ' + owned + ' AND serial_key=$4', guardValues);
const latest = statement<'read', Guard, Row>('read', 'evaluation.task-latest-serial',
  'SELECT * FROM evaluation_task_jobs WHERE ' + owned + ' AND serial_key=$4 ORDER BY created_at DESC,job_id DESC LIMIT 1', guardValues);
const priorCancel = statement<'read', Operation, { job_id: string; scope_key: string }>('read', 'evaluation.task-cancel-operation',
  'SELECT job_id,scope_key FROM evaluation_task_cancel_operations WHERE ' + owned + ' AND job_kind=$4 AND operation_key=$5', opValues);
const saveCancel = statement<'write', CancelOperation & { jobId: string }, never>('write', 'evaluation.task-cancel-store',
  'INSERT INTO evaluation_task_cancel_operations(project_id,workspace_id,owner_id,job_kind,operation_key,scope_key,job_id) VALUES($1,$2,$3,$4,$5,$6,$7)',
  q => [...opValues(q), q.scopeKey, q.jobId]);
const changed = () => requestError('EVALUATION_JOB_CHANGED', 'conflict', '任务状态已变化，请刷新后再操作。');

async function lockSerial(db: WriteSession, query: Guard) {
  await db.execute(reserveGuard, query);
  await db.lockRows(readGuard, query, 'exclusive');
}

function view(row: Row): EvaluationTaskRecord {
  return {
    id: row.job_id, kind: row.job_kind, ownerId: row.owner_id, scopeKey: row.scope_key, state: row.state,
    input: JSON.parse(row.input_json), view: JSON.parse(row.view_json), result: row.result_json == null ? undefined : JSON.parse(row.result_json),
    error: row.error_json == null ? undefined : JSON.parse(row.error_json), createdAt: new Date(row.created_at).toISOString(),
  };
}

export function createEvaluationTaskRecords(runner: TransactionRunner<WorkspaceContext>,
  queueForKind: (kind: string) => WorkQueue = () => 'evaluation-task'): EvaluationTaskRecords & {
  enqueueIn: typeof enqueueIn;
  finishIn: typeof finishIn;
  readIn: typeof readIn;
  appendView(context: WorkspaceContext, task: ClaimedEvaluationTask, event: unknown, limit: number): Promise<boolean>;
} {
  const storage = registerTransactions(runner, 'workspace', 'evaluation.task');
  const replayOperation = storage.snapshot('replay',
    (db, context, op: Pick<EvaluationTaskAdmission, "kind" | "key" | "fingerprint">) =>
      replay(db, { ...owner(context), ...op }));
  const enqueueOperation = storage.transaction('enqueue',
    (db, context, spec: EvaluationTaskAdmission) =>
      enqueueIn(db, context, spec));
  async function readIn(db: ReadSession, context: WorkspaceContext, kind: string, id: string) {
    const [row] = await db.query(read, { ...owner(context), kind, id });
    return row && view(row);
  }
  const readOperation = storage.snapshot('read', readIn);
  const readOutcomesOperation = storage.snapshot('read-outcomes',
    async (db, context, kind: string, ids: readonly string[]) =>
      (await db.query(outcomes, { ...owner(context), kind, ids })).map(row => ({
      id: row.job_id, scopeKey: row.scope_key, state: row.state, view: JSON.parse(row.view_json),
      result: row.result_json == null ? undefined : JSON.parse(row.result_json),
      error: row.error_json == null ? undefined : JSON.parse(row.error_json) as ApiError,
    })));
  const listOperation = storage.snapshot('list',
    async (
      db, context,
      kind: string,
      scopeKey: string | undefined,
      limit: number,
      activeOnly: boolean | undefined,
    ) =>
      (await db.query(list, { ...owner(context), kind, scopeKey, limit, activeOnly })).map(view));
  const cancelOperation = storage.transaction('cancel',
    async (db, context, kind: string, id: string, scopeKey: string | undefined) => {
      const query = { ...owner(context), kind, id, scopeKey };
      const [row] = (await db.execute(cancel, query)).rows;
      if (row) return view(row);
      const [current] = await db.query(read, query);
      return current && (scopeKey === undefined || current.scope_key === scopeKey) ? view(current) : undefined;
    });
  const cancelByScopeOperation = storage.transaction('cancel-by-scope',
    async (
      db, _context,
      query: { kind: string; key: string; scopeKey: string; serialKey: string; projectId: string; workspaceId: string; ownerId: string; },
      scopeKey: string,
    ) => {
      await lockSerial(db, query);
      const [prior] = await db.query(priorCancel, query);
      if (prior) {
        if (prior.scope_key !== scopeKey) throw changed();
        return prior.job_id;
      }
      const [current] = await db.query(latest, query);
      if (!current || current.scope_key !== scopeKey) throw changed();
      const [row] = (await db.execute(cancel, { ...query, id: current.job_id })).rows;
      if (!row) throw changed();
      await db.execute(saveCancel, { ...query, jobId: row.job_id });
      return row.job_id;
    });
  const cancelOwnedOperation = storage.transaction('cancel-owned',
    async (db, context, kind: string) =>
      (await db.execute(cancelAll, { ...owner(context), kind })).affectedRows);
  const claimOperation = storage.transaction('claim', async (db, context, kinds: readonly string[], leaseMs: number) => {
    const token = randomUUID();
    const [row] = (await db.execute(claim, { ...project(context), kinds, token, leaseMs })).rows;
    return row && { ...view(row), token };
  });
  const renewOperation = storage.transaction('renew',
    async (db, context, task: ClaimedEvaluationTask, leaseMs: number) =>
      (await db.execute(renew, { ...project(context), id: task.id, token: task.token, leaseMs })).affectedRows === 1);
  const appendViewOperation = storage.transaction('append-view',
    async (db, context, task: ClaimedEvaluationTask, event: unknown, limit: number) =>
      (await db.execute(appendView, { ...project(context), id: task.id, token: task.token, event, limit })).affectedRows === 1);
  async function finishIn(db: WriteSession, context: WorkspaceContext, task: ClaimedEvaluationTask, outcome: { result: unknown } | { error: ApiError }) {
    return (await db.execute(finish, { ...project(context), id: task.id, token: task.token, outcome })).affectedRows === 1;
  }
  const finishOperation = storage.transaction('finish', finishIn);

  async function replay(db: ReadSession, query: Operation & { fingerprint: string }) {
    const [row] = await db.query(previous, query);
    if (!row) return;
    if (row.request_digest !== query.fingerprint) throw requestError('EVALUATION_REQUEST_CONFLICT', 'conflict', '幂等键已用于其他请求。');
    return view(row);
  }
  async function enqueueIn(db: WriteSession, context: WorkspaceContext, spec: EvaluationTaskAdmission) {
    const query = { ...owner(context), ...spec };
    if (spec.serialKey && spec.previousId !== undefined) {
      const serial = { ...query, serialKey: spec.serialKey };
      await lockSerial(db, serial);
      const saved = await replay(db, query);
      if (saved) return saved;
      const [last] = await db.query(latest, serial);
      if ((last?.job_id ?? null) !== spec.previousId) throw changed();
    }
    const [row] = (await db.execute(insert, query)).rows;
    if (row) {
      await notifyWork(db, queueForKind(spec.kind));
      return view(row);
    }
    const saved = await replay(db, query);
    if (saved) return saved;
    throw requestError('EVALUATION_JOB_ACTIVE', 'conflict', '已有一项同类评测任务正在运行。');
  }

  return {
    enqueueIn, finishIn, readIn, appendView: appendViewOperation,
    replay: replayOperation,
    enqueue: enqueueOperation,
    read: readOperation,
    async readOutcomes(context, kind, ids) {
      if (!ids.length) return [];
      return readOutcomesOperation(context, kind, ids);
    },
    list: listOperation,
    cancel: cancelOperation,
    async cancelLatest(context, kind, scopeKey, serialKey, key) {
      const query = { ...owner(context), kind, key, scopeKey, serialKey };
      const write = () => cancelByScopeOperation(context, query, scopeKey);
      try { return await write(); } catch (error) {
        if (!hasStorageUniqueConflict(error)) throw error;
        return write();
      }
    },
    cancelOwned: cancelOwnedOperation,
    claim: claimOperation,
    renew: renewOperation,
    finish: finishOperation,
  };
}
