import { createHash } from 'node:crypto';
import { traceRunStatus } from './indexed-observation';
import type { ObservationSpan, ObservationValue } from '../interfaces/trace-service';

const marker = 'agent_insight.session_turn';
const sessionRoot = 'agent_insight.session_root';

function byStart(a: ObservationSpan, b: ObservationSpan) {
  const delta = BigInt(a.startTimeUnixNano) - BigInt(b.startTimeUnixNano);
  return delta < 0n ? -1 : delta > 0n ? 1 : a.spanId.localeCompare(b.spanId);
}

// A collector reports the native invocation, including its children, once. The
// session anchor is shared across receipts, but never owns a turn's token usage.
export function attachSessionTurns(spans: ObservationSpan[]) {
  if (!spans.some(span => span.attributes[marker] === true)) return spans;
  const roots = new Map<string, ObservationSpan>();
  const nodes = spans.map(span => {
    const fields = span.attributes;
    if (fields[marker] !== true || span.parentSpanId || !fields['gen_ai.conversation.id']) return span;
    const rootId = createHash('sha256').update('session-root:' + span.traceId).digest('hex').slice(0, 16);
    const attributes: Record<string, ObservationValue> = { ...fields, kind: 'chain' };
    delete attributes['gen_ai.operation.name'];
    delete attributes.executionId;
    if (fields['openjiuwen.trace.root']) attributes['openjiuwen.trace.root'] = false;
    for (const key of ['openinference.span.kind', 'gen_ai.span.kind', 'agent.insight.kind']) {
      if (attributes[key]) attributes[key] = 'chain';
    }
    if (!roots.has(span.traceId)) {
      const identity = Object.fromEntries(Object.entries(fields).filter(([key]) =>
        ['agent_insight.framework', 'agent_insight.source', 'service.name', 'gen_ai.conversation.id',
          'agent.name', 'agent.id', 'gen_ai.agent.name', 'gen_ai.agent.id', 'openjiuwen.trace.root',
          'traceUser', 'user', 'enduser.id', 'agent.insight.framework'].includes(key) ||
        key.startsWith('openjiuwen.execution.subject.')));
      roots.set(span.traceId, { ...span, spanId: rootId, attributes: {
        ...identity, [sessionRoot]: true, 'gen_ai.operation.name': 'invoke_agent',
      } });
    }
    return { ...span, parentSpanId: rootId, attributes };
  });
  const groups = new Map<string, ObservationSpan[]>();
  for (const span of [...nodes, ...roots.values()]) {
    const group = groups.get(span.traceId) ?? [];
    group.push(span);
    groups.set(span.traceId, group);
  }
  return [...groups.values()].flatMap(group => projectSession(group));
}

// Only the turn boundaries are needed outside the current page. Bodies stay in
// ClickHouse except for the first input and last output from the indexed summary.
export function projectSession(spans: ObservationSpan[], boundaries?: readonly ObservationSpan[]) {
  const root = spans.find(span => !span.parentSpanId && span.attributes[sessionRoot] === true);
  const turns = (boundaries ?? spans).filter(span => span.attributes[marker] === true &&
    (root ? span.parentSpanId === root.spanId : !!boundaries)).sort(byStart);
  if (!turns.length || (!root && !boundaries)) return spans;
  const first = turns[0], last = turns[turns.length - 1];
  let active = 0n, end = 0n;
  const ordinal = new Map<string, number>();
  for (const turn of turns) {
    ordinal.set(turn.spanId, ordinal.size + 1);
    const start = BigInt(turn.startTimeUnixNano);
    const finish = BigInt(turn.endTimeUnixNano ?? turn.startTimeUnixNano);
    const from = start > end ? start : end;
    if (finish > from) active += finish - from;
    if (finish > end) end = finish;
  }
  return spans.map(span => {
    if (span === root) {
      const input = first.attributes.input, output = last.attributes.output;
      const attributes: Record<string, ObservationValue> = { ...span.attributes,
        'agent_insight.active_duration_ms': String(Number(active) / 1e6), 'agent_insight.turn_count': turns.length,
        traceStatus: traceRunStatus(last),
      };
      delete attributes['otel.status_code'];
      delete attributes.executionStatus;
      delete attributes.execution_status;
      delete attributes.input;
      delete attributes.output;
      if (input != null) attributes.input = input;
      if (output != null) attributes.output = output;
      return { ...span, attributes, startTimeUnixNano: first.startTimeUnixNano, endTimeUnixNano: String(end) };
    }
    const index = ordinal.get(span.spanId);
    if (!index || span.name === 'execution.started') return span;
    return { ...span, name: 'turn ' + index };
  });
}
