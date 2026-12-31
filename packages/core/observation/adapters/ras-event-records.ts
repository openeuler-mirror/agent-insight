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
const summaryList = stmt<'read', Query, StoredRow>('read', 'observation.ras.summary-list',
  `SELECT event_json,fingerprint FROM observation_ras_events WHERE ${where}
    AND ($3::varchar IS NULL OR principal_id=$3) AND ($4 OR task_id=ANY($5::varchar[]))
    AND ((event_json::jsonb->>'type') IN ('anomaly','actions','action_result') OR event_json::jsonb->>'actionTypes' IS NOT NULL)
    ORDER BY event_at DESC,task_id,delivery_id LIMIT $6`,
  input => [...parts(input),input.owner ?? null,!input.taskIds.length,[...input.taskIds],input.limit], {
    sql: `SELECT event_json,fingerprint FROM observation_ras_events WHERE ${where}
      AND ($3 IS NULL OR principal_id=$3) AND ($4 OR ${mariaRas.tasks('$5')})
      AND (JSON_VALUE(event_json,'$."type"') IN ('anomaly','actions','action_result') OR JSON_VALUE(event_json,'$."actionTypes"') IS NOT NULL)
      ORDER BY event_at DESC,${mariaRas.text('task_id')},${mariaRas.text('delivery_id')} LIMIT $6`,
  });
const taskCounts = stmt<'read', ReadScope & { taskIds: readonly string[] },
  { task_id: string; event_count: number; latest_event_json: string | null }>('read', 'observation.ras.task-counts',
  `SELECT task_id,COUNT(*)::integer AS event_count,
    (SELECT latest.event_json FROM observation_ras_events latest WHERE latest.project_id=$1 AND latest.workspace_id=$2
      AND ($3::varchar IS NULL OR latest.principal_id=$3) AND latest.task_id=events.task_id
      ORDER BY latest.event_at DESC,latest.delivery_id LIMIT 1) AS latest_event_json
    FROM observation_ras_events events WHERE ${where}
    AND ($3::varchar IS NULL OR principal_id=$3) AND ($4 OR task_id=ANY($5::varchar[]))
    GROUP BY task_id`,
  input => [...parts(input),input.owner ?? null,!input.taskIds.length,[...input.taskIds]], {
    sql: `SELECT ${mariaRas.text('task_id')} AS task_id,COUNT(*)::integer AS event_count,
      (SELECT latest.event_json FROM observation_ras_events latest WHERE latest.project_id=$1 AND latest.workspace_id=$2
        AND ($3 IS NULL OR latest.principal_id=$3) AND latest.task_id=observation_ras_events.task_id
        ORDER BY latest.event_at DESC,latest.delivery_id LIMIT 1) AS latest_event_json
      FROM observation_ras_events WHERE ${where}
      AND ($3 IS NULL OR principal_id=$3) AND ($4 OR ${mariaRas.tasks('$5')})
      GROUP BY ${mariaRas.text('task_id')}`,
  });
const anomalyCounts = stmt<'read', ReadScope & { taskIds: readonly string[] }, { task_id: string; anomaly_count: number }>(
  'read', 'observation.ras.anomaly-counts',
  `SELECT task_id,COUNT(*)::integer AS anomaly_count FROM observation_ras_events WHERE ${where}
    AND ($3::varchar IS NULL OR principal_id=$3) AND ($4 OR task_id=ANY($5::varchar[]))
    AND event_json::jsonb->>'type'='anomaly'
    GROUP BY task_id`,
  input => [...parts(input),input.owner ?? null,!input.taskIds.length,[...input.taskIds]], {
    sql: `SELECT ${mariaRas.text('task_id')} AS task_id,COUNT(*)::integer AS anomaly_count FROM observation_ras_events WHERE ${where}
      AND ($3 IS NULL OR principal_id=$3) AND ($4 OR ${mariaRas.tasks('$5')})
      AND JSON_VALUE(event_json,'$."type"')='anomaly'
      GROUP BY ${mariaRas.text('task_id')}`,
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
  const runSummarizeTasks = operations.snapshot('summarize-tasks', async (session, context, taskIds: readonly string[]) =>
    summaries(taskIds, await summaryData(session, context, taskIds)));
  const runCountAnomalies = operations.snapshot('count-anomalies', async (session, context, taskIds: readonly string[]) => {
    const rows = await session.query(anomalyCounts, { ...context, owner: readPrincipal(context), taskIds });
    const counts = new Map(rows.map(row => [row.task_id, Number(row.anomaly_count)]));
    return Object.fromEntries(taskIds.map(taskId => {
      const anomalyCount = counts.get(taskId) ?? 0;
      return [taskId, { anomalyCount, hasFault: anomalyCount > 0 }];
    }));
  });
  const runListRecentTraces = operations.snapshot('list-recent-traces', async (session, context, limit: number) => {
    const candidates = (await session.query(recentTasks, { ...context, owner: readPrincipal(context), limit: Math.min(limit, 200) })).map(row => row.task_id);
    return candidates.length ? { candidates, summaries: summaries(candidates, await summaryData(session, context, candidates)) }
      : { candidates, summaries: {} };
  });
  const runDeleteTasks = operations.transaction('delete-tasks', async (session, context, taskIds: readonly string[]) => (await session.execute(remove, { ...context, taskIds })).affectedRows);

  async function events(session: ReadSession, context: WorkspaceContext, taskIds: readonly string[], limit: number) {
    return (await session.query(list, { ...context, owner: readPrincipal(context), taskIds, limit })).map(rowFrom);
  }
  function readEvents(context: WorkspaceContext, taskIds: readonly string[], limit: number) {
    return runReadEvents(context, taskIds, limit);
  }
  async function summaryData(session: ReadSession, context: WorkspaceContext, taskIds: readonly string[]) {
    const owner = readPrincipal(context);
    const significant = (await session.query(summaryList, { ...context, owner, taskIds, limit: 20_001 })).map(rowFrom);
    if (significant.length > 20_000) {
      throw observationError('OBSERVATION_RAS_SCAN_LIMIT', 'unavailable', 'Reduce the number of requested reliability tasks.');
    }
    const counts = await session.query(taskCounts, { ...context, owner, taskIds });
    return {
      significant,
      countByTask: new Map(counts.map(row => [row.task_id, Number(row.event_count)])),
      latestByTask: new Map(counts.filter(row => row.latest_event_json)
        .map(row => [row.task_id, (JSON.parse(row.latest_event_json!) as { ts: string }).ts])),
    };
  }
  function summaries(taskIds: readonly string[], data: Awaited<ReturnType<typeof summaryData>>) {
    const items = grouped(data.significant);
    return Object.fromEntries(taskIds.map(taskId => {
      const summary = summarizeRasEvents(items.get(taskId) ?? []);
      return [taskId, { ...summary, count: data.countByTask.get(taskId) ?? 0,
        latestTs: data.latestByTask.get(taskId) ?? null }];
    }));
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
      return taskIds.length ? runSummarizeTasks(context, taskIds) : {};
    },
    async countAnomalies(context, taskIds) {
      return taskIds.length ? runCountAnomalies(context, taskIds) : {};
    },
    async listRecentTraces(context, limit) {
      const { candidates, summaries: selected } = await runListRecentTraces(context, limit);
      const executions = candidates.length ? await findExecutions(context, candidates) : new Map<string, ObservedExecution>();
      return candidates.flatMap(taskId => {
        const execution = executions.get(taskId);
        const summary = selected[taskId];
        if (!execution || !summary) return [];
        const { recoveryStarted, recoveryOutcome, abortedStream, hasFault } = summary;
        const status = execution.traceStatus;
        return [{ taskId, executionId: execution.executionId, latestTs: summary.latestTs ?? '', completedAt: null,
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
