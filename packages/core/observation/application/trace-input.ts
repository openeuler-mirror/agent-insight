import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import type { ObservationSpan, ObservationValue, TraceImportResult } from '../trace-service';

type RecordValue = Record<string, unknown>;

function object(value: unknown): RecordValue {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new TypeError('Expected an object');
  return value as RecordValue;
}

function list(value: unknown): unknown[] {
  if (!Array.isArray(value)) throw new TypeError('Expected an array');
  return value;
}

function string(value: unknown): string {
  if (typeof value !== 'string' || !value.trim()) throw new TypeError('Expected a nonempty string');
  return value;
}

function hexId(value: unknown, bytes: number): string {
  const id = string(value).toLowerCase();
  if (id.length !== bytes * 2 || !/^[0-9a-f]+$/.test(id) || /^0+$/.test(id)) throw new TypeError('Invalid span or Trace ID');
  return id;
}

function nanos(value: unknown): string {
  const time = typeof value === 'number' && Number.isSafeInteger(value) ? String(value) : string(value);
  if (!/^\d{1,20}$/.test(time) || BigInt(time) > 18446744073709551615n) throw new TypeError('Invalid Unix nanos');
  return time;
}

function attributes(value: unknown, depth = 0): Record<string, ObservationValue> {
  return Object.fromEntries(list(value ?? []).map((raw) => {
    const pair = object(raw);
    return [string(pair.key), anyValue(pair.value, depth + 1)];
  }));
}

function anyValue(input: unknown, depth: number): ObservationValue {
  if (depth > 32) throw new TypeError('Attribute nesting too deep');
  const value = object(input);
  for (const key of ['stringValue', 'boolValue', 'intValue', 'doubleValue', 'bytesValue']) {
    const item = value[key];
    if (typeof item === 'string' || typeof item === 'boolean' || typeof item === 'number') return item;
  }
  if (value.arrayValue) return list(object(value.arrayValue).values ?? []).map(item => anyValue(item, depth + 1));
  if (value.kvlistValue) return attributes(object(value.kvlistValue).values, depth);
  return null;
}

export function parseOtlp(input: unknown): ObservationSpan[] {
  const spans = list(object(input).resourceSpans).flatMap(resource =>
    list(object(resource).scopeSpans ?? []).flatMap(scope => list(object(scope).spans ?? []).map(raw => {
      const span = object(raw);
      const start = nanos(span.startTimeUnixNano);
      const end = span.endTimeUnixNano === undefined ? undefined : nanos(span.endTimeUnixNano);
      if (end && BigInt(end) < BigInt(start)) throw new TypeError('Invalid span time range');
      const spanId = hexId(span.spanId, 8);
      const parentSpanId = span.parentSpanId ? hexId(span.parentSpanId, 8) : undefined;
      if (parentSpanId === spanId) throw new TypeError('A span cannot parent itself');
      return { traceId: hexId(span.traceId, 16), spanId, parentSpanId, name: string(span.name),
        startTimeUnixNano: start, endTimeUnixNano: end, attributes: attributes(span.attributes) };
    })));
  if (!spans.length) throw new TypeError('Packet contains no spans');
  const uniqueSpans = new Map<string, ObservationSpan>();
  for (const span of spans) {
    const key = span.traceId + span.spanId;
    const existing = uniqueSpans.get(key);
    if (existing && !isDeepStrictEqual(existing, span)) throw new TypeError('Conflicting copies of the same span');
    uniqueSpans.set(key, span);
  }
  return [...uniqueSpans.values()];
}

function idFor(seed: string, key: string, digits: number): string {
  return createHash('sha256').update(JSON.stringify([seed, key])).digest('hex').slice(0, digits);
}

export function parseTraceImport(input: unknown, seed: string): { spans: ObservationSpan[]; summary: TraceImportResult } {
  const value = object(input);
  if (value.format !== 'agent-insight.trace-bundle' || value.version !== 1) throw new TypeError('Invalid Trace bundle version');
  const root = string(value.rootExecutionId);
  const nodes = list(value.executions).map(raw => {
    const node = object(raw);
    const execution = object(node.execution);
    return { id: string(execution.id), node, execution,
      parent: execution.parentExecutionId == null ? undefined : string(execution.parentExecutionId) };
  });
  const parents = new Map(nodes.map(node => [node.id, node.parent]));
  if (parents.size !== nodes.length || !parents.has(root) || parents.get(root)) throw new TypeError('Invalid root Execution');
  const traceId = idFor(seed, root, 32);
  const verified = new Set([root]);
  const spans: ObservationSpan[] = [];
  for (const { id, node, execution, parent } of nodes) {
    const visited = new Set<string>();
    let current: string | undefined = id;
    while (current && !verified.has(current)) {
      if (visited.has(current)) throw new TypeError('Execution tree contains a cycle');
      visited.add(current);
      current = parents.get(current);
    }
    if (!current) throw new TypeError('Execution parent is missing');
    for (const key of visited) verified.add(key);
    const timeMs = Date.parse(string(execution.timestamp));
    if (!Number.isFinite(timeMs) || timeMs < 0) throw new TypeError('Invalid Execution timestamp');
    const start = String(BigInt(timeMs) * 1000000n);
    const spanId = idFor(seed, id, 16);
    spans.push({ traceId, spanId, parentSpanId: parent ? idFor(seed, parent, 16) : undefined,
      name: String(execution.query || execution.agentName || id), startTimeUnixNano: start, attributes: { executionId: id } });
    const session = node.session == null ? {} : object(node.session);
    for (const [index, item] of list(session.interactions ?? []).entries()) {
      const interaction = object(item);
      spans.push({ traceId, spanId: idFor(seed, JSON.stringify([id, index]), 16), parentSpanId: spanId,
        name: String(interaction.name || interaction.role || 'interaction'), startTimeUnixNano: start,
        attributes: { role: String(interaction.role ?? ''), content: typeof interaction.content === 'string' ? interaction.content : '' } });
    }
  }
  return { spans, summary: { rootExecutionId: traceId, executionCount: nodes.length, subagentCount: nodes.length - 1 } };
}
