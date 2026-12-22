import type { ReliabilityMarker } from '../../api/modules/observation/execution-evidence';
import type { ObservationSpan } from '../../api/modules/observation/observation';
import { indexTraceSpans, spanText, traceDescendants, traceOwningAgent, traceSpanIsUserMessage, traceSpanKind, traceSpanPayload } from './trace-detail';
import { traceModelOutput } from './trace-model-event';

type SpanIndex = ReturnType<typeof indexTraceSpans>;
type SpanRow = SpanIndex['items'][number];
export interface TraceRecoveryScope {
  spanId: string;
  markers: readonly ReliabilityMarker[];
}

function partIds(value: unknown): string[] {
  try {
    const ids: unknown = typeof value === 'string' ? JSON.parse(value) : value;
    return Array.isArray(ids) ? ids.filter((id): id is string => typeof id === 'string') : [];
  } catch {
    return [];
  }
}

function interaction(span: ObservationSpan) {
  const value = span.attributes.interaction;
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

function messageId(span: ObservationSpan) {
  const fields = span.attributes;
  const embedded = interaction(span);
  return spanText(fields['gen_ai.message.id'], fields.messageID, fields.messageId, embedded.messageID, embedded.messageId);
}

function messageText(span: ObservationSpan) {
  const { content, output } = traceSpanPayload(span);
  const value = content ?? output;
  if (typeof value === 'string') return value.trim();
  if (!Array.isArray(value)) return '';
  return value.map(part => {
    if (typeof part === 'string') return part;
    if (!part || typeof part !== 'object' || ('type' in part && part.type !== 'text')) return '';
    return 'text' in part && typeof part.text === 'string' ? part.text : '';
  }).join('').trim();
}

export function markersBySpan(spans: readonly ObservationSpan[], markers: readonly ReliabilityMarker[] = []) {
  const matched = new Map<string, ReliabilityMarker[]>();
  if (!markers.length) return matched;
  const nodes = spans.map(span => {
    const fields = span.attributes;
    const kind = traceSpanKind(span);
    return {
      id: span.spanId, kind, tool: kind === 'tool' || kind === 'task' || kind === 'skill',
      call: spanText(fields['gen_ai.tool.call.id'], fields.toolCallId),
      message: messageId(span),
      parts: [...partIds(fields['agent_insight.message.part_ids']),
        ...(typeof fields['agent_insight.message.part_id'] === 'string' ? [fields['agent_insight.message.part_id']] : [])],
    };
  });
  for (const marker of markers) {
    const anchor = marker.anchor;
    if (!anchor) continue;
    const modelChannel = anchor.channel?.startsWith('llm');
    let nodesWithMarker = nodes.filter(node => {
      if (anchor.spanId) return anchor.spanId === node.id;
      if (modelChannel ? node.kind !== 'model'
        : anchor.channel === 'tool_call' && !node.tool) return false;
      if (anchor.messageId && node.message && anchor.messageId !== node.message) return false;
      if (anchor.callId && !modelChannel) return node.tool && anchor.callId === node.call;
      if (anchor.partId) return node.parts.includes(anchor.partId);
      return !!anchor.messageId && anchor.messageId === node.message &&
        (anchor.channel === 'tool_call' ? node.tool : node.kind === 'model');
    });
    if (!nodesWithMarker.length && !anchor.spanId && modelChannel && anchor.messageId) {
      nodesWithMarker = nodes.filter(node => node.kind === 'model' && node.message === anchor.messageId && !node.parts.length);
    }
    if (nodesWithMarker.length !== 1) continue;
    const [{ id }] = nodesWithMarker;
    const entries = matched.get(id) ?? [];
    entries.push(marker);
    matched.set(id, entries);
  }
  return matched;
}

function placeLegacyModelAnchors(
  base: SpanIndex, owner: string, rows: readonly SpanRow[], markers: readonly ReliabilityMarker[], anchored: Map<string, string>,
) {
  if (!markers.length) return;
  const known = new Set(base.items.map(row => messageId(row.span)).filter(Boolean));
  const reserved = new Set(anchored.values());
  const inferred = new Map<string, SpanRow>();
  const candidates = rows.filter(({ kind, span, start }) => kind === 'model' && start > 0n &&
    !messageId(span) && !reserved.has(span.spanId) && traceOwningAgent(base, span.spanId) === owner &&
    spanText(span.attributes.role, interaction(span).role) === 'assistant' && traceModelOutput(span).data?.content.trim())
    .sort((left, right) => left.start === right.start ? 0 : left.start > right.start ? -1 : 1);
  for (const marker of markers) {
    const anchor = marker.anchor;
    const id = anchor?.messageId;
    const time = Date.parse(marker.occurredAt);
    if (!anchor || !id || known.has(id) || anchor.spanId || !Number.isFinite(time) ||
        (anchor.channel ? !anchor.channel.startsWith('llm') : Boolean(anchor.callId))) continue;
    const at = BigInt(time) * 1_000_000n;
    const previous = inferred.get(id);
    if (previous) {
      if (previous.start <= at) anchored.set(marker.id, previous.span.spanId);
      continue;
    }
    const [latest, tied] = candidates.filter(candidate => candidate.start <= at && !reserved.has(candidate.span.spanId));
    if (!latest || tied?.start === latest.start) continue;
    anchored.set(marker.id, latest.span.spanId);
    inferred.set(id, latest);
    reserved.add(latest.span.spanId);
  }
}

function legacyNotices(marker: ReliabilityMarker) {
  const identifiedActions = new Set(marker.results.flatMap(result => result.deliveryMessageId ? [result.action] : []));
  const entries = [
    ...marker.actions.filter(action => !identifiedActions.has(action.type)),
    ...marker.results.flatMap(result => !result.deliveryMessageId ? [{ type: result.action, message: result.message }] : []),
  ];
  return new Set(entries.flatMap(entry => /notice|steer/i.test(entry.type) && entry.message?.trim() ? [entry.message.trim()] : []));
}

export function projectTraceRecovery(
  base: SpanIndex, scopes: readonly TraceRecoveryScope[], name: (marker: ReliabilityMarker) => string,
  { focusedSpanId, archiveComplete = false }: { focusedSpanId?: string; archiveComplete?: boolean } = {},
) {
  const markers = new Map<string, readonly ReliabilityMarker[]>();
  const appended: ObservationSpan[] = [];
  const folded = new Set<string>();
  const placements = new Map<string, { marker: ReliabilityMarker; root: SpanRow; rows: SpanRow[]; anchorId?: string }>();
  const exact = new Set<string>();
  const orderedScopes = [...scopes].sort((left, right) =>
    (base.rowById.get(right.spanId)?.depth ?? 0) - (base.rowById.get(left.spanId)?.depth ?? 0));
  const branches = orderedScopes.flatMap(scope => {
    const root = base.byId.get(scope.spanId);
    if (!root || !scope.markers.length) return [];
    const rows = [root, ...traceDescendants(base, scope.spanId)];
    const anchored = new Map<string, string>();
    for (const [spanId, related] of markersBySpan(rows.map(row => row.span), scope.markers)) {
      for (const marker of related) {
        anchored.set(marker.id, spanId);
        exact.add(marker.id);
      }
    }
    return [{ scope, root, rows, anchored }];
  });
  for (const { scope, root, rows, anchored } of branches) {
    if (archiveComplete) {
      placeLegacyModelAnchors(base, scope.spanId, rows, scope.markers.filter(marker => !exact.has(marker.id)), anchored);
    }
    for (const marker of scope.markers) {
      const anchorId = anchored.get(marker.id);
      if (!placements.get(marker.id)?.anchorId) placements.set(marker.id, { marker, root, rows, anchorId });
    }
  }
  for (const { marker, root, rows, anchorId } of placements.values()) {
    const spanId = 'ras:' + marker.id;
    const scopeId = root.span.spanId;
    const anchor = anchorId ? base.byId.get(anchorId) : undefined;
    const parent = anchorId && anchorId !== scopeId ? base.rowById.get(anchorId)?.parentId : scopeId;
    const timestamp = Date.parse(marker.occurredAt);
    const earliest = anchor ? anchor.start + 1n : root.start;
    const recordedAt = Number.isFinite(timestamp) ? BigInt(timestamp) * 1_000_000n : earliest;
    const time = String(recordedAt > earliest ? recordedAt : earliest);
    const title = name(marker);
    appended.push({ traceId: root.span.traceId, spanId, parentSpanId: parent ?? scopeId, name: title,
      startTimeUnixNano: time, endTimeUnixNano: time, attributes: { kind: 'ras', content: marker.summary ?? title } });
    markers.set(spanId, [marker]);

    const deliveryIds = new Set(marker.results.flatMap(result => result.deliveryMessageId ?? []));
    const notices = archiveComplete ? legacyNotices(marker) : new Set<string>();
    if (!deliveryIds.size && !notices.size) continue;
    const owner = traceOwningAgent(base, anchorId ?? scopeId);
    const deliveries = rows.filter(row => row.kind === 'message' && !base.children.get(row.span.spanId)?.length &&
      traceOwningAgent(base, row.span.spanId) === owner);
    for (const id of deliveryIds) {
      const delivered = deliveries.filter(row => messageId(row.span) === id);
      if (delivered.length === 1 && delivered[0].span.spanId !== focusedSpanId) folded.add(delivered[0].span.spanId);
    }
    for (const notice of notices) {
      const delivered = deliveries.filter(row => traceSpanIsUserMessage(row.span) && messageText(row.span) === notice);
      if (delivered.length === 1 && !messageId(delivered[0].span) && delivered[0].span.spanId !== focusedSpanId) {
        folded.add(delivered[0].span.spanId);
      }
    }
  }
  if (!appended.length) return { index: base, markers };
  const index = indexTraceSpans([...base.items.flatMap(({ span }) => folded.has(span.spanId) ? [] : [span]), ...appended], base.rootId);
  return { index: { ...index, first: base.first, duration: base.duration }, markers };
}
