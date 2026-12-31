/**
 * Defines the contract that routes OTLP export requests to the trace, log, and metric intake.
 *
 * @packageDocumentation
 */
import type { WorkspaceContext } from '../../foundation/common/context/call-context';
import type { ObservationTelemetryService } from './observation-telemetry-service';
import type { AcceptedOtlpTraces, OtlpIntakeMetadata, OtlpWireFormat } from './trace-service';

/**
 * One OTLP export request after the HTTP entry has read its body.
 */
export interface OtlpIngestionRequest extends OtlpIntakeMetadata {
  /** OTLP signal of the body; selects whether traces, logs, or metrics are ingested. */
  readonly signal: 'traces' | 'logs' | 'metrics';
  /** Raw body of the request; may be gzip-compressed. */
  readonly content: Uint8Array;
  /** Media type, compression, and size limit of the body. */
  readonly wire: OtlpWireFormat;
  /** Idempotency key of the trace batch; ignored for logs and metrics. */
  readonly key?: string;
}

/**
 * Routes an OTLP export request to the intake of its signal.
 *
 * @remarks
 * Caller: `apps/server/src/controllers/observation/observation-otlp.ts`, `apps/server/src/controllers/observation/observation-ingest.ts`.
 */
export interface TelemetryIngestionService {
  /**
   * Ingests one OTLP export request according to its signal.
   *
   * @param context - call context; carries the caller identity, the project and workspace scope, and an optional abort signal
   * @param input - the export request with its signal, body, wire properties, and optional idempotency key
   * @returns for `traces` the trace acceptance, or `undefined` for an export without spans; for `logs` and `metrics` the archive acceptance, with `observationEventsAccepted` set when the logs carried context or collaboration events
   * @throws {ApplicationError} TRACE_INVALID_OTLP - a trace body cannot be decoded or a span is invalid
   * @throws {ApplicationError} TRACE_PAYLOAD_TOO_LARGE - a decoded trace body exceeds `input.wire.maxBytes`
   * @throws {ApplicationError} TRACE_RECEIPT_CONFLICT - the key was already used for a trace batch with different content
   * @throws {ApplicationError} OBSERVATION_TRACE_DELETED - the export contains a Trace that has been deleted
   * @throws {ApplicationError} OBSERVATION_TELEMETRY_INVALID - a log or metric body cannot be decoded or parsed
   * @throws {ApplicationError} OBSERVATION_TELEMETRY_TOO_LARGE - a decoded log or metric body exceeds `input.wire.maxBytes`
   * @throws {ApplicationError} OBSERVATION_CLAUDE_CONTEXT_LIMIT - context items of one session exceed the limit of 512
   * @throws {ApplicationError} OBSERVATION_FRAMEWORK_INVALID - a context item of the logs is malformed
   * @throws {ApplicationError} OBSERVATION_RELATIONSHIP_INGEST_INVALID - a collaboration event or session binding of the logs is malformed
   * @throws {ApplicationError} OBSERVATION_RELATIONSHIP_INGEST_UNAVAILABLE - the logs hold collaboration events but no collaboration store is configured
   * @throws {ApplicationError} OBSERVATION_TELEMETRY_STORE_UNAVAILABLE - a log or metric archive could not be written; retryable
   * @throws {ApplicationError} TRACE_INVALID_SPANS - a framework log produces an invalid span
   * @throws {ApplicationError} TRACE_ARTIFACT_UNAVAILABLE - a batch could not be stored
   * @throws {ApplicationError} TRACE_STORAGE_UNAVAILABLE - the transactional store did not commit; retryable
   * @remarks
   * Idempotency: only traces use `input.key`; logs and metrics are keyed by the envelope digest.
   * REST: `POST /v1/projects/{projectId}/observation/otlp/v1/traces`, `POST /v1/projects/{projectId}/observation/otlp/v1/logs`, `POST /v1/projects/{projectId}/observation/otlp/v1/metrics`.
   * @example
   * ```ts
   * import type { TelemetryIngestionService } from './telemetry-ingestion-service';
   * import type { WorkspaceContext } from '../../foundation/common/context/call-context';
   *
   * declare const service: TelemetryIngestionService;
   * declare const context: WorkspaceContext;
   *
   * const accepted = await service.ingestOtlp(context, {
   *   signal: 'metrics',
   *   content: new Uint8Array(64),
   *   wire: { media: 'json', compression: 'identity', maxBytes: 4194304 },
   * });
   * ```
   */
  ingestOtlp(context: WorkspaceContext, input: OtlpIngestionRequest): Promise<
    AcceptedOtlpTraces | undefined |
    (Awaited<ReturnType<ObservationTelemetryService['recordLogs']>> & { readonly observationEventsAccepted?: true }) |
    Awaited<ReturnType<ObservationTelemetryService['recordMetrics']>>
  >;
}
