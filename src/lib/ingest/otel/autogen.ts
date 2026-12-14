/* eslint-disable @typescript-eslint/no-explicit-any */
import { otelAttrsToObject } from '@/lib/ingest/claude-otel/otlp-json';
import type { OtelTraceEvent } from './types';

const array = (value: any): any[] => Array.isArray(value) ? value : [];
const object = (value: any): boolean => value !== null && typeof value === 'object' && !Array.isArray(value);
const string = (value: any): string | undefined => typeof value === 'string' ? value : undefined;
const count = (value: any): number => {
  const n = typeof value === 'string' || typeof value === 'number' ? Number(value) : 0;
  return Number.isFinite(n) ? Math.max(0, n) : 0;
};
function attributes(value: any): Record<string, any> {
  try { return otelAttrsToObject(value); } catch { return {}; }
}
function milliseconds(value: any): number {
  try {
    const n = Number(BigInt(value ?? 0) / 1000000n);
    return Number.isFinite(n) && n >= 0 && n <= 8640000000000000 ? n : 0;
  } catch { return 0; }
}

export function isAutoGenOtlpSpan(span: any): boolean {
  if (!object(span)) return false;
  const a = attributes(span.attributes);
  return a['agent.insight.framework'] === 'autogen'
    && typeof a['session.id'] === 'string' && !!a['session.id'];
}

export function isAutoGenOtlpTraceBody(body: any): boolean {
  return array(body?.resourceSpans).some(r => object(r)
    && array(r.scopeSpans).some(s => object(s) && array(s.spans).some(isAutoGenOtlpSpan)));
}

export function normalizeAutoGenOtlpTraces(body: any, opts: { receivedAt?: string; authenticatedUser?: string } = {}): OtelTraceEvent[] {
  const events: OtelTraceEvent[] = [];
  opts = opts ?? {};
  for (const resource of array(body?.resourceSpans)) {
    if (!object(resource)) continue;
    for (const scope of array(resource.scopeSpans)) {
      if (!object(scope)) continue;
      for (const span of array(scope.spans)) {
        if (!isAutoGenOtlpSpan(span)) continue;
        const a = attributes(span.attributes);
        const operation = a['gen_ai.operation.name'];
        const semantic = a['agent.insight.span.kind'];
        const kind = semantic === 'workflow' ? 'chain' : semantic === 'agent' ? 'agent'
          : semantic === 'llm' ? 'llm' : operation === 'execute_tool' || a.tool_name ? 'tool' : 'span';
        a['autogen.messages'] = array(span.events).filter(e => object(e) && e.name === 'autogen.message')
          .map(e => ({ data: attributes(e.attributes).data, time: milliseconds(e.timeUnixNano) }));
        const failed = count(span.status?.code) === 2 || span.status?.code === 'STATUS_CODE_ERROR';
        a['agent.insight.status'] = failed
          ? a['error.type'] === 'CancelledError' ? 'cancelled' : 'failed'
          : 'completed';
        if (count(span.droppedEventsCount) > 0) a['autogen.incomplete'] = true;
        if (typeof span.status?.message === 'string') a['error.message'] = span.status.message;
        const start = milliseconds(span.startTimeUnixNano);
        const end = milliseconds(span.endTimeUnixNano);
        const input = count(a['gen_ai.usage.input_tokens']);
        const output = count(a['gen_ai.usage.output_tokens']);
        events.push({ receivedAt: string(opts.receivedAt) || new Date().toISOString(), framework: 'autogen',
          sessionId: a['session.id'], traceId: string(span.traceId), spanId: string(span.spanId), parentSpanId: string(span.parentSpanId),
          name: string(span.name), kind, serviceName: 'autogen', user: string(opts.authenticatedUser),
          authenticatedUser: !!opts.authenticatedUser, model: string(a['gen_ai.request.model']),
          usage: { input_tokens: input, output_tokens: output, total_tokens: count(input + output) },
          startTimeMs: start, latencyMs: Math.max(0, end - start), attributes: a });
      }
    }
  }
  return events;
}
