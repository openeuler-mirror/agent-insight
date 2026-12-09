import { registerTransactions } from '../../storage/runtime/operation-host';
import { defineStatement as sql } from '../../storage/runtime/statements';
import { notifyWork } from '../../storage/runtime/work-notifications';
import type { TransactionRunner, WriteSession } from '../../storage/interfaces/transactional/session';
import type { FaultRasReportEvent } from '../fault-injection-service';
import { missingFault, reliabilityDeviceFault, reliabilityDevicePlatform, reliabilityDeviceSubmode, taskTerminal,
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
  'SELECT payload_json FROM foundation_fault_tasks WHERE ' + byRun, run, {
    sql: `SELECT payload_json
      FROM foundation_fault_tasks
      WHERE project_id=$1 AND JSON_CONTAINS_PATH(payload_json,'one',CONCAT('$.runs.',JSON_QUOTE($2)))`
  });
const lockTask = sql<'lock', TaskKey, TaskRow>('lock', 'fault.tasks.lock',
  'SELECT payload_json FROM foundation_fault_tasks WHERE ' + byTask, task);
const lockRun = sql<'lock', RunKey, TaskRow>('lock', 'fault.run.lock',
  'SELECT payload_json FROM foundation_fault_tasks WHERE ' + byRun, run, {
    sql: `SELECT payload_json
      FROM foundation_fault_tasks
      WHERE project_id=$1 AND JSON_CONTAINS_PATH(payload_json,'one',CONCAT('$.runs.',JSON_QUOTE($2)))`
  });
const lockOwnedRun = sql<'lock', RunKey & Owner, TaskRow>('lock', 'fault.run.lock-owner',
  'SELECT payload_json FROM foundation_fault_tasks WHERE ' + byRun + ' AND owner_id=$3',
  input => [...run(input), input.principalId], {
    sql: `SELECT payload_json
      FROM foundation_fault_tasks
      WHERE project_id=$1 AND JSON_CONTAINS_PATH(payload_json,'one',CONCAT('$.runs.',JSON_QUOTE($2))) AND owner_id=$3`
  });
const lockOwned = sql<'lock', Owner & { ids: readonly string[] }, TaskRow>('lock', 'fault.tasks.lock-owner',
  'SELECT payload_json FROM foundation_fault_tasks WHERE ' + byOwner + ' AND task_id=ANY($3::varchar[]) ORDER BY task_id',
  input => [...owner(input), input.ids]);
const insert = sql<'write', StoredTask, never>('write', 'fault.tasks.insert',
  `INSERT INTO foundation_fault_tasks(project_id,task_id,owner_id,platform,created_at,next_claim_at,payload_json)
   VALUES($1,$2,$3,$4,$5,$6,$7)`,
  ({ projectId, task, next }) => [projectId, task.id, task.owner, task.draft.platform, task.createdAt, next, JSON.stringify(task)], { utcParams: [5, 6] });
const save = sql<'write', StoredTask, never>('write', 'fault.tasks.save',
  'UPDATE foundation_fault_tasks SET next_claim_at=$3,payload_json=$4 WHERE ' + byTask,
  ({ projectId, task, next }) => [projectId, task.id, next, JSON.stringify(task)], { utcParams: [3] });
const remove = sql<'write', TaskKey, never>('write', 'fault.tasks.delete',
  'DELETE FROM foundation_fault_tasks WHERE ' + byTask, task);
const saveWorker = sql<'write', Project & { worker: FaultWorker }, never>('write', 'fault.worker.heartbeat',
  `INSERT INTO foundation_fault_workers(project_id,worker_id,seen_at,inventory_json) VALUES($1,$2,$3,$4)
   ON CONFLICT(project_id,worker_id) DO UPDATE SET seen_at=EXCLUDED.seen_at,
   inventory_json=CASE WHEN (EXCLUDED.inventory_json::jsonb ? 'inventory') THEN EXCLUDED.inventory_json
     ELSE (foundation_fault_workers.inventory_json::jsonb || EXCLUDED.inventory_json::jsonb)::text END`,
  input => [input.projectId, input.worker.id, input.worker.lastSeenAt, JSON.stringify({ ...input.worker, active: undefined })], {
    utcParams: [3],
    sql: `INSERT INTO foundation_fault_workers(project_id,worker_id,seen_at,inventory_json) VALUES($1,$2,$3,$4) ON CONFLICT(project_id,worker_id) DO UPDATE
      SET seen_at=EXCLUDED.seen_at, inventory_json=IF(JSON_CONTAINS_PATH(VALUES(inventory_json),'one','$.inventory'),VALUES(inventory_json),JSON_MERGE_PATCH(inventory_json,VALUES(inventory_json)))`
  });
const readWorkers = sql<'read', Owner, WorkerRow>('read', 'fault.workers.list',
  `SELECT inventory_json,seen_at FROM foundation_fault_workers WHERE project_id=$1
    AND (inventory_json::jsonb->'device' IS NULL OR inventory_json::jsonb->'device'->>'owner'=$2)
    ORDER BY seen_at DESC LIMIT 100`, owner);
const lockWorker = sql<'lock', WorkerKey, WorkerRow>('lock', 'fault.worker.lock',
  'SELECT inventory_json,seen_at FROM foundation_fault_workers WHERE project_id=$1 AND worker_id=$2', worker);
const refreshDeviceWorkers = sql<'write', Project & { workerIds: readonly string[]; at: number }, never>('write',
  'fault.device.refresh', `UPDATE foundation_fault_workers SET seen_at=$3 WHERE project_id=$1
  AND worker_id=ANY($2::varchar[]) AND inventory_json::jsonb->'device' IS NOT NULL AND seen_at<$3`,
  input => [input.projectId, input.workerIds, new Date(input.at).toISOString()], { utcParams: [3] });
const activeRows = `FROM foundation_fault_tasks CROSS JOIN LATERAL jsonb_each(payload_json->'runs') AS r(id, run)
  WHERE project_id=$1 AND r.run->>'worker'=$2 AND r.run->>'status' IN ('collecting','running')
  AND (r.run->>'leaseUntil')::double precision > EXTRACT(EPOCH FROM statement_timestamp()) * 1000`;
const stoppedRuns = sql<'read', WorkerKey, { id: string }>('read', 'fault.worker.commands',
  'SELECT r.id AS id ' + activeRows + " AND r.run->>'stop'='true' ORDER BY r.id LIMIT 100", worker, {
    sql: `SELECT r.id AS id
      FROM foundation_fault_tasks
      CROSS JOIN JSON_TABLE(JSON_KEYS(payload_json,'$.runs'),'$[*]' COLUMNS(id VARCHAR(512) PATH '$')) r
      WHERE project_id=$1 AND JSON_VALUE(payload_json,CONCAT('$.runs.',JSON_QUOTE(r.id),'.worker'))=$2 AND JSON_VALUE(payload_json,CONCAT('$.runs.',JSON_QUOTE(r.id),'.status')) IN ('collecting','running') AND (JSON_VALUE(payload_json,CONCAT('$.runs.',JSON_QUOTE(r.id),'.leaseUntil')))::double precision > UNIX_TIMESTAMP(CURRENT_TIMESTAMP(6)) * 1000 AND JSON_VALUE(payload_json,CONCAT('$.runs.',JSON_QUOTE(r.id),'.stop'))='true'
      ORDER BY r.id LIMIT 100`
  });
const activeDeviceRuns = `FROM foundation_fault_tasks CROSS JOIN LATERAL jsonb_each(payload_json->'runs') AS r(id, run)
  WHERE project_id=$1 AND owner_id=$2 AND r.run->>'worker'=$3 AND r.run->>'status' IN ('collecting','running')
  AND (r.run->>'leaseUntil')::double precision > $4`;
const deviceActiveCount = sql<'read', Owner & WorkerKey & { at: number }, { total: string }>('read',
  'fault.device.active', 'SELECT count(*) AS total ' + activeDeviceRuns, input => [...owner(input), input.workerId, input.at], {
    sql: `SELECT count(*) AS total
      FROM foundation_fault_tasks
      CROSS JOIN JSON_TABLE(JSON_KEYS(payload_json,'$.runs'),'$[*]' COLUMNS(id VARCHAR(512) PATH '$')) r
      WHERE project_id=$1 AND owner_id=$2 AND JSON_VALUE(payload_json,CONCAT('$.runs.',JSON_QUOTE(r.id),'.worker'))=$3 AND JSON_VALUE(payload_json,CONCAT('$.runs.',JSON_QUOTE(r.id),'.status')) IN ('collecting','running') AND (JSON_VALUE(payload_json,CONCAT('$.runs.',JSON_QUOTE(r.id),'.leaseUntil')))::double precision > $4`
  });
const stoppedDeviceRuns = sql<'read', Owner & WorkerKey & { at: number }, { id: string; attempt: string }>('read',
  'fault.device.commands', "SELECT r.id AS id,r.run->>'deviceAttempt' AS attempt " + activeDeviceRuns +
  " AND r.run->>'stop'='true' AND r.run->>'deviceAckAt' IS NOT NULL ORDER BY r.id LIMIT 100",
  input => [...owner(input), input.workerId, input.at], {
    sql: `SELECT r.id AS id,JSON_VALUE(payload_json,CONCAT('$.runs.',JSON_QUOTE(r.id),'.deviceAttempt')) AS attempt
      FROM foundation_fault_tasks
      CROSS JOIN JSON_TABLE(JSON_KEYS(payload_json,'$.runs'),'$[*]' COLUMNS(id VARCHAR(512) PATH '$')) r
      WHERE project_id=$1 AND owner_id=$2 AND JSON_VALUE(payload_json,CONCAT('$.runs.',JSON_QUOTE(r.id),'.worker'))=$3 AND JSON_VALUE(payload_json,CONCAT('$.runs.',JSON_QUOTE(r.id),'.status')) IN ('collecting','running') AND (JSON_VALUE(payload_json,CONCAT('$.runs.',JSON_QUOTE(r.id),'.leaseUntil')))::double precision > $4 AND JSON_VALUE(payload_json,CONCAT('$.runs.',JSON_QUOTE(r.id),'.stop'))='true' AND JSON_VALUE(payload_json,CONCAT('$.runs.',JSON_QUOTE(r.id),'.deviceAckAt')) IS NOT NULL
      ORDER BY r.id LIMIT 100`
  });
const dueDevice = (catalog: string) => `next_claim_at <= $3 AND
  EXISTS (SELECT 1 FROM jsonb_each(payload_json->'runs') AS r(id,run)
    WHERE r.run->>'status' IN ('queued','collecting','running')
    AND (r.run->>'leaseUntil' IS NULL OR (r.run->>'leaseUntil')::double precision <= $4)
    AND (${catalog} OR (platform='${reliabilityDevicePlatform}' AND r.run->>'fault'='${reliabilityDeviceFault}'
      AND r.run->>'submode'='${reliabilityDeviceSubmode}')))`;
const inventoryMatches = (platformInventory: string) => `
    AND (${platformInventory})->'ready'='true'
    AND EXISTS (SELECT 1 FROM jsonb_array_elements(COALESCE((${platformInventory})->'agents','[]'::jsonb)) AS entry
      WHERE entry->>'id'=payload_json->'draft'->>'agent')
    AND (payload_json->'draft'->>'model' IS NULL OR EXISTS (
      SELECT 1 FROM jsonb_array_elements(COALESCE((${platformInventory})->'models','[]'::jsonb)) AS entry
      WHERE entry->>'id'=payload_json->'draft'->>'model'))`;
const readyDeviceWorkers = sql<'read', Project & { workers: readonly string[]; at: number }, { worker_id: string }>('read',
  'fault.device.ready-workers', `SELECT w.worker_id FROM foundation_fault_workers w
  WHERE w.project_id=$1 AND w.worker_id=ANY($2::varchar[]) AND w.seen_at>$5
    AND EXISTS (SELECT 1 FROM foundation_fault_tasks
      WHERE project_id=w.project_id AND owner_id=w.inventory_json::jsonb->'device'->>'owner'
      AND ${dueDevice("w.inventory_json::jsonb->'device'->'catalogScenarios'='true'")}
      ${inventoryMatches("(w.inventory_json::jsonb->'inventory')->platform")})
  ORDER BY w.worker_id`,
  input => [input.projectId, input.workers, new Date(input.at).toISOString(), input.at, new Date(input.at - 60_000).toISOString()], {
    utcParams: [3, 5],
    sql: `SELECT w.worker_id
      FROM foundation_fault_workers w
      WHERE w.project_id=$1 AND w.worker_id=ANY($2::varchar[]) AND w.seen_at>$5
      AND EXISTS (SELECT 1
      FROM foundation_fault_tasks
      WHERE project_id=w.project_id AND owner_id=w.inventory_json::jsonb->'device'->>'owner' AND next_claim_at <= $3
      AND EXISTS (SELECT 1
      FROM JSON_TABLE(JSON_KEYS(payload_json,'$.runs'),'$[*]' COLUMNS(id VARCHAR(512) PATH '$')) r
      WHERE JSON_VALUE(payload_json,CONCAT('$.runs.',JSON_QUOTE(r.id),'.status')) IN ('queued','collecting','running') AND (JSON_VALUE(payload_json,CONCAT('$.runs.',JSON_QUOTE(r.id),'.leaseUntil')) IS NULL OR (JSON_VALUE(payload_json,CONCAT('$.runs.',JSON_QUOTE(r.id),'.leaseUntil')))::double precision <= $4) AND (w.inventory_json::jsonb->'device'->'catalogScenarios'='true' OR (platform='opencode' AND JSON_VALUE(payload_json,CONCAT('$.runs.',JSON_QUOTE(r.id),'.fault'))='thinking-dead-loop' AND JSON_VALUE(payload_json,CONCAT('$.runs.',JSON_QUOTE(r.id),'.submode'))='2'))) AND JSON_EXTRACT(JSON_EXTRACT(w.inventory_json,'$.inventory'),CONCAT('$.',JSON_QUOTE(platform),'.ready'))='true'
      AND EXISTS (SELECT 1
      FROM JSON_TABLE(JSON_EXTRACT(JSON_EXTRACT(w.inventory_json,'$.inventory'),CONCAT('$.',JSON_QUOTE(platform),'.agents')),'$[*]' COLUMNS(id VARCHAR(512) PATH '$.id')) entry
      WHERE entry.id=payload_json->'draft'->>'agent') AND (payload_json->'draft'->>'model' IS NULL OR EXISTS ( SELECT 1
      FROM JSON_TABLE(JSON_EXTRACT(JSON_EXTRACT(w.inventory_json,'$.inventory'),CONCAT('$.',JSON_QUOTE(platform),'.models')),'$[*]' COLUMNS(id VARCHAR(512) PATH '$.id')) entry
      WHERE entry.id=payload_json->'draft'->>'model')))
      ORDER BY w.worker_id`
  });
const pendingDevice = sql<'write', Owner & { at: number; inventory: FaultWorker['inventory']; catalog: boolean }, TaskRow>(
  'write', 'fault.device.claim', `SELECT payload_json FROM foundation_fault_tasks WHERE ${byOwner} AND ${dueDevice('$6::boolean')}
    ${inventoryMatches('$5::jsonb->platform')}
    ORDER BY next_claim_at,created_at,task_id LIMIT 32 FOR UPDATE SKIP LOCKED`,
  input => [...owner(input), new Date(input.at).toISOString(), input.at, JSON.stringify(input.inventory), input.catalog], {
    utcParams: [3],
    sql: `SELECT payload_json
      FROM foundation_fault_tasks
      WHERE project_id=$1 AND owner_id=$2 AND next_claim_at <= $3
      AND EXISTS (SELECT 1
      FROM JSON_TABLE(JSON_KEYS(payload_json,'$.runs'),'$[*]' COLUMNS(id VARCHAR(512) PATH '$')) r
      WHERE JSON_VALUE(payload_json,CONCAT('$.runs.',JSON_QUOTE(r.id),'.status')) IN ('queued','collecting','running') AND (JSON_VALUE(payload_json,CONCAT('$.runs.',JSON_QUOTE(r.id),'.leaseUntil')) IS NULL OR (JSON_VALUE(payload_json,CONCAT('$.runs.',JSON_QUOTE(r.id),'.leaseUntil')))::double precision <= $4) AND ($6::boolean OR (platform='opencode' AND JSON_VALUE(payload_json,CONCAT('$.runs.',JSON_QUOTE(r.id),'.fault'))='thinking-dead-loop' AND JSON_VALUE(payload_json,CONCAT('$.runs.',JSON_QUOTE(r.id),'.submode'))='2'))) AND JSON_EXTRACT($5,CONCAT('$.',JSON_QUOTE(platform),'.ready'))='true'
      AND EXISTS (SELECT 1
      FROM JSON_TABLE(JSON_EXTRACT($5,CONCAT('$.',JSON_QUOTE(platform),'.agents')),'$[*]' COLUMNS(id VARCHAR(512) PATH '$.id')) entry
      WHERE entry.id=payload_json->'draft'->>'agent') AND (payload_json->'draft'->>'model' IS NULL OR EXISTS ( SELECT 1
      FROM JSON_TABLE(JSON_EXTRACT($5,CONCAT('$.',JSON_QUOTE(platform),'.models')),'$[*]' COLUMNS(id VARCHAR(512) PATH '$.id')) entry
      WHERE entry.id=payload_json->'draft'->>'model'))
      ORDER BY next_claim_at,created_at,task_id LIMIT 32 FOR UPDATE SKIP LOCKED`
  });
const expiredDevice = `${byOwner} AND next_claim_at <= $3 AND
  EXISTS (SELECT 1 FROM jsonb_each(payload_json->'runs') AS r(id,run)
    WHERE r.run->>'status' IN ('collecting','running') AND r.run->>'deviceAckAt' IS NOT NULL
    AND (r.run->>'leaseUntil')::double precision <= $4)`;
const hasExpiredDevice = sql<'read', Owner & { at: number }, { found: number }>('read', 'fault.device.expiry-check',
  `SELECT 1 AS found FROM foundation_fault_tasks WHERE ${expiredDevice} LIMIT 1`,
  input => [...owner(input), new Date(input.at).toISOString(), input.at], {
    utcParams: [3],
    sql: `SELECT 1 AS found
      FROM foundation_fault_tasks
      WHERE project_id=$1 AND owner_id=$2 AND next_claim_at <= $3
      AND EXISTS (SELECT 1
      FROM JSON_TABLE(JSON_KEYS(payload_json,'$.runs'),'$[*]' COLUMNS(id VARCHAR(512) PATH '$')) r
      WHERE JSON_VALUE(payload_json,CONCAT('$.runs.',JSON_QUOTE(r.id),'.status')) IN ('collecting','running') AND JSON_VALUE(payload_json,CONCAT('$.runs.',JSON_QUOTE(r.id),'.deviceAckAt')) IS NOT NULL AND (JSON_VALUE(payload_json,CONCAT('$.runs.',JSON_QUOTE(r.id),'.leaseUntil')))::double precision <= $4) LIMIT 1`
  });
const expiredDeviceTasks = sql<'write', Owner & { at: number }, TaskRow>('write', 'fault.device.expiry',
  `SELECT payload_json FROM foundation_fault_tasks WHERE ${expiredDevice} ORDER BY next_claim_at,task_id LIMIT 100 FOR UPDATE SKIP LOCKED`,
  input => [...owner(input), new Date(input.at).toISOString(), input.at], {
    utcParams: [3],
    sql: `SELECT payload_json
      FROM foundation_fault_tasks
      WHERE project_id=$1 AND owner_id=$2 AND next_claim_at <= $3
      AND EXISTS (SELECT 1
      FROM JSON_TABLE(JSON_KEYS(payload_json,'$.runs'),'$[*]' COLUMNS(id VARCHAR(512) PATH '$')) r
      WHERE JSON_VALUE(payload_json,CONCAT('$.runs.',JSON_QUOTE(r.id),'.status')) IN ('collecting','running') AND JSON_VALUE(payload_json,CONCAT('$.runs.',JSON_QUOTE(r.id),'.deviceAckAt')) IS NOT NULL AND (JSON_VALUE(payload_json,CONCAT('$.runs.',JSON_QUOTE(r.id),'.leaseUntil')))::double precision <= $4)
      ORDER BY next_claim_at,task_id LIMIT 100 FOR UPDATE SKIP LOCKED`
  });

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
  const runStops = operations.snapshot('stops', async (
    db, context, workerId: string,
  ) => (await db.query(stoppedRuns, { ...context, workerId })).map(({ id }) => ({ type: 'stop' as const, runId: id })));
  const runReadyWorkers = operations.snapshot('device-ready-workers', async (
    db, context, workers: readonly string[], at: number,
  ) => (await db.query(readyDeviceWorkers, { ...context, workers, at })).map(row => row.worker_id));
  const runClaimDevice = operations.transaction('device-claim', async <Result>(
    db: WriteSession, context: FaultActor, workerId: string, at: number,
    update: (worker: FaultWorker, active: number, tasks: readonly FaultTask[]) => Result,
  ) => {
    const identity = { ...context, workerId, at };
    const [found] = await db.lockRows(lockWorker, identity, 'exclusive');
    if (!found) return null;
    const worker = readWorker(found);
    const inventory = Object.fromEntries(Object.entries(worker.inventory ?? {}).filter(([, platform]) => platform.ready));
    if (!Object.keys(inventory).length) return null;
    const [active] = await db.query(deviceActiveCount, identity);
    if (Number(active.total)) return null;
    const tasks = (await db.execute(pendingDevice, { ...identity, inventory, catalog: worker.device?.catalogScenarios === true })).rows.map(row => row.payload_json);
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
    stops: (context, workerId) => runStops(context, workerId),
    readyWorkers: (context, workers, at) => workers.length ? runReadyWorkers(context, workers, at) : Promise.resolve([]),
    claimDevice: (context, workerId, at, update) => runClaimDevice(context, workerId, at, update),
    async expireDevices(context, at, update) {
      if (await runExpiryCheck(context, at)) await runExpire(context, at, update);
    },
    deviceStops: (context, workerId, at) => runDeviceStops(context, workerId, at),
  };
}
