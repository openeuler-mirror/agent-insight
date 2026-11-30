import { gunzipSync } from 'node:zlib';
import { Root } from 'protobufjs';
import schema from './application/otlp-schema.json';
import type { OtlpWireFormat } from './trace-service';

type SpanIdentifiers = { traceId: string; spanId: string; parentSpanId?: string };
type ExportTraces = {
  resourceSpans?: { scopeSpans?: { spans?: Array<SpanIdentifiers & { links?: SpanIdentifiers[] }> }[] }[];
};

const root = Root.fromJSON(schema);
const tracesRequest = root.lookupType('opentelemetry.proto.collector.trace.v1.ExportTraceServiceRequest');
const metricsRequest = root.lookupType('opentelemetry.proto.collector.metrics.v1.ExportMetricsServiceRequest');

function hexId(value: string) {
  return Buffer.from(value, 'base64').toString('hex');
}

export function decodeOtlpWire(bytes: Uint8Array, signal: 'traces' | 'metrics' | 'logs', format?: OtlpWireFormat): unknown {
  const body = format?.compression === 'gzip' ? gunzipSync(bytes, { maxOutputLength: format.maxBytes }) : bytes;
  if (format?.media !== 'protobuf') return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(body)) as unknown;
  if (signal === 'logs') throw new TypeError('OTLP logs require JSON.');
  const message = signal === 'traces' ? tracesRequest : metricsRequest;
  const decoded = message.toObject(message.decode(body), { bytes: String, longs: String, enums: String, arrays: true, objects: true });
  if (signal === 'traces') {
    const packet = decoded as ExportTraces;
    for (const resource of packet.resourceSpans ?? []) for (const scope of resource.scopeSpans ?? []) {
      for (const span of scope.spans ?? []) {
        if (span.traceId) span.traceId = hexId(span.traceId);
        if (span.spanId) span.spanId = hexId(span.spanId);
        if (span.parentSpanId) span.parentSpanId = hexId(span.parentSpanId);
        for (const link of span.links ?? []) {
          if (link.traceId) link.traceId = hexId(link.traceId);
          if (link.spanId) link.spanId = hexId(link.spanId);
        }
      }
    }
  }
  return decoded;
}
