import { createHash } from 'node:crypto';
import type { ObservationSpan } from '../interfaces/trace-service';
import { declaredOtlpFramework, normalizeCollectorSpanFields } from './collector-otlp-attributes';

type BenchmarkFramework = 'opencode' | 'xiaoo';
const benchmarkModelKinds = [
  ['gen_ai.operation.name', 'chat'], ['openinference.span.kind', 'llm'], ['gen_ai.span.kind', 'llm'],
] as const;

export function benchmarkModelSpanSql(fields: string) {
  return '(' + benchmarkModelKinds.map(([key, kind]) => `lowerUTF8(JSONExtractString(${fields},'${key}'))='${kind}'`).join(' OR ') + ')';
}

function isBenchmarkOtlp(span: ObservationSpan) {
  return span.attributes['agent_insight.source'] === 'otlp' && span.attributes['service.name'] === 'harbor';
}

function isLegacyOpenCodeRoot(span: ObservationSpan) {
  const fields = span.attributes;
  return !span.parentSpanId && isBenchmarkOtlp(span) && typeof fields['atif.schema_version'] === 'string' &&
    [declaredOtlpFramework(fields), fields['gen_ai.agent.name'], fields['agent.name'], fields['witty.agent.name'], span.name].includes('opencode');
}

function text(value: unknown) {
  return typeof value === 'string' && value.trim() ? value : undefined;
}

export function benchmarkConversationFramework(root: ObservationSpan): BenchmarkFramework | undefined {
  if (root.parentSpanId || !isBenchmarkOtlp(root)) return;
  if (isLegacyOpenCodeRoot(root)) return 'opencode';
  if (declaredOtlpFramework(root.attributes) === 'xiaoo' || root.attributes['witty.agent.name'] === 'xiaoo') return 'xiaoo';
}

function firstUserMessage(value: unknown) {
  let request = value;
  if (typeof request === 'string') {
    try { request = JSON.parse(request); } catch { return; }
  }
  const messages = request && typeof request === 'object' && 'messages' in request ? request.messages : request;
  if (!Array.isArray(messages)) return;
  for (const item of messages as unknown[]) {
    if (!item || typeof item !== 'object' || !('content' in item)) continue;
    const role = text('role' in item ? item.role : undefined) ?? text('type' in item ? item.type : undefined) ?? 'user';
    const content = text(item.content);
    if (content && ['user', 'human'].includes(role.trim().toLowerCase())) return content;
  }
}

export function benchmarkModelPrompt(fields: ObservationSpan['attributes'], framework: BenchmarkFramework) {
  const input = fields['input.value'];
  const plain = text(input);
  return firstUserMessage(input) ?? firstUserMessage(fields['gen_ai.input.messages']) ?? text(fields['gen_ai.prompt']) ??
    (framework === 'xiaoo' && plain && !['[', '{'].includes(plain.trimStart()[0]) ? plain : undefined);
}

function benchmarkPromptFromSpans(root: ObservationSpan, spans: readonly ObservationSpan[], framework: BenchmarkFramework) {
  if (spans.some(span => span.attributes.role === 'user' || span.attributes.trace_kind === 'user')) return;
  if (framework === 'opencode') {
    const original = text(root.attributes['input.value']);
    if (original) return original;
  }
  const calls = spans.filter(span => span.parentSpanId && isBenchmarkOtlp(span) &&
    benchmarkModelKinds.some(([key, kind]) => text(span.attributes[key])?.toLowerCase() === kind));
  calls.sort((a, b) => Number(BigInt(a.startTimeUnixNano) - BigInt(b.startTimeUnixNano)) || a.spanId.localeCompare(b.spanId));
  for (const call of calls) {
    const prompt = benchmarkModelPrompt(call.attributes, framework);
    if (prompt) return prompt;
  }
}

export function benchmarkUserSpan(spans: readonly ObservationSpan[], rootSpanId: string | undefined, indexedPrompt?: string | null) {
  const root = spans.find(span => span.spanId === rootSpanId);
  const framework = root && benchmarkConversationFramework(root);
  if (!root || !framework) return;
  const prompt = indexedPrompt === undefined ? benchmarkPromptFromSpans(root, spans, framework) : indexedPrompt;
  if (!prompt) return;
  return {
    traceId: root.traceId,
    spanId: createHash('sha256').update(`harbor-user:${root.traceId}:${root.spanId}`).digest('hex').slice(0, 16),
    parentSpanId: root.spanId,
    startTimeUnixNano: root.startTimeUnixNano,
    name: 'user',
    attributes: { kind: 'message', role: 'user', content: prompt },
  } satisfies ObservationSpan;
}

export function needsBenchmarkTraceCompatibility(span: ObservationSpan) {
  const fields = span.attributes;
  return isBenchmarkOtlp(span) && fields['gen_ai.operation.name'] == null &&
    (typeof fields['openinference.span.kind'] === 'string' ||
      (fields['witty.agent.name'] === 'xiaoo' && typeof fields['gen_ai.span.kind'] === 'string'));
}

export function normalizeLegacyBenchmarkSpans(spans: readonly ObservationSpan[]): ObservationSpan[] {
  const openCodeTraces = new Set(spans.filter(isLegacyOpenCodeRoot).map(span => span.traceId));
  return spans.map(span => {
    if (!needsBenchmarkTraceCompatibility(span)) return span;
    const fields = span.attributes;
    const declared = declaredOtlpFramework(fields);
    let framework: BenchmarkFramework;
    if (fields['witty.agent.name'] === 'xiaoo' && typeof fields['gen_ai.span.kind'] === 'string' &&
      (!declared || declared === 'xiaoo')) framework = 'xiaoo';
    else if (openCodeTraces.has(span.traceId) && typeof fields['openinference.span.kind'] === 'string' &&
      (!declared || declared === 'opencode')) framework = 'opencode';
    else return span;
    const attributes = { ...fields };
    normalizeCollectorSpanFields(span.name, framework, {}, fields, attributes);
    return attributes['gen_ai.operation.name'] === undefined ? span : { ...span, attributes };
  });
}
