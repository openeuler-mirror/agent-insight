import type {
  ExecutionRecoveryAction, ExecutionRecoveryResult, ExecutionReliabilityAnchor, ExecutionReliabilityMarker,
} from '../interfaces/execution-archive-service';
import type { RasEventWithPayload } from '../interfaces/internal/ras-events';
import { text } from './indexed-observation';

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

function traceAnchor(payload: Record<string, unknown>): ExecutionReliabilityAnchor | undefined {
  const anchor = record(payload.trace_anchor);
  const spanId = text(anchor.span_id);
  const callId = text(anchor.call_id);
  const messageId = text(anchor.message_id);
  const partId = text(anchor.part_id);
  const channel = text(anchor.channel);
  return spanId || callId || messageId || partId ? { spanId, callId, messageId, partId, channel } : undefined;
}

function anchorKey(anchor: ExecutionReliabilityAnchor | undefined) {
  if (anchor?.spanId) return JSON.stringify(['span', anchor.spanId]);
  if (anchor?.callId) return JSON.stringify(['call', anchor.callId]);
  if (anchor?.partId) return JSON.stringify(['part', anchor.messageId, anchor.partId]);
  if (anchor?.messageId) return JSON.stringify(['message', anchor.messageId, anchor.channel]);
}

function recoveryActions(payload: Record<string, unknown>, reported: string | null): ExecutionRecoveryAction[] {
  const actions = Array.isArray(payload.actions) ? payload.actions.flatMap(value => {
    const entry = record(value);
    const type = text(entry.type);
    return type ? [{ type, message: text(entry.message) }] : [];
  }) : [];
  return actions.length ? actions : (reported ?? '').split(',').map(type => type.trim()).filter(Boolean).map(type => ({ type }));
}

export function executionReliabilityMarkers(events: readonly RasEventWithPayload[]): ExecutionReliabilityMarker[] {
  const ordered = [...events].sort((left, right) => Date.parse(left.row.ts) - Date.parse(right.row.ts));
  const resultsByAnchor = new Map<string, ExecutionRecoveryResult[]>();
  const markers: ExecutionReliabilityMarker[] = [];
  for (const { row, payload: value } of ordered) {
    const payload = record(value);
    const anchor = traceAnchor(payload);
    if (row.type === 'anomaly') {
      markers.push({
        id: row.id, kind: text(row.anomalyKind, payload.kind) ?? 'unknown',
        severity: text(row.severity, payload.severity) ?? 'low', summary: text(row.summary, payload.summary),
        occurredAt: row.ts, anchor, actions: recoveryActions(payload, row.actionTypes), results: [],
      });
    } else if (row.type === 'action_result') {
      const key = anchorKey(anchor);
      if (!key) continue;
      const results = resultsByAnchor.get(key) ?? [];
      const phase = payload.phase === 'terminating' || payload.phase === 'failed' ? payload.phase : undefined;
      const delivery = record(payload.delivery_anchor);
      results.push({
        action: text(payload.action, row.actionTypes) ?? 'action', occurredAt: row.ts, phase,
        ok: payload.ok === true && phase !== 'failed', channel: text(payload.channel), error: text(payload.error),
        message: text(payload.message),
        deliveryMessageId: text(delivery.message_id, delivery.messageId, delivery.id),
      });
      resultsByAnchor.set(key, results);
    }
  }
  return markers.map((marker, index) => {
    const key = anchorKey(marker.anchor);
    if (!key) return marker;
    const start = Date.parse(marker.occurredAt);
    const previous = markers.slice(0, index).some(item => anchorKey(item.anchor) === key);
    const following = markers.slice(index + 1).find(item => anchorKey(item.anchor) === key);
    const end = following ? Date.parse(following.occurredAt) : start + 60_000;
    const results = (resultsByAnchor.get(key) ?? []).filter(result => {
      const time = Date.parse(result.occurredAt);
      return time < end && (time >= start || (result.phase !== undefined && !previous && time >= start - 60_000));
    });
    return { ...marker, results };
  });
}
