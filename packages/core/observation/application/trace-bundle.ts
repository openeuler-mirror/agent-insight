import type { TeamTraceProjection } from '../interfaces/observation-relationships-service';
import type { ObservationSpan } from '../interfaces/trace-service';

export const traceBundleFormat = 'agent-insight.trace-bundle';
export const normalizedTraceBundleVersion = 2;

export function serializeTraceBundle(traceId: string, spans: readonly ObservationSpan[], team?: TeamTraceProjection): Uint8Array {
  return new TextEncoder().encode(JSON.stringify({
    format: traceBundleFormat,
    version: normalizedTraceBundleVersion,
    traceId,
    spans,
    ...(team && { team }),
  }));
}
