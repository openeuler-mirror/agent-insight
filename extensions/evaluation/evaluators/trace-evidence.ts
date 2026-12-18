import type { EvaluationEvidenceReader, EvaluatorInput } from '../../../packages/core/evaluation/interfaces/evaluation-service';
import type { CallContext } from '../../../packages/core/foundation/common/context/call-context';
import type { ObservationSpan } from '../../../packages/core/observation/interfaces/trace-service';

export const traceOperation = (span: ObservationSpan) => span.attributes['gen_ai.operation.name'];

export function asRecord(value: unknown): Readonly<Record<string, unknown>> {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

export function firstText(...values: unknown[]): string | undefined {
  return values.find((value): value is string => typeof value === 'string' && Boolean(value.trim()));
}

export function structuredValue(value: unknown): unknown {
  if (typeof value !== 'string') return value;
  try { return JSON.parse(value); } catch { return value; }
}

export function isModelSpan(span: ObservationSpan) {
  return span.attributes.kind === 'llm' ||
    ['chat', 'completion', 'generate_content', 'text_completion', 'embeddings'].includes(String(traceOperation(span))) ||
    ['assistant', 'subagent'].includes(String(span.attributes.role));
}

export function isToolSpan(span: ObservationSpan) {
  return span.attributes.kind === 'tool' || traceOperation(span) === 'execute_tool' || !!span.attributes['gen_ai.tool.name'];
}

export function isAgentSpan(span: ObservationSpan) {
  return typeof span.attributes.executionId === 'string' || span.attributes.kind === 'agent' ||
    ['invoke_agent', 'create_agent', 'execute_agent'].includes(String(traceOperation(span)));
}

export function toolStatus(span: ObservationSpan): string | undefined {
  const attributes = span.attributes;
  const explicit = firstText(attributes['tool.status'], attributes.executionStatus, attributes.status);
  const status = attributes['otel.status_code'];
  if (status === 'ERROR' || status === 2) return 'error';
  if (status === 'OK' || status === 1) return explicit ?? 'completed';
  return explicit;
}

export function toolIdentity(span: ObservationSpan) {
  const attributes = span.attributes;
  const name = firstText(attributes['gen_ai.tool.name'], attributes.toolName, span.name) ?? 'tool';
  const args = structuredValue(attributes['gen_ai.tool.call.arguments'] ?? attributes.arguments ?? attributes.input);
  const data = asRecord(args);
  const namedSkill = firstText(attributes['gen_ai.skill.name'], attributes['skill.name'], attributes.skillName);
  const prefixedSkill = name.toLowerCase().startsWith('skill.') ? name.slice('skill.'.length) : undefined;
  const loader = ['skill', 'load_skill', 'skill_tool', 'skill_view'].includes(name.toLowerCase());
  const skillName = firstText(namedSkill, prefixedSkill, loader ? firstText(data.skill, data.name, data.skillName, data.skill_name, data.id) : undefined);
  return { name, args, skillName, isSkill: loader || !!namedSkill || !!prefixedSkill };
}

function isSpan(value: unknown): value is ObservationSpan {
  const span = asRecord(value);
  return typeof span.traceId === 'string' && typeof span.spanId === 'string' && typeof span.name === 'string' &&
    typeof span.startTimeUnixNano === 'string' && /^\d+$/u.test(span.startTimeUnixNano) &&
    !!span.attributes && typeof span.attributes === 'object' && !Array.isArray(span.attributes);
}

export async function readPinnedSpans(context: CallContext, input: EvaluatorInput,
  reader: EvaluationEvidenceReader): Promise<readonly ObservationSpan[]> {
  if (!input.trajectory) return [];
  const spans = new Map<string, ObservationSpan>();
  const cursors = new Set<string>();
  let cursor: string | undefined;
  do {
    context.signal?.throwIfAborted();
    const page = await reader.read(context, input.trajectory, cursor);
    for (const item of page.items) {
      if (!isSpan(item) || (input.trajectory.traceId && item.traceId !== input.trajectory.traceId)) continue;
      spans.set(item.spanId, item);
    }
    cursor = page.nextCursor;
    if (cursor !== undefined) {
      if (cursors.has(cursor)) throw new Error('Trace 证据游标重复。');
      cursors.add(cursor);
    }
  } while (cursor !== undefined);
  return [...spans.values()].sort((left, right) => {
    const a = BigInt(left.startTimeUnixNano), b = BigInt(right.startTimeUnixNano);
    return a < b ? -1 : a > b ? 1 : left.spanId.localeCompare(right.spanId);
  });
}

export function traceRoot(spans: readonly ObservationSpan[]) {
  const ids = new Set(spans.map(span => span.spanId));
  return spans.find(span => (!span.parentSpanId || !ids.has(span.parentSpanId)) && isAgentSpan(span)) ??
    spans.find(span => !span.parentSpanId || !ids.has(span.parentSpanId));
}

export function enclosingAgent(span: ObservationSpan, spans: ReadonlyMap<string, ObservationSpan>): ObservationSpan | undefined {
  let parent = span.parentSpanId;
  const visited = new Set([span.spanId]);
  while (parent && !visited.has(parent)) {
    visited.add(parent);
    const ancestor = spans.get(parent);
    if (!ancestor) break;
    if (isAgentSpan(ancestor)) return ancestor;
    parent = ancestor.parentSpanId;
  }
}
