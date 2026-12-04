import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import type { ObservationSpan } from '../interfaces/trace-service';

const identityKeys = ['agent.insight.event_id', 'codex.execution.id', 'codex.conversation.id', 'codex.turn.id'] as const;
const terminalStates = new Set(['completed', 'interrupted', 'failed']);
const snapshotChanges = new Set([
  'codex.execution.status', 'codex.input.history', 'codex.input.phases', 'otel.status_code', 'tool.outcome',
  'input', 'output', 'input.value', 'output.value',
]);

function laterSnapshot(left: ObservationSpan, right: ObservationSpan) {
  const a = left.attributes;
  const b = right.attributes;
  if (left.startTimeUnixNano !== right.startTimeUnixNano ||
      a['agent.insight.lifecycle'] !== 'execution' || b['agent.insight.lifecycle'] !== 'execution' ||
      a['codex.lifecycle.event_type'] !== 'execution_snapshot' || b['codex.lifecycle.event_type'] !== 'execution_snapshot' ||
      [...new Set([...Object.keys(a), ...Object.keys(b)])].some(key =>
        !snapshotChanges.has(key) && !isDeepStrictEqual(a[key], b[key]))) return;
  const leftState = a['codex.execution.status'];
  const rightState = b['codex.execution.status'];
  if (typeof leftState !== 'string' || typeof rightState !== 'string' ||
      (leftState !== 'in_progress' && !terminalStates.has(leftState)) ||
      (rightState !== 'in_progress' && !terminalStates.has(rightState))) return;
  if (leftState !== rightState) {
    if (leftState === 'in_progress') return right;
    if (rightState === 'in_progress') return left;
    return;
  }
  const leftEnd = BigInt(left.endTimeUnixNano ?? left.startTimeUnixNano);
  const rightEnd = BigInt(right.endTimeUnixNano ?? right.startTimeUnixNano);
  if (leftEnd !== rightEnd) return leftEnd > rightEnd ? left : right;
}

export function reconcileCodexCollectorSpan(left: ObservationSpan, right: ObservationSpan): ObservationSpan | undefined {
  const a = left.attributes;
  const b = right.attributes;
  if (left.name !== right.name || left.parentSpanId !== right.parentSpanId ||
      a['agent.insight.framework'] !== 'codex' || b['agent.insight.framework'] !== 'codex' ||
      typeof a['agent.insight.event_id'] !== 'string' || !a['agent.insight.event_id'] ||
      typeof a['codex.execution.id'] !== 'string' || !a['codex.execution.id'] ||
      identityKeys.some(key => a[key] !== b[key])) return;
  if (left.name === 'agent.codex') return laterSnapshot(left, right);
  if (left.name !== 'llm.codex' || a['codex.content.source'] !== 'rollout' ||
      left.startTimeUnixNano !== left.endTimeUnixNano || right.startTimeUnixNano !== right.endTimeUnixNano ||
      !isDeepStrictEqual(a, b)) return;
  // The rollout logs the same output event through two paths, which can differ by one millisecond.
  const delta = BigInt(left.startTimeUnixNano) - BigInt(right.startTimeUnixNano);
  if (delta >= -1_000_000n && delta <= 1_000_000n) return delta <= 0n ? left : right;
}

export function normalizeCodexCollectorTrace(spans: ObservationSpan[]): ObservationSpan[] {
  if (!spans.some(span => span.attributes['agent.insight.framework'] === 'codex')) return spans;
  const roots = new Map<string, string>();
  const ids = new Set(spans.map(span => span.traceId + span.spanId));
  const hash = (...parts: string[]) => createHash('sha256').update(parts.join('\u001f')).digest('hex');
  for (const span of spans) {
    const execution = span.attributes['codex.execution.id'];
    if (span.name !== 'agent.codex' || span.attributes['agent.insight.framework'] !== 'codex' ||
        span.attributes['codex.lifecycle.event_type'] !== 'execution_snapshot' || typeof execution !== 'string') continue;
    const match = /^(.+):turn:([^:]+)$/.exec(execution);
    if (!match || span.traceId !== hash('codex', execution).slice(0, 32) ||
        span.spanId !== hash('codex-lifecycle', execution).slice(0, 16)) continue;
    // Legacy lifecycle snapshots use a different root ID from the ordinary event stream.
    const oldRoot = span.traceId + hash(match[1], match[2], 'root').slice(0, 16);
    if (!ids.has(oldRoot)) roots.set(oldRoot, span.spanId);
  }
  if (!roots.size && !spans.some(span => span.attributes['agent.insight.framework'] === 'codex' &&
      span.attributes['agent.insight.kind'] === 'subagent')) return spans;
  return spans.map(span => {
    if (span.attributes['agent.insight.framework'] !== 'codex') return span;
    const replacement = span.parentSpanId && roots.get(span.traceId + span.parentSpanId);
    const attributes = span.attributes;
    if (attributes['agent.insight.kind'] !== 'subagent') return replacement ? { ...span, parentSpanId: replacement } : span;
    return { ...span, parentSpanId: replacement || span.parentSpanId, attributes: {
      ...attributes,
      'gen_ai.operation.name': attributes['gen_ai.operation.name'] ?? 'invoke_agent',
      'gen_ai.agent.name': attributes['gen_ai.agent.name'] ?? attributes['codex.agent.name'] ?? span.name,
      ...(typeof attributes['codex.agent.id'] === 'string' && attributes['codex.agent.id']
        ? { subagentSessionId: attributes.subagentSessionId ?? attributes['codex.agent.id'] } : {}),
    } };
  });
}
