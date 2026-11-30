import type { ObservationValue } from './trace-service';
import type { ObservedLog, ObservedMetric } from './observation-telemetry-service';
import { observationError } from './observation-errors';

type OtlpObject = Readonly<Record<string, ObservationValue>>;
const invalid = () => observationError('OBSERVATION_TELEMETRY_INVALID', 'invalid-input', 'Provide a valid OTLP JSON envelope.');

function object(value: unknown): OtlpObject {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw invalid();
  return value as OtlpObject;
}
function list(value: unknown): unknown[] {
  if (!Array.isArray(value)) throw invalid();
  return value;
}
function attribute(attributes: unknown, keys: readonly string[]): string | undefined {
  if (attributes === undefined) return;
  for (const input of list(attributes)) {
    const entry = object(input);
    if (typeof entry.key === 'string' && keys.includes(entry.key)) {
      const value = object(entry.value);
      if (typeof value.stringValue === 'string' && value.stringValue.trim()) return value.stringValue;
    }
  }
}
function resourceAttributes(resource: ObservationValue | undefined) {
  return resource === undefined ? undefined : object(resource).attributes;
}
function metricEndpoint(attributes: unknown) {
  const full = attribute(attributes, ['url.full', 'server.url', 'inference.endpoint']);
  if (full) return full;
  const address = attribute(attributes, ['server.address', 'service.instance.id']);
  if (!address || /^https?:\/\//i.test(address) || attributes === undefined) return address;
  const scheme = attribute(attributes, ['url.scheme']) === 'https' ? 'https' : 'http';
  const portAttribute = list(attributes).map(object).find(entry => entry.key === 'server.port');
  const rawPort = portAttribute && object(portAttribute.value);
  const port = rawPort && Number(rawPort.intValue ?? rawPort.stringValue);
  if (port && Number.isSafeInteger(port) && port >= 1 && port <= 65535) {
    return scheme + '://' + (address.includes(':') && !address.startsWith('[') ? '[' + address + ']' : address) + ':' + port;
  }
  return /:\d{1,5}$/.test(address) ? scheme + '://' + address : address;
}

export function parseObservedLogs(input: unknown): ObservedLog[] {
  return list(object(input).resourceLogs).flatMap(resource => {
    const entry = object(resource);
    const attributes = resourceAttributes(entry.resource);
    const framework = attribute(attributes, ['service.name', 'framework']) ?? 'otlp';
    return list(entry.scopeLogs).flatMap(scope => list(object(scope).logRecords).map(log => {
      const payload = object(log);
      return {
        framework,
        sessionId: attribute(payload.attributes, ['session.id', 'session_id', 'conversation.id']) ??
          attribute(attributes, ['session.id', 'session_id', 'conversation.id']),
        payload,
      };
    }));
  });
}

const supportedMetricTypes = ['gauge', 'sum', 'histogram', 'exponentialHistogram', 'summary'] as const;
export function parseObservedMetrics(input: unknown): ObservedMetric[] {
  return list(object(input).resourceMetrics).flatMap(resource => {
    const entry = object(resource);
    const attributes = resourceAttributes(entry.resource);
    const endpoint = metricEndpoint(attributes);
    const model = attribute(attributes, ['model', 'gen_ai.request.model']);
    return list(entry.scopeMetrics).flatMap(scope => list(object(scope).metrics).map(metric => {
      const payload = object(metric);
      const kinds = supportedMetricTypes.filter(kind => kind in payload);
      if (typeof payload.name !== 'string' || !payload.name.trim() || kinds.length !== 1) throw invalid();
      list(object(payload[kinds[0]]).dataPoints);
      return { name: payload.name, kind: kinds[0], endpoint, model, payload };
    }));
  });
}
