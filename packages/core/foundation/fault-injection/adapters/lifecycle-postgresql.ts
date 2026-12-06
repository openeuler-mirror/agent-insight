import { registerTransactions } from '../../storage/runtime/operation-host';
import { defineStatement as sql } from '../../storage/runtime/statements';
import { notifyWork } from '../../storage/runtime/work-notifications';
import type { TransactionRunner, WriteSession } from '../../storage/interfaces/transactional/session';
import type { FaultRasReportEvent } from '../fault-injection-service';
import { faultError, missingFault, reliabilityDeviceFault, reliabilityDevicePlatform, reliabilityDeviceSubmode, taskTerminal,
  type FaultActor, type FaultLifecycleRecords, type FaultTask, type FaultWorker } from '../application/fault-lifecycle';

type Project = Pick<FaultActor, 'projectId'>;
type Owner = Project & { principalId: string };
type TaskKey = Project & { taskId: string };
type RunKey = Project & { runId: string };
type WorkerKey = Project & { workerId: string };
type TaskRow = { payload_json: FaultTask };
type WorkerRow = { inventory_json: string; seen_at: string | Date };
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
const lockOwnedRun = sql<'lock', RunKey & Owner, TaskRow>('lock', 'fault.run.lock-owner',
  'SELECT payload_json FROM foundation_fault_tasks WHERE ' + byRun + ' AND owner_id=$3',
  input => [...run(input), input.principalId]);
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
const readWorkers = sql<'read', Owner, WorkerRow>('read', 'fault.workers.list',
  `SELECT inventory_json,seen_at FROM foundation_fault_workers WHERE project_id=$1
    AND (inventory_json::jsonb->'device' IS NULL OR inventory_json::jsonb->'device'->>'owner'=$2)
    ORDER BY seen_at DESC LIMIT 100`, owner);
const lockWorker = sql<'lock', WorkerKey, WorkerRow>('lock', 'fault.worker.lock',
  'SELECT inventory_json,seen_at FROM foundation_fault_workers WHERE project_id=$1 AND worker_id=$2', worker);
const refreshDeviceWorkers = sql<'write', Project & { workerIds: readonly string[]; at: number }, never>('write',
  'fault.device.refresh', `UPDATE foundation_fault_workers SET seen_at=$3 WHERE project_id=$1
  AND worker_id=ANY($2::varchar[]) AND inventory_json::jsonb->'device' IS NOT NULL AND seen_at<$3`,
  input => [input.projectId, input.workerIds, new Date(input.at).toISOString()]);
const pending = sql<'write', Project & { inventory: FaultWorker['inventory']; max: number }, TaskRow>('write', 'fault.tasks.claim',
  `SELECT payload_json FROM foundation_fault_tasks WHERE project_id=$1 AND next_claim_at<=CURRENT_TIMESTAMP AND (
     (EXISTS (SELECT 1 FROM jsonb_array_elements(COALESCE(($2::jsonb->platform)->'agents','[]'::jsonb)) AS entry
       WHERE entry->>'id'=payload_json->'draft'->>'agent') AND
       (payload_json->'draft'->>'model' IS NULL OR EXISTS (
         SELECT 1 FROM jsonb_array_elements(COALESCE(($2::jsonb->platform)->'models','[]'::jsonb)) AS entry
         WHERE entry->>'id'=payload_json->'draft'->>'model')))
     OR EXISTS (SELECT 1 FROM jsonb_each(payload_json->'runs') AS r(id,run)
       WHERE (r.run->>'stop'='true' OR r.run->>'deviceAckAt' IS NOT NULL) AND r.run->>'status' IN ('collecting','running')
       AND (r.run->>'leaseUntil')::double precision <= EXTRACT(EPOCH FROM statement_timestamp())*1000))
   ORDER BY next_claim_at,created_at,task_id LIMIT $3 FOR UPDATE SKIP LOCKED`,
  input => [input.projectId, JSON.stringify(input.inventory), input.max]);
const activeRows = `FROM foundation_fault_tasks CROSS JOIN LATERAL jsonb_each(payload_json->'runs') AS r(id, run)
  WHERE project_id=$1 AND r.run->>'worker'=$2 AND r.run->>'status' IN ('collecting','running')
  AND (r.run->>'leaseUntil')::double precision > EXTRACT(EPOCH FROM statement_timestamp()) * 1000`;
const activeCount = sql<'read', WorkerKey, { total: string }>('read', 'fault.worker.active', 'SELECT count(*) AS total ' + activeRows, worker);
const stoppedRuns = sql<'read', WorkerKey, { id: string }>('read', 'fault.worker.commands',
  'SELECT r.id AS id ' + activeRows + " AND r.run->>'stop'='true' ORDER BY r.id LIMIT 100", worker);
const activeDeviceRuns = `FROM foundation_fault_tasks CROSS JOIN LATERAL jsonb_each(payload_json->'runs') AS r(id, run)
  WHERE project_id=$1 AND owner_id=$2 AND r.run->>'worker'=$3 AND r.run->>'status' IN ('collecting','running')
  AND (r.run->>'leaseUntil')::double precision > $4`;
const deviceActiveCount = sql<'read', Owner & WorkerKey & { at: number }, { total: string }>('read',
  'fault.device.active', 'SELECT count(*) AS total ' + activeDeviceRuns, input => [...owner(input), input.workerId, input.at]);
const stoppedDeviceRuns = sql<'read', Owner & WorkerKey & { at: number }, { id: string; attempt: string }>('read',
  'fault.device.commands', "SELECT r.id AS id,r.run->>'deviceAttempt' AS attempt " + activeDeviceRuns +
  " AND r.run->>'stop'='true' AND r.run->>'deviceAckAt' IS NOT NULL ORDER BY r.id LIMIT 100",
  input => [...owner(input), input.workerId, input.at]);
const dueDevice = `platform='${reliabilityDevicePlatform}' AND next_claim_at <= $3 AND
  EXISTS (SELECT 1 FROM jsonb_each(payload_json->'runs') AS r(id,run)
    WHERE r.run->>'fault'='${reliabilityDeviceFault}' AND r.run->>'submode'='${reliabilityDeviceSubmode}'
    AND r.run->>'status' IN ('queued','collecting','running')
    AND (r.run->>'leaseUntil' IS NULL OR (r.run->>'leaseUntil')::double precision <= $4))`;
const readyDeviceOwners = sql<'read', Project & { owners: readonly string[]; at: number }, { owner_id: string }>('read',
  'fault.device.ready-owners', `SELECT DISTINCT owner_id FROM foundation_fault_tasks WHERE project_id=$1 AND owner_id=ANY($2::varchar[])
  AND ${dueDevice} ORDER BY owner_id`, input => [input.projectId, input.owners, new Date(input.at).toISOString(), input.at]);
const pendingDevice = sql<'write', Owner & { at: number; agents: readonly string[]; models: readonly string[] }, TaskRow>(
  'write', 'fault.device.claim', `SELECT payload_json FROM foundation_fault_tasks WHERE ${byOwner} AND ${dueDevice}
    AND (payload_json->'draft'->>'agent')=ANY($5::varchar[])
    AND (payload_json->'draft'->>'model' IS NULL OR (payload_json->'draft'->>'model')=ANY($6::varchar[]))
    ORDER BY next_claim_at,created_at,task_id LIMIT 32 FOR UPDATE SKIP LOCKED`,
  input => [...owner(input), new Date(input.at).toISOString(), input.at, input.agents, input.models]);
const expiredDevice = `${byOwner} AND next_claim_at <= $3 AND
  EXISTS (SELECT 1 FROM jsonb_each(payload_json->'runs') AS r(id,run)
    WHERE r.run->>'status' IN ('collecting','running') AND r.run->>'deviceAckAt' IS NOT NULL
    AND (r.run->>'leaseUntil')::double precision <= $4)`;
const hasExpiredDevice = sql<'read', Owner & { at: number }, { found: number }>('read', 'fault.device.expiry-check',
  `SELECT 1 AS found FROM foundation_fault_tasks WHERE ${expiredDevice} LIMIT 1`,
  input => [...owner(input), new Date(input.at).toISOString(), input.at]);
const expiredDeviceTasks = sql<'write', Owner & { at: number }, TaskRow>('write', 'fault.device.expiry',
  `SELECT payload_json FROM foundation_fault_tasks WHERE ${expiredDevice} ORDER BY next_claim_at,task_id LIMIT 100 FOR UPDATE SKIP LOCKED`,
  input => [...owner(input), new Date(input.at).toISOString(), input.at]);

function stored(context: Project, task: FaultTask): StoredTask {
  let earliest = Infinity;
  for (const run of Object.values(task.runs)) {
    if (taskTerminal(run.status)) continue;
    earliest = Math.min(earliest, run.leaseUntil ?? Date.parse(task.createdAt));
  }
  return { projectId: context.projectId, task, next: Number.isFinite(earliest) ? new Date(earliest).toISOString() : null };
}

function readWorker(row: WorkerRow): FaultWorker {
  return { ...JSON.parse(row.inventory_json) as FaultWorker, lastSeenAt: new Date(row.seen_at).toISOString() };
}

export function createFaultLifecycleRecords(runner: TransactionRunner<FaultActor>, appendRasEvidence?:
  (session: WriteSession, context: Owner & { requestId: string }, platform: string, sessionId: string,
    events: readonly FaultRasReportEvent[]) => Promise<unknown>): FaultLifecycleRecords {
  const operations = registerTransactions(runner, 'project', 'foundation.fault-lifecycle');
  const runInsert = operations.transaction('insert', async (db, context, task: FaultTask) => {
    await db.execute(insert, stored(context, task));
    await notifyWork(db, 'device-execution');
  });
  const runList = operations.snapshot('list', async (db, context) => (await db.query(list, context)).map(row => row.payload_json));
  const runLoad = operations.snapshot('load', async (db, context, taskId: string) => (await db.query(get, { ...context, taskId }))[0]?.payload_json);
  const runByRun = operations.snapshot('by-run', async (db, context, runId: string) => (await db.query(find, { ...context, runId }))[0]?.payload_json);
  const runWorkers = operations.snapshot('workers', async (db, context) => (await db.query(readWorkers, context)).map(readWorker));
  const runHeartbeat = operations.transaction('heartbeat', async (
    db, context, worker: FaultWorker,
  ) => { await db.execute(saveWorker, { ...context, worker }); });
  const runRefreshDevices = operations.transaction('device-refresh', async (db, context, workerIds: readonly string[], at: number) => {
    await db.execute(refreshDeviceWorkers, { ...context, workerIds, at });
  });
  const runUpdate = operations.transaction('update', async <Result>(
    db: WriteSession, context: FaultActor, key: { taskId: string } | { runId: string; owned?: boolean },
    update: (task: FaultTask) => Result,
  ) => {
    const [row] = 'taskId' in key ? await db.lockRows(lockTask, { ...context, ...key }, 'exclusive')
      : await db.lockRows(key.owned ? lockOwnedRun : lockRun, { ...context, ...key }, 'exclusive');
    if (!row) throw missingFault();
    const prior = JSON.stringify(row.payload_json);
    const originalEvents = 'runId' in key ? row.payload_json.runs[key.runId]?.evidence?.rasEvents : undefined;
    const result = update(row.payload_json);
    const evidence = 'runId' in key ? row.payload_json.runs[key.runId]?.evidence : undefined;
    if (appendRasEvidence && evidence?.sessionId && evidence.rasEvents?.length && originalEvents !== evidence.rasEvents) {
      await appendRasEvidence(db, { ...context, principalId: row.payload_json.owner }, row.payload_json.draft.platform,
        evidence.sessionId, evidence.rasEvents);
    }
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
    if (!deleted && affected) await notifyWork(db, 'device-execution');
    return affected;
  });
  const runClaim = operations.transaction('claim', async <Result>(
    db: WriteSession, context: FaultActor, workerId: string, limit: number,
    update: (worker: FaultWorker, active: number, tasks: readonly FaultTask[]) => Result,
  ) => {
    const identity = { ...context, workerId };
    const [found] = await db.lockRows(lockWorker, identity, 'exclusive');
    if (!found) throw faultError('WORKER_NOT_READY', 'unavailable', 'Send a worker heartbeat before claiming a run.');
    const worker = readWorker(found);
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
  const runReadyOwners = operations.snapshot('device-ready-owners', async (
    db, context, owners: readonly string[], at: number,
  ) => (await db.query(readyDeviceOwners, { ...context, owners, at })).map(row => row.owner_id));
  const runClaimDevice = operations.transaction('device-claim', async <Result>(
    db: WriteSession, context: FaultActor, workerId: string, at: number,
    update: (worker: FaultWorker, active: number, tasks: readonly FaultTask[]) => Result,
  ) => {
    const identity = { ...context, workerId, at };
    const [found] = await db.lockRows(lockWorker, identity, 'exclusive');
    if (!found) return null;
    const worker = readWorker(found);
    const platform = worker.inventory?.[reliabilityDevicePlatform];
    if (!platform?.ready) return null;
    const [active] = await db.query(deviceActiveCount, identity);
    if (Number(active.total)) return null;
    const agents = platform.agents.map(agent => agent.id);
    const models = platform.models.map(model => model.id);
    const tasks = (await db.execute(pendingDevice, { ...identity, agents, models })).rows.map(row => row.payload_json);
    const prior = tasks.map(row => JSON.stringify(row));
    const result = update(worker, Number(active.total), tasks);
    for (const [index, row] of tasks.entries()) await writeChanged(db, context, row, prior[index]);
    return result;
  });
  const runExpiryCheck = operations.snapshot('device-expiry-check', async (db, context, at: number) =>
    (await db.query(hasExpiredDevice, { ...context, at })).length > 0);
  const runExpire = operations.transaction('device-expiry', async (
    db, context, at: number, update: (task: FaultTask) => void,
  ) => {
    const { rows } = await db.execute(expiredDeviceTasks, { ...context, at });
    for (const { payload_json: task } of rows) {
      const prior = JSON.stringify(task);
      update(task);
      await writeChanged(db, context, task, prior);
    }
  });
  const runDeviceStops = operations.snapshot('device-stops', async (db, context, workerId: string, at: number) =>
    (await db.query(stoppedDeviceRuns, { ...context, workerId, at })).map(({ id, attempt }) =>
      ({ messageId: id, attempt: Number(attempt) })));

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
    async refreshDevices(context, workerIds, at) {
      if (workerIds.length) await runRefreshDevices(context, workerIds, at);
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
    readyOwners: (context, owners, at) => owners.length ? runReadyOwners(context, owners, at) : Promise.resolve([]),
    claimDevice: (context, workerId, at, update) => runClaimDevice(context, workerId, at, update),
    async expireDevices(context, at, update) {
      if (await runExpiryCheck(context, at)) await runExpire(context, at, update);
    },
    deviceStops: (context, workerId, at) => runDeviceStops(context, workerId, at),
  };
}
