import { attachSessionTurns } from './session-turns';
import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { normalizeCodexCollectorTrace, reconcileCodexCollectorSpan } from '../adapters/codex-otlp';
import { normalizeDifyOtlpAttributes } from '../adapters/dify-otlp';
import { normalizeAcTrailOtlpAttributes } from '../adapters/actrail-otlp';
import { normalizeLangfuseSpan } from '../adapters/langfuse-otlp';
import { declaredOtlpFramework, normalizeCollectorOtlpAttributes } from '../adapters/collector-otlp-attributes';
import { normalizeLegacyBenchmarkSpans } from '../adapters/harbor-benchmark-otlp';
import { normalizeJiuwenRoot, normalizeJiuwenSkillLoad, normalizeReportedJiuwenSpan, withoutJiuwenHttpTraces } from '../adapters/jiuwen-otlp';
import type { ObservationSpan, ObservationValue, TraceImportResult } from '../interfaces/trace-service';
import { normalizedTraceBundleVersion, traceBundleFormat } from './trace-bundle';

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

function milliseconds(value: unknown): number | undefined {
  const time = typeof value === 'number' ? value : typeof value === 'string' ? Date.parse(value) : NaN;
  return Number.isSafeInteger(time) && time >= 0 ? time : undefined;
}

function unixNano(time: number): string {
  return String(BigInt(time) * 1000000n);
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

export function decodeOtlpAttributes(input: unknown) {
  return attributes(input);
}

export function decodeOtlpValue(input: unknown) {
  return anyValue(input, 0);
}

function parseSpan(span: RecordValue, name: string, spanAttributes: Readonly<Record<string, ObservationValue>>): ObservationSpan {
  const start = nanos(span.startTimeUnixNano);
  const end = span.endTimeUnixNano === undefined ? undefined : nanos(span.endTimeUnixNano);
  if (end && BigInt(end) < BigInt(start)) throw new TypeError('Invalid span time range');
  const spanId = hexId(span.spanId, 8);
  const parentSpanId = span.parentSpanId === undefined ? undefined : hexId(span.parentSpanId, 8);
  if (parentSpanId === spanId) throw new TypeError('A span cannot parent itself');
  return { traceId: hexId(span.traceId, 16), spanId, parentSpanId, name,
    startTimeUnixNano: start, endTimeUnixNano: end, attributes: spanAttributes };
}

export function parseOtlp(input: unknown, allowEmpty = false): ObservationSpan[] {
  const spans = list(object(input).resourceSpans ?? []).flatMap(resource => {
    const value = object(resource);
    const attributesFromResource = value.resource ? attributes(object(value.resource).attributes) : {};
    const resourceFramework = declaredOtlpFramework(attributesFromResource);
    const metadata = selectedAttributes(attributesFromResource, ['service.name', 'agent_insight.framework', 'agent.framework', 'deployment.environment.name']);
    return list(value.scopeSpans ?? []).flatMap(rawScope => {
      const scope = object(rawScope);
      const scopeName = scope.scope ? object(scope.scope).name : undefined;
      return list(scope.spans ?? []).map(raw => {
        const span = object(raw);
        const name = string(span.name);
        const reported = attributes(span.attributes);
        const values: Record<string, ObservationValue> = { 'agent_insight.source': 'otlp', ...metadata, ...reported };
        const framework = declaredOtlpFramework(reported) ?? resourceFramework;
        normalizeCollectorOtlpAttributes(name, framework, attributesFromResource, reported, values);
        normalizeDifyOtlpAttributes(name, framework, values);
        normalizeAcTrailOtlpAttributes(scopeName, span.traceId, attributesFromResource, values);
        const code = span.status == null ? undefined : object(span.status).code;
        if (code === 2 || code === 'STATUS_CODE_ERROR' || code === 'ERROR') values['otel.status_code'] = 'ERROR';
        return normalizeJiuwenRoot(
          normalizeLangfuseSpan(parseSpan({ ...span, parentSpanId: span.parentSpanId || undefined }, name, values)), attributesFromResource);
      });
    });
  });
  if (!allowEmpty && !spans.length) throw new TypeError('Packet contains no spans');
  const normalized = normalizeCodexCollectorTrace(deduplicateSpans(spans, reconcileCodexCollectorSpan));
  return attachSessionTurns(withoutJiuwenHttpTraces(normalizeLegacyBenchmarkSpans(normalized).map(normalizeReportedJiuwenSpan)));
}

function deduplicateSpans(spans: readonly ObservationSpan[],
  reconcile?: (left: ObservationSpan, right: ObservationSpan) => ObservationSpan | undefined): ObservationSpan[] {
  const uniqueSpans = new Map<string, ObservationSpan>();
  for (const span of spans) {
    const key = span.traceId + span.spanId;
    const existing = uniqueSpans.get(key);
    const selected = existing && !isDeepStrictEqual(existing, span) ? reconcile?.(existing, span) : span;
    if (!selected) throw new TypeError('Conflicting copies of the same span');
    uniqueSpans.set(key, selected);
  }
  return [...uniqueSpans.values()];
}

function idFor(seed: string, key: string, digits: number): string {
  return createHash('sha256').update(JSON.stringify([seed, key])).digest('hex').slice(0, digits);
}

function normalizedValue(input: unknown, depth: number, validateKey?: (key: string) => string): ObservationValue {
  if (depth > 32) throw new TypeError('Attribute nesting too deep');
  if (input === null || typeof input === 'string' || typeof input === 'boolean') return input;
  if (typeof input === 'number' && Number.isFinite(input)) return input;
  if (Array.isArray(input)) return input.map(item => normalizedValue(item, depth + 1, validateKey));
  return normalizedAttributes(input, depth, validateKey);
}

function normalizedAttributes(input: unknown, depth = 0, validateKey?: (key: string) => string): Record<string, ObservationValue> {
  return Object.fromEntries(Object.entries(object(input)).map(([key, value]) =>
    [validateKey ? validateKey(key) : key, normalizedValue(value, depth + 1, validateKey)]));
}

export function parseNormalizedSpans(input: readonly ObservationSpan[]): ObservationSpan[] {
  if (!input.length) throw new TypeError('Packet contains no spans');
  return deduplicateSpans(input.map(raw => {
    const span = object(raw);
    const values = normalizedAttributes(span.attributes, 0, string);
    if (!Object.hasOwn(values, 'agent_insight.source')) values['agent_insight.source'] = 'otlp';
    return parseSpan(span, string(span.name), values);
  }));
}

export function canonicalObservationJson(data: unknown): string {
  return JSON.stringify(data, (_, value: unknown) => value && typeof value === 'object' && !Array.isArray(value)
    ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0))
    : value);
}

function encodeOtlpValue(value: ObservationValue): unknown {
  if (value === null) return {};
  if (typeof value === 'string') return { stringValue: value };
  if (typeof value === 'boolean') return { boolValue: value };
  if (typeof value === 'number') return { doubleValue: value };
  if (Array.isArray(value)) return { arrayValue: { values: value.map(encodeOtlpValue) } };
  return { kvlistValue: { values: Object.entries(value).map(([key, item]) => ({ key, value: encodeOtlpValue(item) })) } };
}

export function serializeOtlpSpans(input: readonly ObservationSpan[]): Uint8Array {
  const spans = input.map(span => ({
    ...span,
    attributes: Object.entries(span.attributes).flatMap(([key, value]) => key === 'agent_insight.source' && value === 'otlp'
      ? [] : [{ key, value: encodeOtlpValue(value) }]),
  }));
  // 保留已上线的归档字节与幂等键，旧实例可继续处理未完成批次。
  return Buffer.from(canonicalObservationJson({ resourceSpans: [{ scopeSpans: [{ spans }] }] }));
}

function selectedAttributes(input: RecordValue, keys: readonly string[]) {
  return Object.fromEntries(keys.flatMap(key => input[key] == null ? [] : [[key, normalizedValue(input[key], 0)]]));
}

function langfuseNodes(traceId: string, seed: string, executionId: string, parentId: string, value: unknown, fallbackTime: number): ObservationSpan[] {
  if (!Array.isArray(value)) return [];
  const nodes = new Map<string, RecordValue>();
  for (const raw of value) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) continue;
    const node = raw as RecordValue;
    if (typeof node.spanId === 'string' && node.spanId) nodes.set(node.spanId, node);
  }
  const id = (spanId: string) => idFor(seed, JSON.stringify([executionId, 'langfuse', spanId]), 16);
  return [...nodes].map(([spanId, node]) => {
    const parent = node.displayParentSpanId ?? node.parentSpanId;
    const start = milliseconds(node.startedAt) ?? fallbackTime;
    const end = milliseconds(node.completedAt);
    const attributes = selectedAttributes(node, ['kind', 'input', 'output', 'status', 'statusMessage', 'model', 'usage', 'dify', 'subagentSessionId', 'toolCallId']);
    if (node.kind === 'agent') attributes['gen_ai.operation.name'] = 'invoke_agent';
    return { traceId, spanId: id(spanId), name: typeof node.name === 'string' ? node.name : spanId,
      parentSpanId: typeof parent === 'string' && parent !== spanId && nodes.has(parent) ? id(parent) : parentId,
      startTimeUnixNano: unixNano(start), endTimeUnixNano: end !== undefined && end >= start ? unixNano(end) : undefined, attributes };
  });
}

function parseNormalizedBundle(bundle: RecordValue, seed: string) {
  const sourceId = hexId(bundle.traceId, 16);
  const traceId = idFor(seed, sourceId, 32);
  const spanIds = new Set<string>();
  const spans = list(bundle.spans).map(value => {
    const raw = object(value);
    if (typeof raw.name !== 'string') throw new TypeError('Expected a span name');
    const span = parseSpan(raw, raw.name, normalizedAttributes(raw.attributes));
    if (span.traceId !== sourceId) throw new TypeError('Bundle spans must belong to the same trace');
    if (spanIds.has(span.spanId)) throw new TypeError('Bundle span IDs must be unique');
    spanIds.add(span.spanId);
    // Older v2 exports stored Jiuwen Skill loads as ordinary tools.
    return { ...(normalizeJiuwenSkillLoad(span) ?? span), traceId };
  });
  if (!spans.length) throw new TypeError('Bundle contains no spans');
  return { spans, summary: { rootExecutionId: traceId, spanCount: spans.length } };
}

export function parseTraceImport(input: unknown, seed: string): { spans: ObservationSpan[]; summary: TraceImportResult } {
  const value = object(input);
  if (value.format !== traceBundleFormat) throw new TypeError('Invalid Trace bundle format');
  if (value.version === normalizedTraceBundleVersion) return parseNormalizedBundle(value, seed);
  if (value.version !== 1) throw new TypeError('Invalid Trace bundle version');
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
    const spanId = idFor(seed, id, 16);
    const session = node.session == null ? {} : object(node.session);
    const end = milliseconds(session.endTime ?? execution.traceCompletedAt ?? execution.trace_completed_at);
    const executionAttributes = selectedAttributes(execution, ['taskId', 'agentSessionId', 'agentName', 'host.name', 'hostname', 'hostName', 'hostIp', 'host.ip', 'device.id', 'deviceId', 'subagentName', 'subagentType', 'framework', 'query', 'finalResult',
      'model', 'tokens', 'inputTokens', 'outputTokens', 'cost', 'latency', 'toolCallCount', 'toolCallErrorCount', 'llmCallCount', 'skills', 'label',
      'executionStatus', 'execution_status', 'traceStatus', 'trace_status']);
    spans.push({ traceId, spanId, parentSpanId: parent ? idFor(seed, parent, 16) : undefined,
      name: String(execution.query || execution.agentName || id), startTimeUnixNano: unixNano(timeMs),
      endTimeUnixNano: end !== undefined && end >= timeMs ? unixNano(end) : undefined,
      attributes: { sourceKind: 'import', ...executionAttributes, taskId: executionAttributes.taskId ?? (typeof session.taskId === 'string' ? session.taskId : id), executionId: id } });
    for (const [index, item] of list(session.interactions ?? []).entries()) {
      const interaction = object(item);
      const start = milliseconds(interaction.timestamp ?? interaction.startedAt) ?? timeMs;
      const end = milliseconds(interaction.completedAt);
      spans.push({ traceId, spanId: idFor(seed, JSON.stringify([id, index]), 16), parentSpanId: spanId,
        name: String(interaction.name || interaction.role || 'interaction'), startTimeUnixNano: unixNano(start),
        endTimeUnixNano: end !== undefined && end >= start ? unixNano(end) : undefined,
        attributes: { role: String(interaction.role ?? ''), content: typeof interaction.content === 'string' ? interaction.content : '',
          interaction: selectedAttributes(interaction, ['content', 'parts', 'tool_calls', 'tool_call_id', 'name', 'model', 'reasoning', 'reasoning_content', 'input', 'output', 'subagent_session_id']) } });
    }
    spans.push(...langfuseNodes(traceId, seed, id, spanId, session.langfuseTraceNodes, timeMs));
  }
  return { spans, summary: { rootExecutionId: traceId, executionCount: nodes.length, subagentCount: nodes.length - 1 } };
}
