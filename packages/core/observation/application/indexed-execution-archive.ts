import type { WorkspaceContext } from '../../foundation/common/context/call-context';
import type { ExecutionArchiveService } from '../interfaces/execution-archive-service';
import type { ObservationBrowserService } from '../interfaces/observation-browser-service';
import type { ObservationRasService } from '../interfaces/observation-ras-service';
import type { ObservationService, ObservationSpan } from '../interfaces/trace-service';
import { isJiuwenSpan } from '../adapters/jiuwen-otlp';
import { indexedExecutions, splitIndexedExecution, text } from './indexed-observation';
import { observationError } from '../validation/observation-errors';
import { summarizeRasEvents } from './ras-events';
import { executionReliabilityMarkers } from './execution-reliability-markers';

const missing = () => observationError('EXECUTION_ARCHIVE_NOT_FOUND', 'not-found', 'Execution not found.');

export function createIndexedExecutionArchive(
  observation: Pick<ObservationService, 'getTraceDetail' | 'getTraceSpanPage'>, browser: Pick<ObservationBrowserService, 'listExecutions'>,
  ras?: Pick<ObservationRasService, 'listEvents' | 'countAnomalies'>,
): ExecutionArchiveService {
  async function get(context: WorkspaceContext, id: string) {
    const key = splitIndexedExecution(id);
    if (!key) throw missing();
    const trace = await observation.getTraceDetail(context, key.traceId);
    const row = indexedExecutions(trace).find(item => item.executionId === id);
    if (!row) throw missing();
    const spans = key.spanId ? descendants(trace.spans, key.spanId) : trace.spans;
    return { row, spans };
  }

  function descendants(spans: readonly ObservationSpan[], root: string): ObservationSpan[] {
    const children = new Map<string, ObservationSpan[]>();
    for (const span of spans) {
      const group = children.get(span.parentSpanId ?? '') ?? [];
      group.push(span);
      children.set(span.parentSpanId ?? '', group);
    }
    const result: ObservationSpan[] = [];
    const visited = new Set([root]);
    const stack = [...(children.get(root) ?? [])];
    while (stack.length) {
      const span = stack.pop()!;
      if (visited.has(span.spanId)) continue;
      visited.add(span.spanId);
      result.push(span);
      stack.push(...(children.get(span.spanId) ?? []));
    }
    return result;
  }

  async function reliabilityExecution(context: WorkspaceContext, id: string) {
    const { items: [indexed] } = await browser.listExecutions(context, { executionId: id, limit: 1, fields: 'light' });
    if (indexed?.executionId === id) return indexed;
    const key = splitIndexedExecution(id);
    if (!key?.spanId) throw missing();
    const detail = await observation.getTraceSpanPage(context, key.traceId, { limit: 1, focus: key.spanId });
    const span = detail.spans.find(item => item.spanId === key.spanId);
    if (!span) throw missing();
    const jiuwen = isJiuwenSpan(span);
    const langfuse = span.attributes['langfuse.observation.type'] === 'agent' && span.attributes.kind === 'agent';
    if (!jiuwen && !langfuse) throw missing();
    const child = indexedExecutions(detail).find(item => item.executionId === id);
    if (!child) throw missing();
    const a = span.attributes;
    return jiuwen ? { ...child, taskId: text(a.taskId, a.task_id, a['task.id']) } : child;
  }

  return {
    async list(context, query) {
      const result = await browser.listExecutions({ ...context, workspaceId: context.projectId }, query);
      return { items: result.items };
    },
    async session(context, id) {
      const { spans } = await get({ ...context, workspaceId: context.projectId }, id);
      return {
        executionId: id,
        interactions: spans.flatMap(span => {
          const role = text(span.attributes.role);
          const raw = span.attributes.interaction;
          return role ? [{
            ...(raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {}),
            id: span.spanId, role, content: text(span.attributes.content) ?? '', name: span.name, parentSpanId: span.parentSpanId,
            startTimeUnixNano: span.startTimeUnixNano, endTimeUnixNano: span.endTimeUnixNano,
          }] : [];
        }),
        traceNodes: spans.map(span => ({
          id: span.spanId, kind: text(span.attributes.kind, span.attributes['gen_ai.operation.name']) ?? 'span',
          name: span.name, parentSpanId: span.parentSpanId, startTimeUnixNano: span.startTimeUnixNano,
          endTimeUnixNano: span.endTimeUnixNano, attributes: span.attributes,
        })),
      };
    },
    async reliability(context, id) {
      const workspace = { ...context, workspaceId: context.projectId };
      const row = await reliabilityExecution(workspace, id);
      const events = ras && row.taskId ? (await ras.listEvents(workspace, { taskIds: [row.taskId], limit: 200 })).events : [];
      const evidence = events.map(row => ({ row, payload: JSON.parse(row.payloadJson) }));
      const summary = summarizeRasEvents(evidence);
      const faultSummary = ras && row.taskId ? (await ras.countAnomalies(workspace, [row.taskId]))[row.taskId] : undefined;
      const anomalies = events.filter(event => event.type === 'anomaly');
      const anomalyCount = faultSummary?.anomalyCount ?? anomalies.length;
      const faultDetected = faultSummary?.hasFault ?? anomalies.length > 0;
      const faults = anomalies.map(event => ({
        faultType: event.anomalyKind ?? '-', severity: event.severity ?? '-', firstOccurredAt: event.ts, summary: event.summary,
        timeline: [{ phase: 'detected', eventId: event.id, occurredAt: event.ts }],
      }));
      return {
        executionId: id, lifecycleStatus: row.traceStatus, anomalyStatus: faultDetected ? 'detected' : row.anomaly, anomalyCount,
        faults, markers: executionReliabilityMarkers(evidence), summary: { finalOutcome: row.traceStatus, faultDetected: faultDetected || row.anomaly === 'abnormal',
          mitigationTriggered: summary.recoveryStarted, recovered: summary.recoveryOutcome === 'success' || row.faultRecovered === true },
      };
    },
  };
}
