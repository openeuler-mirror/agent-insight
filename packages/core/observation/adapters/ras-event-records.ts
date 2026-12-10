import { mariaRas } from './ras-mariadb';
import { registerTransactions } from '../../foundation/storage/runtime/operation-host';
import { hasStorageUniqueConflict } from '../../foundation/storage/runtime/transaction-failure';
import { createHash, randomUUID } from 'node:crypto';
import type { WorkspaceContext } from '../../foundation/common/context/call-context';
import { defineStatement as stmt } from '../../foundation/storage/runtime/statements';
import type { ReadSession, TransactionRunner, WriteSession } from '../../foundation/storage/interfaces/transactional/session';
import { observationError } from '../validation/observation-errors';
import { serializeRasEvent, summarizeRasEvents } from '../application/ras-events';
import type { RasEventWithPayload } from '../interfaces/internal/ras-events';
import type { ObservedExecution } from '../interfaces/observation-browser-service';
import type { ObservationRasService, RasEvent, RasEventInput } from '../interfaces/observation-ras-service';

type Scope = Pick<WorkspaceContext,'projectId'|'workspaceId'>;
type EventKey = Scope & { taskId: string; deliveryId: string };
type ReadScope = Scope & { owner?: string };
type Query = ReadScope & { taskIds: readonly string[]; limit: number };
type StoredRow = { event_json: string; fingerprint: string };
const parts = ({ projectId, workspaceId }: Scope) => [projectId, workspaceId];
const where = 'project_id=$1 AND workspace_id=$2';
const record = stmt<'read', EventKey, StoredRow>('read', 'observation.ras.read-delivery',
  `SELECT event_json,fingerprint FROM observation_ras_events WHERE ${where} AND task_id=$3 AND delivery_id=$4`,
  input => [...parts(input),input.taskId,input.deliveryId], {
    sql: `SELECT event_json,fingerprint FROM observation_ras_events WHERE ${where}
      AND task_id=${mariaRas.encode('$3')} AND delivery_id=${mariaRas.encode('$4')}`,
  });
const insert = stmt<'write', EventKey & { principalId: string; row: RasEvent; fingerprint: string }, never>('write', 'observation.ras.insert',
  `INSERT INTO observation_ras_events (project_id,workspace_id,task_id,delivery_id,principal_id,event_at,fingerprint,event_json)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
  input => [...parts(input),input.taskId,input.deliveryId,input.principalId,input.row.ts,input.fingerprint,JSON.stringify(input.row)], {
    utcParams: [6],
    sql: `INSERT INTO observation_ras_events (project_id,workspace_id,task_id,delivery_id,principal_id,event_at,fingerprint,event_json)
      VALUES ($1,$2,${mariaRas.encode('$3')},${mariaRas.encode('$4')},$5,$6,$7,$8)`,
  });
const list = stmt<'read', Query, StoredRow>('read', 'observation.ras.list',
  `SELECT event_json,fingerprint FROM observation_ras_events WHERE ${where}
    AND ($3::varchar IS NULL OR principal_id=$3) AND ($4 OR task_id=ANY($5::varchar[]))
    ORDER BY event_at DESC,task_id,delivery_id LIMIT $6`,
  input => [...parts(input),input.owner ?? null,!input.taskIds.length,[...input.taskIds],input.limit], {
    sql: `SELECT event_json,fingerprint FROM observation_ras_events WHERE ${where}
      AND ($3 IS NULL OR principal_id=$3) AND ($4 OR ${mariaRas.tasks('$5')})
      ORDER BY event_at DESC,${mariaRas.text('task_id')},${mariaRas.text('delivery_id')} LIMIT $6`,
  });
const recentTasks = stmt<'read', ReadScope & { limit: number }, { task_id: string }>('read', 'observation.ras.recent-tasks',
  `SELECT task_id FROM observation_ras_events WHERE ${where}
    AND ($3::varchar IS NULL OR principal_id=$3) GROUP BY task_id ORDER BY MAX(event_at) DESC,task_id LIMIT $4`,
  input => [...parts(input),input.owner ?? null,input.limit], {
    sql: `SELECT ${mariaRas.text('task_id')} AS task_id FROM observation_ras_events WHERE ${where}
      AND ($3 IS NULL OR principal_id=$3) GROUP BY observation_ras_events.task_id ORDER BY MAX(event_at) DESC,task_id LIMIT $4`,
  });
const remove = stmt<'write', Scope & { taskIds: readonly string[] }, never>('write', 'observation.ras.delete',
  `DELETE FROM observation_ras_events WHERE ${where} AND task_id=ANY($3::varchar[])`,
  input => [...parts(input),[...input.taskIds]], {
    sql: `DELETE FROM observation_ras_events WHERE ${where} AND ${mariaRas.tasks('$3')}`,
  });

const fingerprint = (input: RasEventInput) => createHash('sha256').update(serializeRasEvent(input)).digest('hex');
const rowFrom = (stored: StoredRow): RasEvent => JSON.parse(stored.event_json);
const conflict = () => observationError('OBSERVATION_RAS_DELIVERY_CONFLICT', 'conflict', 'A delivery ID already belongs to a different event.');
function grouped(items: readonly RasEvent[]) {
  const itemsByTask = new Map<string, RasEventWithPayload[]>();
  for (const row of items) {
    const group = itemsByTask.get(row.taskId) ?? [];
    group.push({ row, payload: JSON.parse(row.payloadJson) });
    itemsByTask.set(row.taskId, group);
  }
  return itemsByTask;
}

export async function appendRasEvents(session: WriteSession, context: WorkspaceContext, inputs: readonly RasEventInput[], now = Date.now) {
  if (inputs.some(item => item.taskId.length > 512 || item.deliveryId.length > 512)) {
    throw observationError('OBSERVATION_RAS_INPUT_INVALID', 'invalid-input', 'Task or delivery identifier is too long.');
  }
  const ordered = inputs.map((input, index) => ({ input, index, fingerprint: fingerprint(input) }))
    .sort((a, b) => a.input.taskId.localeCompare(b.input.taskId) || a.input.deliveryId.localeCompare(b.input.deliveryId));
  const ids: string[] = [];
  let written = 0;
  for (const { input, index, fingerprint } of ordered) {
    const key = { ...context, taskId: input.taskId, deliveryId: input.deliveryId };
    const [prior] = await session.query(record, key);
    if (prior) {
      if (prior.fingerprint !== fingerprint) throw conflict();
      ids[index] = rowFrom(prior).id;
      continue;
    }
    const row: RasEvent = { id: randomUUID(), taskId: input.taskId, deliveryId: input.deliveryId, type: input.type,
      ts: input.ts ?? new Date(now()).toISOString(), framework: input.framework ?? null, platform: input.framework ?? null,
      anomalyKind: input.anomalyKind ?? null, severity: input.severity ?? null, summary: input.summary ?? null,
      actionTypes: input.actionTypes ?? null, payloadJson: JSON.stringify(input.payload ?? null) };
    await session.execute(insert, { ...key, fingerprint, row });
    ids[index] = row.id;
    written++;
  }
  return { written, ids };
}

export function createRasEventRecords(
  db: TransactionRunner<WorkspaceContext>,
  findExecutions: (context: WorkspaceContext, ids: readonly string[]) => Promise<ReadonlyMap<string, ObservedExecution>>,
  readPrincipal: (context: WorkspaceContext) => string | undefined,
  now = Date.now,
): ObservationRasService {
  const operations = registerTransactions(db, 'workspace', 'observation.ras');
  const runReadEvents = operations.snapshot('read-events', (session, context, taskIds: readonly string[], limit: number) => events(session, context, taskIds, limit));
  const runCommit = operations.transaction('commit', (session, context, inputs: readonly RasEventInput[]) =>
    appendRasEvents(session, context, inputs, now));
  const runListRecentTraces = operations.snapshot('list-recent-traces', async (session, context, limit: number) => {
    const candidates = (await session.query(recentTasks, { ...context, owner: readPrincipal(context), limit: Math.min(limit, 200) })).map(row => row.task_id);
    return candidates.length ? grouped(await events(session, context, candidates, 20_001)) : new Map<string,RasEventWithPayload[]>();
  });
  const runDeleteTasks = operations.transaction('delete-tasks', async (session, context, taskIds: readonly string[]) => (await session.execute(remove, { ...context, taskIds })).affectedRows);

  async function events(session: ReadSession, context: WorkspaceContext, taskIds: readonly string[], limit: number) {
    return (await session.query(list, { ...context, owner: readPrincipal(context), taskIds, limit })).map(rowFrom);
  }
  function readEvents(context: WorkspaceContext, taskIds: readonly string[], limit: number) {
    return runReadEvents(context, taskIds, limit);
  }
  return {
    async recordEvents(context, inputs) {
      const commit = () => runCommit(context, inputs);
      try { return await commit(); } catch (error) {
        if (!hasStorageUniqueConflict(error)) throw error;
        return commit();
      }
    },
    async listEvents(context, { taskIds, limit }) {
      const rows = await readEvents(context, taskIds, Math.min(limit, 1000));
      const executionId = taskIds.length === 1 && rows.length ? (await findExecutions(context, taskIds)).get(taskIds[0])?.executionId ?? null : null;
      return { events: rows, executionId };
    },
    async summarizeTasks(context, taskIds) {
      const items = grouped(await readEvents(context, taskIds, 20_001));
      if ([...items.values()].reduce((count, group) => count + group.length, 0) > 20_000) {
        throw observationError('OBSERVATION_RAS_SCAN_LIMIT', 'unavailable', 'Reduce the number of requested reliability tasks.');
      }
      return Object.fromEntries(taskIds.map(taskId => [taskId, summarizeRasEvents(items.get(taskId) ?? [])]));
    },
    async listRecentTraces(context, limit) {
      const selected = await runListRecentTraces(context, limit);
      if ([...selected.values()].reduce((count, group) => count + group.length, 0) > 20_000) {
        throw observationError('OBSERVATION_RAS_SCAN_LIMIT', 'unavailable', 'Reduce the number of requested reliability tasks.');
      }
      const executions = selected.size ? await findExecutions(context, [...selected.keys()]) : new Map<string, ObservedExecution>();
      return [...selected].flatMap(([taskId, entries]) => {
        const execution = executions.get(taskId);
        if (!execution) return [];
        const summary = summarizeRasEvents(entries);
        const { recoveryStarted, recoveryOutcome, abortedStream, hasFault } = summary;
        const status = execution.traceStatus;
        return [{ taskId, executionId: execution.executionId, latestTs: entries[0].row.ts, completedAt: null,
          anomalyKind: summary.kinds[0] ?? '', severity: summary.maxSeverity, summary: summary.summaries[0] ?? null,
          eventCount: summary.count, traceStatus: status === 'success' || status === 'running' ? status : 'failed',
          traceStatusReason: status, hasFault, recoveryStarted, recoveryOutcome, abortedStream,
          platform: execution.platform ?? null, framework: execution.framework ?? null, agentName: execution.agentName ?? null,
          clientId: null, hostIp: null, hostName: null, observedIp: null }];
      });
    },
    async deleteTasks(context, taskIds) {
      const ras = await runDeleteTasks(context, taskIds);
      return { taskIds, deleted: { ras, executions: 0, sessions: 0 } };
    },
  };
}
