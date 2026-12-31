/**
 * Defines the contracts for archiving OTLP logs and metrics.
 *
 * @packageDocumentation
 */
import type { WorkspaceContext } from '../../foundation/common/context/call-context';
import type { ObservationValue } from './trace-service';

/**
 * Decoded OTLP export request that logs or metrics were parsed from.
 */
export type OtlpTelemetryEnvelope = Readonly<Record<string, ObservationValue>>;

/**
 * One OTLP log record.
 */
export interface ObservedLog {
  /** Framework that reported the log; `otlp` when the resource attributes name none. */
  readonly framework: string;
  /** Session that the log belongs to. */
  readonly sessionId?: string;
  /** The whole log record. */
  readonly payload: Readonly<Record<string, ObservationValue>>;
}

/**
 * One OTLP metric.
 */
export interface ObservedMetric {
  /** Name of the metric. */
  readonly name: string;
  /** Data point type of the metric; exactly one of the OTLP data point fields is present. */
  readonly kind: 'gauge' | 'sum' | 'histogram' | 'exponentialHistogram' | 'summary';
  /** Inference endpoint that produced the metric. */
  readonly endpoint?: string;
  /** Model that produced the metric. */
  readonly model?: string;
  /** The whole metric object. */
  readonly payload: Readonly<Record<string, ObservationValue>>;
}

/**
 * Archives OTLP logs and metrics as they were reported.
 *
 * @remarks
 * Caller: `packages/core/observation/application/telemetry-ingestion.ts`.
 */
export interface ObservationTelemetryService {
  /**
   * Archives a batch of OTLP logs.
   *
   * @param context - call context; carries the caller identity, the project and workspace scope, and an optional abort signal
   * @param logs - log records parsed from `envelope`
   * @param envelope - decoded export request that the logs were parsed from
   * @returns the acceptance; `received` is the number of logs, `sessions` the distinct session ids, and `frameworks` the counts per framework
   * @throws {ApplicationError} OBSERVATION_TELEMETRY_STORE_UNAVAILABLE - the archive could not be written; retryable
   * @remarks
   * Idempotency: the archive is keyed by the envelope digest, so the same envelope is not stored twice.
   * @example
   * ```ts
   * import type { ObservationTelemetryService } from './observation-telemetry-service';
   * import type { WorkspaceContext } from '../../foundation/common/context/call-context';
   *
   * declare const service: ObservationTelemetryService;
   * declare const context: WorkspaceContext;
   * declare const logs: readonly import('./observation-telemetry-service').ObservedLog[];
   * declare const envelope: import('./observation-telemetry-service').OtlpTelemetryEnvelope;
   *
   * const accepted = await service.recordLogs(context, logs, envelope);
   * console.log(accepted.received);
   * ```
   */
  recordLogs(context: WorkspaceContext, logs: readonly ObservedLog[], envelope: OtlpTelemetryEnvelope): Promise<{
    status: 'accepted'; received: number; sessions: readonly string[];
    frameworks: Readonly<Record<string, { received: number; sessions: readonly string[] }>>;
  }>;
  /**
   * Archives a batch of OTLP metrics.
   *
   * @param context - call context; carries the caller identity, the project and workspace scope, and an optional abort signal
   * @param metrics - metrics parsed from `envelope`
   * @param envelope - decoded export request that the metrics were parsed from
   * @returns the acceptance; `gauges`, `counters`, and `histograms` count the metrics by kind, and `ignored` is `true` when no metric was given
   * @throws {ApplicationError} OBSERVATION_TELEMETRY_STORE_UNAVAILABLE - the archive could not be written; retryable
   * @remarks
   * Idempotency: the archive is keyed by the envelope digest, so the same envelope is not stored twice.
   */
  recordMetrics(context: WorkspaceContext, metrics: readonly ObservedMetric[], envelope: OtlpTelemetryEnvelope): Promise<{
    status: 'accepted'; model?: string; endpoint?: string;
    metrics: { gauges: number; counters: number; histograms: number }; ignored: boolean;
  }>;
}
