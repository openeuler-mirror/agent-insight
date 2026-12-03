import { gunzipSync } from 'node:zlib';
import { Root } from 'protobufjs';
import schema from './application/otlp-schema.json';
import type { OtlpWireFormat } from './trace-service';

type SpanIdentifiers = { traceId?: string; spanId?: string; parentSpanId?: string };
type ExportTraces = {
  resourceSpans?: { scopeSpans?: { spans?: Array<SpanIdentifiers & { links?: SpanIdentifiers[] }> }[] }[];
};
type ExportLogs = {
  resourceLogs?: { scopeLogs?: { logRecords?: SpanIdentifiers[] }[] }[];
};
const metricTypesWithExemplars = ['gauge', 'sum', 'histogram', 'exponentialHistogram'] as const;
type MetricWithExemplars = Partial<Record<(typeof metricTypesWithExemplars)[number], {
  dataPoints?: { exemplars?: SpanIdentifiers[] }[];
}>>;
type ExportMetrics = {
  resourceMetrics?: { scopeMetrics?: { metrics?: MetricWithExemplars[] }[] }[];
};

const root = Root.fromJSON(schema);
const exportRequests = {
  traces: root.lookupType('opentelemetry.proto.collector.trace.v1.ExportTraceServiceRequest'),
  metrics: root.lookupType('opentelemetry.proto.collector.metrics.v1.ExportMetricsServiceRequest'),
  logs: root.lookupType('opentelemetry.proto.collector.logs.v1.ExportLogsServiceRequest'),
};

function normalizeIdentifiers(item: SpanIdentifiers) {
  for (const key of ['traceId', 'spanId', 'parentSpanId'] as const) {
    const id = item[key];
    if (id) item[key] = Buffer.from(id, 'base64').toString('hex');
  }
}

export function decodeOtlpWire(bytes: Uint8Array, signal: keyof typeof exportRequests, format?: OtlpWireFormat): unknown {
  const body = format?.compression === 'gzip' ? gunzipSync(bytes, { maxOutputLength: format.maxBytes }) : bytes;
  if (format?.media !== 'protobuf') return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(body)) as unknown;
  const message = exportRequests[signal];
  const decoded = message.toObject(message.decode(body), {
    bytes: String, longs: String, enums: Number, arrays: true, objects: true, json: true,
  });
  if (signal === 'traces') {
    const packet = decoded as ExportTraces;
    for (const resource of packet.resourceSpans ?? []) for (const scope of resource.scopeSpans ?? []) {
      for (const span of scope.spans ?? []) {
        normalizeIdentifiers(span);
        for (const link of span.links ?? []) normalizeIdentifiers(link);
      }
    }
  } else if (signal === 'logs') {
    const packet = decoded as ExportLogs;
    for (const resource of packet.resourceLogs ?? []) for (const scope of resource.scopeLogs ?? []) {
      for (const record of scope.logRecords ?? []) normalizeIdentifiers(record);
    }
  } else {
    const packet = decoded as ExportMetrics;
    for (const resource of packet.resourceMetrics ?? []) for (const scope of resource.scopeMetrics ?? []) {
      for (const metric of scope.metrics ?? []) for (const kind of metricTypesWithExemplars) {
        for (const point of metric[kind]?.dataPoints ?? []) {
          for (const exemplar of point.exemplars ?? []) normalizeIdentifiers(exemplar);
        }
      }
    }
  }
  return decoded;
}
