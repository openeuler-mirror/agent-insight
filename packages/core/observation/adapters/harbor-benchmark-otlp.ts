import type { ObservationSpan } from '../interfaces/trace-service';
import { declaredOtlpFramework, normalizeCollectorSpanFields } from './collector-otlp-attributes';

type BenchmarkFramework = 'opencode' | 'xiaoo';

function isBenchmarkOtlp(span: ObservationSpan) {
  return span.attributes['agent_insight.source'] === 'otlp' && span.attributes['service.name'] === 'harbor';
}

function isLegacyOpenCodeRoot(span: ObservationSpan) {
  const fields = span.attributes;
  return !span.parentSpanId && isBenchmarkOtlp(span) && typeof fields['atif.schema_version'] === 'string' &&
    [declaredOtlpFramework(fields), fields['gen_ai.agent.name'], fields['agent.name'], span.name].includes('opencode');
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

export function benchmarkTraceTokens(spans: readonly ObservationSpan[], rootSpanId: string | undefined) {
  function count(value: unknown) {
    const n = typeof value === 'number' || (typeof value === 'string' && /^\d+$/.test(value)) ? Number(value) : NaN;
    return Number.isFinite(n) && n >= 0 ? n : undefined;
  }
  function usage(span: ObservationSpan) {
    const fields = span.attributes;
    const input = count(fields['gen_ai.usage.input_tokens']);
    const output = count(fields['gen_ai.usage.output_tokens']);
    return count(fields['gen_ai.usage.total_tokens']) ??
      (input === undefined && output === undefined ? undefined : (input ?? 0) + (output ?? 0));
  }
  const modelTotals = spans.flatMap(span => {
    const tokens = span.attributes['gen_ai.operation.name'] === 'chat' ? usage(span) : undefined;
    return tokens === undefined ? [] : [tokens];
  });
  const root = spans.find(span => span.spanId === rootSpanId);
  return modelTotals.length ? modelTotals.reduce((sum, tokens) => sum + tokens, 0) : root && usage(root);
}
