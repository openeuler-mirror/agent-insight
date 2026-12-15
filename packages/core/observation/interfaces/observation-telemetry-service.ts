import type { WorkspaceContext } from '../../foundation/common/context/call-context';
import type { ObservationValue } from './trace-service';

export type OtlpTelemetryEnvelope = Readonly<Record<string, ObservationValue>>;

export interface ObservedLog {
  readonly framework: string;
  readonly sessionId?: string;
  readonly payload: Readonly<Record<string, ObservationValue>>;
}

export interface ObservedMetric {
  readonly name: string;
  readonly kind: 'gauge' | 'sum' | 'histogram' | 'exponentialHistogram' | 'summary';
  readonly endpoint?: string;
  readonly model?: string;
  readonly payload: Readonly<Record<string, ObservationValue>>;
}

export interface ObservationTelemetryService {
  recordLogs(context: WorkspaceContext, logs: readonly ObservedLog[], envelope: OtlpTelemetryEnvelope): Promise<{
    status: 'accepted'; received: number; sessions: readonly string[];
    frameworks: Readonly<Record<string, { received: number; sessions: readonly string[] }>>;
  }>;
  recordMetrics(context: WorkspaceContext, metrics: readonly ObservedMetric[], envelope: OtlpTelemetryEnvelope): Promise<{
    status: 'accepted'; model?: string; endpoint?: string;
    metrics: { gauges: number; counters: number; histograms: number }; ignored: boolean;
  }>;
}
