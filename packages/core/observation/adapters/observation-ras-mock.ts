import { randomUUID } from 'node:crypto';
import type { WorkspaceContext } from '../../foundation/common/context/call-context';
import { serializeRasEvent as serialize, summarizeRasEvents as summarize } from '../application/ras-events';
import { observationError } from '../validation/observation-errors';
import type { ObservationRasService, RasEvent, RasEventInput } from '../interfaces/observation-ras-service';

interface StoredEvent {
  fingerprint: string;
  payload: RasEventInput['payload'];
  row: RasEvent;
}
const demoTask = 'mock-trace-diagnosis-task';
const demoExecution = 'mock-trace-diagnosis-execution';
export function createObservationRasMock({ now = Date.now }: { now?: () => number } = {}): ObservationRasService {
  const byOwner = new Map<string, Map<string, StoredEvent>>();

  function store(context: WorkspaceContext) {
    const key = JSON.stringify([context.projectId, context.workspaceId, context.principalId]);
    let events = byOwner.get(key);
    if (!events) {
      const ts = new Date(now() - 18 * 60_000).toISOString();
      const sample: RasEventInput = {
        taskId: demoTask, deliveryId: 'mock-debug-warning', type: 'anomaly',
        ts, framework: 'mock', anomalyKind: 'MOCK_TOOL_WARNING', severity: 'medium', summary: 'Tool result was unchecked.',
      };
      events = new Map([[JSON.stringify([sample.taskId, sample.deliveryId]), empiricalEvent(sample)]]);
      byOwner.set(key, events);
    }
    return events;
  }

  function empiricalEvent(input: RasEventInput): StoredEvent {
    const row: RasEvent = {
      id: randomUUID(), taskId: input.taskId, deliveryId: input.deliveryId, type: input.type,
      ts: input.ts ?? new Date(now()).toISOString(), framework: input.framework ?? null, platform: input.framework ?? null,
      anomalyKind: input.anomalyKind ?? null, severity: input.severity ?? null, summary: input.summary ?? null,
      actionTypes: input.actionTypes ?? null, payloadJson: JSON.stringify(input.payload ?? null),
    };
    return { fingerprint: serialize(input), row, payload: structuredClone(input.payload) };
  }

  function selected(context: WorkspaceContext, taskIds: readonly string[]) {
    return [...store(context).values()].filter(item => !taskIds.length || taskIds.includes(item.row.taskId))
      .sort((left, right) => right.row.ts.localeCompare(left.row.ts) || left.row.deliveryId.localeCompare(right.row.deliveryId));
  }

  return {
    async recordEvents(context, events) {
      const existing = store(context);
      const incoming = new Map<string, StoredEvent>();
      const ids = events.map(input => {
        const key = JSON.stringify([input.taskId, input.deliveryId]);
        const stored = existing.get(key) ?? incoming.get(key);
        if (stored) {
          if (stored.fingerprint !== serialize(input)) {
            throw observationError('OBSERVATION_RAS_DELIVERY_CONFLICT', 'conflict', 'A delivery ID already belongs to a different event.');
          }
          return stored.row.id;
        }
        const row = empiricalEvent(input);
        incoming.set(key, row);
        return row.row.id;
      });
      for (const [key, row] of incoming) existing.set(key, row);
      return { written: incoming.size, ids };
    },
    async listEvents(context, { taskIds, limit }) {
      const events = selected(context, taskIds).slice(0, limit).map(item => ({ ...item.row }));
      return { events, executionId: taskIds.length === 1 && taskIds[0] === demoTask && events.length ? demoExecution : null };
    },
    async summarizeTasks(context, taskIds) {
      const all = selected(context, taskIds);
      return Object.fromEntries(taskIds.map(id => [id, summarize(all.filter(item => item.row.taskId === id))]));
    },
    async countAnomalies(context, taskIds) {
      const all = selected(context, taskIds);
      return Object.fromEntries(taskIds.map(taskId => {
        const anomalyCount = all.filter(item => item.row.taskId === taskId && item.row.type === 'anomaly').length;
        return [taskId, { anomalyCount, hasFault: anomalyCount > 0 }];
      }));
    },
    async listRecentTraces(context, limit) {
      const rows = selected(context, [demoTask]);
      if (!rows.length || limit < 1) return [];
      const summary = summarize(rows);
      return [{
        taskId: demoTask, executionId: demoExecution, latestTs: rows[0].row.ts, completedAt: rows[0].row.ts,
        anomalyKind: summary.kinds[0] ?? '', severity: summary.maxSeverity, summary: summary.summaries[0] ?? null,
        eventCount: summary.count, traceStatus: summary.recoveryOutcome === 'success' ? 'success' : 'failed', traceStatusReason: 'sample-observed-execution',
        hasFault: summary.hasFault, recoveryStarted: summary.recoveryStarted, recoveryOutcome: summary.recoveryOutcome,
        abortedStream: summary.abortedStream, platform: 'mock', framework: 'mock', agentName: 'Mock Agent',
        clientId: null, hostIp: null, hostName: null, observedIp: null,
      }];
    },
    async deleteTasks(context, taskIds) {
      const events = store(context);
      let ras = 0;
      for (const [key, event] of events) {
        if (!taskIds.includes(event.row.taskId)) continue;
        events.delete(key);
        ras++;
      }
      return { taskIds, deleted: { ras, executions: 0, sessions: 0 } };
    },
  };
}
