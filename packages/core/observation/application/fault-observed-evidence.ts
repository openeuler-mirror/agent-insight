import type { WorkspaceContext } from '../../foundation/common/context/call-context';
import { ApplicationError } from '../../foundation/common/errors/runtime';
import type { FaultObservedEvidence } from '../../foundation/fault-injection/fault-injection-service';
import type { ObservedExecution } from '../interfaces/observation-browser-service';
import type { ObservationRasService, RasEvent } from '../interfaces/observation-ras-service';
import type { ObservationService } from '../interfaces/trace-service';
import { indexedExecutionTrace } from './indexed-observation';

type Dependencies = {
  resolveExecution(context: WorkspaceContext, taskId: string): Promise<ObservedExecution | undefined>;
  readTrace: ObservationService['getTraceDetail'];
  listRasEvents: ObservationRasService['listEvents'];
};

const object = (value: unknown) => value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
const text = (value: unknown) => typeof value === 'string' && value.trim() ? value : undefined;
function eventMarker(event: RasEvent) {
  const payload = object(JSON.parse(event.payloadJson));
  const anchor = object(payload.trace_anchor);
  const delivery = object(payload.delivery_anchor);
  const actions = Array.isArray(payload.actions) ? payload.actions.flatMap(item => {
    const action = object(item);
    const type = text(action.type);
    return type ? [{ type, message: text(action.message) }] : [];
  }) : [];
  return { id: event.id, ts: Date.parse(event.ts), source: 'ras', type: event.type, kind: event.anomalyKind ?? event.type,
    label: event.summary ?? event.anomalyKind ?? event.type, severity: event.severity, summary: event.summary,
    messageId: text(anchor.message_id), partId: text(anchor.part_id), callId: text(anchor.call_id), channel: text(anchor.channel),
    actions: actions.length ? actions : (event.actionTypes ?? '').split(',').flatMap(item => item.trim() ? [{ type: item.trim() }] : []),
    deliveryMessageIds: [text(delivery.message_id)].filter(Boolean),
    actionResults: event.type === 'action_result' ? [{ action: text(payload.action) ?? event.actionTypes,
      ok: payload.ok === true, phase: text(payload.phase), message: text(payload.message) }] : [],
  };
}

export async function readFaultObservedEvidence(context: WorkspaceContext, taskId: string, dependencies: Dependencies): Promise<FaultObservedEvidence> {
  const [execution, { events }] = await Promise.all([
    dependencies.resolveExecution(context, taskId), dependencies.listRasEvents(context, { taskIds: [taskId], limit: 200 }),
  ]);
  const rasMarkers = events.map(eventMarker).sort((left, right) => left.ts - right.ts || left.id.localeCompare(right.id));
  if (!execution?.traceId) return { interactions: [], rasMarkers, model: null };

  let trace;
  try { trace = await dependencies.readTrace(context, execution.traceId); }
  catch (error) {
    if (error instanceof ApplicationError && error.definition.code === 'TRACE_NOT_FOUND') {
      return { interactions: [], rasMarkers, model: execution.model ?? null };
    }
    throw error;
  }
  const scoped = execution.spanId ? indexedExecutionTrace(trace, execution.spanId) : trace;
  const interactions = (scoped?.spans ?? []).flatMap(span => {
    const role = text(span.attributes.role);
    const content = text(span.attributes.content);
    return role && content ? [{ role, content: content.slice(0, 16_384), at: BigInt(span.startTimeUnixNano), id: span.spanId }] : [];
  }).sort((a, b) => a.at < b.at ? -1 : a.at > b.at ? 1 : a.id.localeCompare(b.id))
    .slice(0, 128).map(({ role, content }) => ({ role, content }));
  return { interactions, rasMarkers, model: execution.model ?? null };
}
