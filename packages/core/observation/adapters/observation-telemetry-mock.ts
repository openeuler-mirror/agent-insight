import { createHash } from 'node:crypto';
import type { WorkspaceContext } from '../../foundation/common/context/call-context';
import type { ObservationTelemetryService, OtlpTelemetryEnvelope } from '../interfaces/observation-telemetry-service';

function digest(envelope: OtlpTelemetryEnvelope) {
  return createHash('sha256').update(JSON.stringify(envelope)).digest('hex');
}

export function createObservationTelemetryMock(): ObservationTelemetryService {
  type Acknowledgements = {
    logs: Map<string, Awaited<ReturnType<ObservationTelemetryService['recordLogs']>>>;
    metrics: Map<string, Awaited<ReturnType<ObservationTelemetryService['recordMetrics']>>>;
  };
  const owners = new Map<string, Acknowledgements>();

  function scope(context: WorkspaceContext) {
    const key = JSON.stringify([context.projectId, context.workspaceId, context.principalId]);
    let state = owners.get(key);
    if (!state) {
      state = { logs: new Map(), metrics: new Map() };
      owners.set(key, state);
    }
    return state;
  }

  function save<T>(acknowledgements: Map<string, T>, key: string, result: T): T {
    acknowledgements.set(key, result);
    if (acknowledgements.size > 128) {
      const oldest = acknowledgements.keys().next().value;
      if (oldest !== undefined) acknowledgements.delete(oldest);
    }
    return structuredClone(result);
  }

  return {
    async recordLogs(context, logs, envelope) {
      const { logs: state } = scope(context);
      const key = digest(envelope);
      const previous = state.get(key);
      if (previous) return structuredClone(previous);
      const byFramework = new Map<string, { received: number; sessions: Set<string> }>();
      for (const log of logs) {
        const seen = byFramework.get(log.framework) ?? { received: 0, sessions: new Set() };
        seen.received++;
        if (log.sessionId) seen.sessions.add(log.sessionId);
        byFramework.set(log.framework, seen);
      }
      return save(state, key, {
        status: 'accepted', received: logs.length, sessions: [...new Set(logs.flatMap(log => log.sessionId ? [log.sessionId] : []))],
        frameworks: Object.fromEntries([...byFramework].map(([name, row]) => [name, { received: row.received, sessions: [...row.sessions] }])),
      });
    },
    async recordMetrics(context, metrics, envelope) {
      const { metrics: state } = scope(context);
      const key = digest(envelope);
      const previous = state.get(key);
      if (previous) return structuredClone(previous);
      const first = metrics[0];
      return save(state, key, {
        status: 'accepted', model: first?.model, endpoint: first?.endpoint,
        metrics: {
          gauges: metrics.filter(item => item.kind === 'gauge').length,
          counters: metrics.filter(item => item.kind === 'sum').length,
          histograms: metrics.filter(item => item.kind === 'histogram' || item.kind === 'exponentialHistogram').length,
        },
        ignored: metrics.length === 0,
      });
    },
  };
}
