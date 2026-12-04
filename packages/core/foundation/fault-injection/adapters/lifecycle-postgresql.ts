import { registerTransactions } from '../../storage/runtime/operation-host';
import { defineStatement as sql } from '../../storage/runtime/statements';
import type { TransactionRunner, WriteSession } from '../../storage/interfaces/transactional/session';
import { faultError, missingFault, taskTerminal, type FaultActor, type FaultLifecycleRecords, type FaultTask, type FaultWorker } from '../application/fault-lifecycle';

type Project = Pick<FaultActor, 'projectId'>;
type Owner = Project & { principalId: string };
type TaskKey = Project & { taskId: string };
type RunKey = Project & { runId: string };
type WorkerKey = Project & { workerId: string };
type TaskRow = { payload_json: FaultTask };
type WorkerRow = { inventory_json: string };
type StoredTask = Project & { task: FaultTask; next: string | null };
const byOwner = 'project_id=$1 AND owner_id=$2';
const byTask = 'project_id=$1 AND task_id=$2';
const byRun = "project_id=$1 AND (payload_json->'runs') ? $2";
const owner = (input: Owner) => [input.projectId, input.principalId];
const task = (input: TaskKey) => [input.projectId, input.taskId];
const run = (input: RunKey) => [input.projectId, input.runId];
const worker = (input: WorkerKey) => [input.projectId, input.workerId];
const list = sql<'read', Owner, TaskRow>('read', 'fault.tasks.list',
  'SELECT payload_json FROM foundation_fault_tasks WHERE ' + byOwner + ' ORDER BY created_at DESC, task_id DESC', owner);
const get = sql<'read', Owner & TaskKey, TaskRow>('read', 'fault.tasks.get',
  'SELECT payload_json FROM foundation_fault_tasks WHERE ' + byTask + ' AND owner_id=$3', input => [...task(input), input.principalId]);
const find = sql<'read', RunKey, TaskRow>('read', 'fault.run.lookup',
  'SELECT payload_json FROM foundation_fault_tasks WHERE ' + byRun, run);
const lockTask = sql<'lock', TaskKey, TaskRow>('lock', 'fault.tasks.lock',
  'SELECT payload_json FROM foundation_fault_tasks WHERE ' + byTask, task);
const lockRun = sql<'lock', RunKey, TaskRow>('lock', 'fault.run.lock',
  'SELECT payload_json FROM foundation_fault_tasks WHERE ' + byRun, run);
const lockOwned = sql<'lock', Owner & { ids: readonly string[] }, TaskRow>('lock', 'fault.tasks.lock-owner',
  'SELECT payload_json FROM foundation_fault_tasks WHERE ' + byOwner + ' AND task_id=ANY($3::varchar[]) ORDER BY task_id',
  input => [...owner(input), input.ids]);
const insert = sql<'write', StoredTask, never>('write', 'fault.tasks.insert',
  `INSERT INTO foundation_fault_tasks(project_id,task_id,owner_id,platform,created_at,next_claim_at,payload_json)
   VALUES($1,$2,$3,$4,$5,$6,$7)`,
  ({ projectId, task, next }) => [projectId, task.id, task.owner, task.draft.platform, task.createdAt, next, JSON.stringify(task)]);
const save = sql<'write', StoredTask, never>('write', 'fault.tasks.save',
  'UPDATE foundation_fault_tasks SET next_claim_at=$3,payload_json=$4 WHERE ' + byTask,
  ({ projectId, task, next }) => [projectId, task.id, next, JSON.stringify(task)]);
const remove = sql<'write', TaskKey, never>('write', 'fault.tasks.delete',
  'DELETE FROM foundation_fault_tasks WHERE ' + byTask, task);
const saveWorker = sql<'write', Project & { worker: FaultWorker }, never>('write', 'fault.worker.heartbeat',
  `INSERT INTO foundation_fault_workers(project_id,worker_id,seen_at,inventory_json) VALUES($1,$2,$3,$4)
   ON CONFLICT(project_id,worker_id) DO UPDATE SET seen_at=EXCLUDED.seen_at,
   inventory_json=CASE WHEN (EXCLUDED.inventory_json::jsonb ? 'inventory') THEN EXCLUDED.inventory_json
     ELSE (foundation_fault_workers.inventory_json::jsonb || EXCLUDED.inventory_json::jsonb)::text END`,
  input => [input.projectId, input.worker.id, input.worker.lastSeenAt, JSON.stringify({ ...input.worker, active: undefined })]);
const readWorkers = sql<'read', Project, WorkerRow>('read', 'fault.workers.list',
  'SELECT inventory_json FROM foundation_fault_workers WHERE project_id=$1 ORDER BY seen_at DESC LIMIT 100', input => [input.projectId]);
const lockWorker = sql<'lock', WorkerKey, WorkerRow>('lock', 'fault.worker.lock',
  'SELECT inventory_json FROM foundation_fault_workers WHERE project_id=$1 AND worker_id=$2', worker);
const pending = sql<'write', Project & { inventory: FaultWorker['inventory']; max: number }, TaskRow>('write', 'fault.tasks.claim',
  `SELECT payload_json FROM foundation_fault_tasks WHERE project_id=$1 AND next_claim_at<=CURRENT_TIMESTAMP AND (
     (EXISTS (SELECT 1 FROM jsonb_array_elements(COALESCE(($2::jsonb->platform)->'agents','[]'::jsonb)) AS entry
       WHERE entry->>'id'=payload_json->'draft'->>'agent') AND
       (payload_json->'draft'->>'model' IS NULL OR EXISTS (
         SELECT 1 FROM jsonb_array_elements(COALESCE(($2::jsonb->platform)->'models','[]'::jsonb)) AS entry
         WHERE entry->>'id'=payload_json->'draft'->>'model')))
     OR EXISTS (SELECT 1 FROM jsonb_each(payload_json->'runs') AS r(id,run)
       WHERE r.run->>'stop'='true' AND r.run->>'status' IN ('collecting','running')
       AND (r.run->>'leaseUntil')::double precision <= EXTRACT(EPOCH FROM statement_timestamp())*1000))
   ORDER BY next_claim_at,created_at,task_id LIMIT $3 FOR UPDATE SKIP LOCKED`,
  input => [input.projectId, JSON.stringify(input.inventory), input.max]);
const activeRows = `FROM foundation_fault_tasks CROSS JOIN LATERAL jsonb_each(payload_json->'runs') AS r(id, run)
  WHERE project_id=$1 AND r.run->>'worker'=$2 AND r.run->>'status' IN ('collecting','running')
  AND (r.run->>'leaseUntil')::double precision > EXTRACT(EPOCH FROM statement_timestamp()) * 1000`;
const activeCount = sql<'read', WorkerKey, { total: string }>('read', 'fault.worker.active', 'SELECT count(*) AS total ' + activeRows, worker);
const stoppedRuns = sql<'read', WorkerKey, { id: string }>('read', 'fault.worker.commands',
  'SELECT r.id ' + activeRows + " AND r.run->>'stop'='true' ORDER BY r.id LIMIT 100", worker);

function stored(context: Project, task: FaultTask): StoredTask {
  let earliest = Infinity;
  for (const run of Object.values(task.runs)) {
    if (taskTerminal(run.status)) continue;
    earliest = Math.min(earliest, run.leaseUntil ?? Date.parse(task.createdAt));
  }
  return { projectId: context.projectId, task, next: Number.isFinite(earliest) ? new Date(earliest).toISOString() : null };
}

export function createFaultLifecycleRecords(runner: TransactionRunner<FaultActor>): FaultLifecycleRecords {
  const operations = registerTransactions(runner, 'project', 'foundation.fault-lifecycle');
  const runInsert = operations.transaction('insert', async (db, context, task: FaultTask) => { await db.execute(insert, stored(context, task)); });
  const runList = operations.snapshot('list', async (db, context) => (await db.query(list, context)).map(row => row.payload_json));
  const runLoad = operations.snapshot('load', async (db, context, taskId: string) => (await db.query(get, { ...context, taskId }))[0]?.payload_json);
  const runByRun = operations.snapshot('by-run', async (db, context, runId: string) => (await db.query(find, { ...context, runId }))[0]?.payload_json);
  const runWorkers = operations.snapshot('workers', async (db, context) => (await db.query(readWorkers, context))
    .map(row => JSON.parse(row.inventory_json) as FaultWorker));
  const runHeartbeat = operations.transaction('heartbeat', async (
    db, context, worker: FaultWorker,
  ) => { await db.execute(saveWorker, { ...context, worker }); });
  const runUpdate = operations.transaction('update', async <Result>(
    db: WriteSession, context: FaultActor, key: { taskId: string } | { runId: string },
    update: (task: FaultTask) => Result,
  ) => {
    const [row] = 'taskId' in key ? await db.lockRows(lockTask, { ...context, ...key }, 'exclusive')
      : await db.lockRows(lockRun, { ...context, ...key }, 'exclusive');
    if (!row) throw missingFault();
    const prior = JSON.stringify(row.payload_json);
    const result = update(row.payload_json);
    await writeChanged(db, context, row.payload_json, prior);
    return result;
  });
  const runChangeTasks = operations.transaction('change-tasks', async (
    db, context, ids: readonly string[],
    update: (tasks: readonly FaultTask[]) => { remove: boolean; affected: number; },
  ) => {
    const rows = (await db.lockRows(lockOwned, { ...context, ids }, 'exclusive')).map(row => row.payload_json);
    if (rows.length !== new Set(ids).size) throw missingFault();
    const prior = rows.map(row => JSON.stringify(row));
    const { remove: deleted, affected } = update(rows);
    if (deleted) await db.executeMany(remove, rows.map(row => ({ ...context, taskId: row.id })));
    else for (const [index, row] of rows.entries()) await writeChanged(db, context, row, prior[index]);
    return affected;
  });
  const runClaim = operations.transaction('claim', async <Result>(
    db: WriteSession, context: FaultActor, workerId: string, limit: number,
    update: (worker: FaultWorker, active: number, tasks: readonly FaultTask[]) => Result,
  ) => {
    const identity = { ...context, workerId };
    const [found] = await db.lockRows(lockWorker, identity, 'exclusive');
    if (!found) throw faultError('WORKER_NOT_READY', 'unavailable', 'Send a worker heartbeat before claiming a run.');
    const worker = JSON.parse(found.inventory_json) as FaultWorker;
    const [active] = await db.query(activeCount, identity);
    const inventory = Object.fromEntries(Object.entries(worker.inventory ?? {}).filter(([, item]) => item.ready));
    const tasks = (await db.execute(pending, { ...context, inventory, max: Math.max(16, limit * 4) })).rows.map(row => row.payload_json);
    const prior = tasks.map(row => JSON.stringify(row));
    const result = update(worker, Number(active.total), tasks);
    for (const [index, row] of tasks.entries()) await writeChanged(db, context, row, prior[index]);
    return result;
  });
  const runStops = operations.snapshot('stops', async (
    db, context, workerId: string,
  ) => (await db.query(stoppedRuns, { ...context, workerId })).map(({ id }) => ({ type: 'stop' as const, runId: id })));

  async function writeChanged(db: WriteSession, context: Project, task: FaultTask, prior: string) {
    if (JSON.stringify(task) !== prior) await db.execute(save, stored(context, task));
  }
  return {
    async insert(context, task) {
      await runInsert(context, task);
    },
    list: context => runList(context),
    load: (context, taskId) => runLoad(context, taskId),
    byRun: (context, runId) => runByRun(context, runId),
    workers: context => runWorkers(context),
    async heartbeat(context, worker) {
      await runHeartbeat(context, worker);
    },
    update(context, key, update) {
      return runUpdate(context, key, update);
    },
    changeTasks(context, ids, update) {
      return runChangeTasks(context, ids, update);
    },
    claim(context, workerId, limit, update) {
      return runClaim(context, workerId, limit, update);
    },
    stops: (context, workerId) => runStops(context, workerId),
  };
}
