/**
 * Defines the trace intake, evidence, tag, and span contracts of the observation module.
 *
 * @packageDocumentation
 */
import type { CallContext, WorkspaceContext } from '../../foundation/common/context/call-context';
import type { ArtifactRef } from '../../foundation/common/shared-interfaces/artifact-ref';
import type { Page, PageRequest } from '../../foundation/common/shared-interfaces/pagination';
import type { ExecutionArchiveEntry } from './execution-archive-service';
import type { NativeTraceCollaborationService } from './observation-relationships-service';

/**
 * A raw trace batch together with the artifact that stores its bytes.
 */
export interface TraceBatch {
  /** Intake source of the batch; no closed set of values is defined. */
  readonly source: string;
  /** Artifact that holds the stored bytes. */
  readonly batch: ArtifactRef;
}

/**
 * Receipt of an accepted trace batch.
 *
 * @remarks
 * Alias of `TraceBatchReceipt`.
 */
export type Receipt = TraceBatchReceipt;

/**
 * A Trace revision that has been frozen into an artifact.
 */
export interface TraceEvidence {
  /** Trace id of the frozen revision. */
  readonly traceId: string;
  /** Revision that was frozen; 64 hexadecimal characters. */
  readonly revision: string;
  /** Artifact holding the frozen spans as a trace bundle in JSON format. */
  readonly artifact: ArtifactRef;
}

/**
 * Freezes Trace revisions into immutable evidence for later analysis.
 *
 * @remarks
 * Scope: a snapshot is visible only to the principal that created it.
 * State: the snapshot is addressed by `key`; the same key with the same Trace and revision always yields the same evidence.
 * Caller: `apps/server/src/controllers/observation/observation.ts`, `packages/core/evaluation/application/trajectory-native.ts`, `packages/core/diagnosis/application/diagnosis-evidence.ts`.
 */
export interface TraceEvidenceService {
  /**
   * Freezes the current revision of a Trace, or of one sub-agent execution, as evidence.
   *
   * @param context - call context; carries the caller identity, the project and workspace scope, and an optional abort signal
   * @param traceId - target Trace id; 32 lowercase hexadecimal characters
   * @param input - revision that the caller has read; `executionSpanId` narrows the evidence to one sub-agent execution, and `includeTeam` adds the team projection of a team leader execution
   * @param key - idempotency key; 1 to 512 visible ASCII characters
   * @returns the frozen evidence; `artifact` holds a trace bundle in JSON format
   * @throws {ApplicationError} TRACE_INVALID_SNAPSHOT - `traceId`, `revision`, or `key` is malformed, or `includeTeam` is combined with `executionSpanId`
   * @throws {ApplicationError} TRACE_SNAPSHOT_CONFLICT - the key already holds a snapshot of another Trace or revision
   * @throws {ApplicationError} TRACE_REVISION_CHANGED - the Trace is no longer at the requested revision
   * @throws {ApplicationError} TRACE_NOT_FOUND - the Trace does not exist, has been deleted entirely, or `executionSpanId` does not select a sub-agent execution
   * @throws {ApplicationError} TRACE_INDEXING - the Trace has been accepted but is not indexed yet; retryable
   * @throws {ApplicationError} TRACE_INDEX_FAILED - every batch of the Trace failed to index
   * @throws {ApplicationError} TRACE_ANALYTICAL_UNAVAILABLE - the analytical index could not be read, or the Trace has no visible span; retryable
   * @throws {ApplicationError} TRACE_ARTIFACT_UNAVAILABLE - the evidence artifact could not be written
   * @remarks
   * Idempotency: retries reuse the same `key`; a retry with the same Trace and revision returns the stored evidence without reading the Trace again.
   * Cancellation: honors `context.signal` before each storage access.
   * REST: `POST /v1/projects/{projectId}/observation/traces/{traceId}/snapshots`.
   * @example
   * ```ts
   * import type { TraceEvidenceService } from './trace-service';
   * import type { WorkspaceContext } from '../../foundation/common/context/call-context';
   *
   * declare const service: TraceEvidenceService;
   * declare const context: WorkspaceContext;
   * declare const traceId: string;
   * declare const revision: string;
   *
   * const evidence = await service.freeze(context, traceId, { revision }, 'evaluation-run-1');
   * console.log(evidence.artifact.id);
   * ```
   */
  freeze(context: WorkspaceContext, traceId: string, input: { readonly revision: string; readonly executionSpanId?: string; readonly includeTeam?: boolean }, key: string): Promise<TraceEvidence>;
}

/**
 * Lifecycle state of a Trace.
 *
 * @remarks
 * `running`: the run is still in progress or the root span has not ended.
 * `success`: the run completed without an error.
 * `failed`: the run ended with an error.
 * `interrupted`: a framework reported the run as interrupted.
 * `timed_out`: a framework reported the run as timed out.
 */
export type TraceStatus = 'running' | 'success' | 'failed' | 'interrupted' | 'timed_out';

/**
 * Summary of a Trace without its spans.
 */
export interface TraceSummary {
  /** Trace id. */
  readonly id: string;
  /** Revision of the visible batches as 64 hexadecimal characters; changes when batches are added or spans are deleted. */
  readonly revision: string;
  /** Number of spans included in the summary. */
  readonly spanCount: number;
  /** Lifecycle state of the Trace. */
  readonly status: TraceStatus;
  /** Start time of the earliest span as an ISO 8601 UTC string; the Unix epoch when the Trace has no span. */
  readonly timestamp: string;
  /** Agent name; present only for details scoped to one execution. */
  readonly agentName?: string;
}

/**
 * Name of one span shown in an interaction list.
 */
export interface InteractionSummary {
  /** Span id. */
  readonly id: string;
  /** Span name. */
  readonly name: string;
}

/**
 * Whole content of a Trace as returned at once.
 *
 * @remarks
 * Span paging for large Traces is available through `ObservationService.getTraceSpanPage`.
 */
export interface TraceDetail {
  /** Summary of the Trace. */
  readonly trace: TraceSummary;
  /** Visible root span; present once at least one span is visible. */
  readonly rootSpanId?: string;
  /** All visible spans; `nextCursor` is never set. */
  readonly interactions: Page<InteractionSummary>;
}

/**
 * Alias of `ObservationService`.
 */
export type TraceService = ObservationService;

interface LegacyTraceImportResult {
  readonly rootExecutionId: string;
  readonly executionCount: number;
  readonly subagentCount: number;
  readonly spanCount?: never;
}

interface SpanTraceImportResult {
  readonly rootExecutionId: string;
  readonly spanCount: number;
  readonly executionCount?: never;
  readonly subagentCount?: never;
}

/**
 * Result of importing a trace bundle file.
 *
 * @remarks
 * The member with `spanCount` is returned for `version: 2` files, which hold spans.
 * The member with `executionCount` and `subagentCount` is returned for `version: 1` files, which hold an execution tree.
 * `rootExecutionId` is the id of the imported Trace; it is derived from the file content and differs from the source Trace id.
 */
export type TraceImportResult = LegacyTraceImportResult | SpanTraceImportResult;

/**
 * 文件导入与采集器上报分别受理。输入为导出文件的原始 JSON 字节。
 *
 * @remarks
 * Caller: `apps/server/src/controllers/observation/observation.ts`.
 */
export interface TraceTransferService {
  /**
   * Imports a trace bundle file and waits until it is indexed.
   *
   * @param context - call context; carries the caller identity, the project and workspace scope, and an optional abort signal
   * @param content - raw JSON bytes of a trace bundle, either `version: 1` or `version: 2`
   * @returns the import result; the promise resolves only once the batch is indexed
   * @throws {ApplicationError} TRACE_INVALID_FORMAT - the content is not a supported trace bundle or holds invalid spans
   * @throws {ApplicationError} OBSERVATION_TRACE_DELETED - a Trace in the file has been deleted and cannot be imported again
   * @throws {ApplicationError} TRACE_INDEX_FAILED - indexing of the imported batch ended in failure
   * @throws {ApplicationError} TRACE_IMPORT_PENDING - the batch is still not indexed after 6 seconds; retryable
   * @throws {ApplicationError} TRACE_ARTIFACT_UNAVAILABLE - the file could not be stored
   * @throws {ApplicationError} TRACE_STORAGE_UNAVAILABLE - the transactional store did not commit; retryable
   * @remarks
   * Idempotency: no key is needed; the receipt key is the content digest, so importing the same file again continues to poll the existing receipt.
   * Cancellation: honors `context.signal` while waiting for indexing.
   * REST: `POST /v1/projects/{projectId}/observation/traces/imports`.
   * @example
   * ```ts
   * import type { TraceTransferService } from './trace-service';
   * import type { WorkspaceContext } from '../../foundation/common/context/call-context';
   *
   * declare const service: TraceTransferService;
   * declare const context: WorkspaceContext;
   * declare const file: Uint8Array;
   *
   * const result = await service.importTrace(context, file);
   * console.log(result.rootExecutionId);
   * ```
   */
  importTrace(context: WorkspaceContext, content: Uint8Array): Promise<TraceImportResult>;
  /**
   * Exports a Trace as a trace bundle file.
   *
   * @param context - call context; carries the caller identity, the project and workspace scope, and an optional abort signal
   * @param traceId - target Trace id; 32 lowercase hexadecimal characters
   * @returns UTF-8 JSON bytes of a `version: 2` trace bundle, which `importTrace` accepts again
   * @throws {ApplicationError} TRACE_NOT_FOUND - the Trace does not exist or has been deleted entirely
   * @throws {ApplicationError} TRACE_INDEXING - the Trace has been accepted but is not indexed yet; retryable
   * @throws {ApplicationError} TRACE_INDEX_FAILED - every batch of the Trace failed to index
   * @throws {ApplicationError} TRACE_EXPORT_UNAVAILABLE - the Trace has no span that can be exported; retryable
   * @throws {ApplicationError} TRACE_ANALYTICAL_UNAVAILABLE - the analytical index could not be read; retryable
   * @throws {ApplicationError} TRACE_STORAGE_UNAVAILABLE - the transactional store did not commit; retryable
   * @remarks
   * REST: `GET /v1/projects/{projectId}/observation/traces/{traceId}/export`.
   */
  exportTrace(context: WorkspaceContext, traceId: string): Promise<Uint8Array>;
}

/**
 * Receipt that tracks one accepted batch through indexing.
 *
 * @remarks
 * `state` is `accepted` while the batch waits for indexing or a retry is pending, `indexed` once indexing succeeded, and `failed` when indexing hit an error that cannot be retried.
 */
export interface TraceBatchReceipt {
  /** UUID assigned by the server. */
  readonly receiptId: string;
  /** Indexing state of the batch. */
  readonly state: 'accepted' | 'indexed' | 'failed';
  /** SHA-256 of the stored batch bytes as 64 hexadecimal characters. */
  readonly sha256: string;
  /** Error reference of the indexing failure; present only when `state` is `failed`. */
  readonly errorId?: string;
}

/**
 * Trace summary as listed by the observation browser.
 */
export interface ObservationTraceSummary extends TraceSummary {
  /** Trace id; equals `id`. */
  readonly traceId: string;
  /** Start time as an ISO 8601 UTC string; equals `timestamp`. */
  readonly startedAt: string;
  /** Name of the visible root span; the Trace id when no root span is visible. */
  readonly name: string;
  /** Duration in milliseconds; `null` when latency applies but cannot be computed, absent when it does not apply. */
  readonly latencyMs?: number | null;
}

/**
 * Trace detail with all visible spans.
 */
export interface ObservationTraceDetail extends ObservationTraceSummary, TraceDetail {
  /** Visible spans of the Trace. */
  readonly spans: readonly ObservationSpan[];
  /** Synthesized user-message span of a benchmark Trace; present only when no reported span carries the user role. */
  readonly displayUserSpan?: ObservationSpan;
  /** Present and `true` while at least one batch is neither indexed nor failed. */
  readonly indexing?: boolean;
  /** Intake source kind of the Trace; the main implementation does not set it at present. */
  readonly sourceKind?: string;
}

/**
 * Window of spans to read from a Trace.
 */
export interface TraceSpanPageQuery {
  /** Number of spans per page; an integer from 1 to 100. */
  readonly limit: number;
  /** `nextSpanCursor` of the previous page; absent on the first page. */
  readonly cursor?: string;
  /** Span id of 16 hexadecimal characters whose ancestors are added to the first page. */
  readonly focus?: string;
}

/**
 * One page of spans of a Trace.
 */
export interface ObservationTraceSpanPage extends ObservationTraceDetail {
  /** Cursor of the next page; absent when this is the last page. */
  readonly nextSpanCursor?: string;
  /** Token total of the whole Trace taken from the index summary; absent when no summary exists. */
  readonly summaryTokens?: number;
}

/**
 * Read-only presentation. traceRevision remains the archive identity for all actions.
 *
 * @remarks
 * `state` is the discriminant: `native` presents the merged spans of the team run, `history` falls back to the recorded history of the leader Trace, and `pending`, `conflict`, and `unavailable` say why no merged view is presented; `reason` refines a fallback.
 */
export type TeamTraceView = {
  /** Identifier of the requested Trace. */
  readonly traceId: string;
  /** Archive identity of the requested Trace; use it for every action on the Trace. */
  readonly traceRevision: string;
} & ({
  /** Always `native`. */
  readonly state: 'native';
  /** Identifier of the native member Trace that was merged into the view. */
  readonly sourceTraceId: string;
  /** Digest of the merged view; it changes when the history or the native member changes. */
  readonly revision: string;
  /** Merged spans of the team run. */
  readonly spans: readonly ObservationSpan[];
} | {
  /** Why the merged view is not presented. */
  readonly state: 'history' | 'pending' | 'conflict' | 'unavailable';
  /** `limit` when the run is too large to merge, `multiple` when several native executions match, and `mismatch` when the native execution does not match the history. */
  readonly reason?: 'limit' | 'multiple' | 'mismatch';
});

/**
 * Wire properties of an OTLP export request.
 */
export interface OtlpWireFormat {
  /** `json` for `application/json`; `protobuf` for `application/x-protobuf` or `application/protobuf`. */
  readonly media: 'json' | 'protobuf';
  /** `identity` for an uncompressed body; `gzip` for a gzip-compressed body. */
  readonly compression: 'identity' | 'gzip';
  /** Upper bound in bytes for the decoded body; the HTTP entry passes the configured request body limit, 32 MiB by default. */
  readonly maxBytes: number;
}

/**
 * Acceptance of an OTLP trace export that contained spans.
 */
export interface AcceptedOtlpTraces {
  /** Receipt of the stored batch. */
  readonly receipt: TraceBatchReceipt;
  /** Number of spans decoded from the export. */
  readonly spanCount: number;
  /** Distinct Trace ids found in the export. */
  readonly traceIds: readonly string[];
}

/**
 * Observations made at the HTTP entry that are stored with the batch.
 */
export interface OtlpIntakeMetadata {
  /** Public IP of the sender; absent for private or reserved addresses. */
  readonly observedIp?: string;
  /** Username of the personal capture key that authenticated the request. */
  readonly captureUsername?: string;
}

/**
 * Accepts OTLP trace exports without rejecting empty ones.
 *
 * @remarks
 * Caller: `packages/core/observation/application/telemetry-ingestion.ts`, `packages/core/observation/adapters/langfuse-trace-intake.ts`, `packages/core/evaluation/adapters/evaluator-trace.ts`.
 */
export interface OtlpTraceIntake {
  /**
   * Accepts an OTLP trace export as a batch and returns its receipt.
   *
   * @param context - call context; carries the caller identity, the project and workspace scope, and an optional abort signal
   * @param content - raw OTLP body; either JSON or protobuf, optionally gzip-compressed
   * @param key - idempotency key; the content digest when absent
   * @param wire - media type, compression, and size limit of the body; the body is read as uncompressed JSON when absent
   * @param metadata - observations stored with the batch
   * @returns the receipt with span statistics, or `undefined` when the export decodes to no span
   * @throws {ApplicationError} TRACE_INVALID_OTLP - the body cannot be decoded or a span is invalid
   * @throws {ApplicationError} TRACE_PAYLOAD_TOO_LARGE - the decoded body exceeds `wire.maxBytes`
   * @throws {ApplicationError} TRACE_RECEIPT_CONFLICT - the key was already used for a batch with different content
   * @throws {ApplicationError} OBSERVATION_TRACE_DELETED - the export contains a Trace that has been deleted
   * @throws {ApplicationError} TRACE_ARTIFACT_UNAVAILABLE - the batch could not be stored
   * @throws {ApplicationError} TRACE_STORAGE_UNAVAILABLE - the transactional store did not commit; retryable
   * @remarks
   * Idempotency: the same `key` with the same bytes returns the existing receipt in any state.
   * REST: `POST /v1/projects/{projectId}/observation/otlp/v1/traces`, `POST /v1/projects/{projectId}/observation/langfuse/api/public/otel/v1/traces`.
   */
  acceptOtlpExport(context: WorkspaceContext, content: Uint8Array, key?: string, wire?: OtlpWireFormat,
    metadata?: OtlpIntakeMetadata): Promise<AcceptedOtlpTraces | undefined>;
}

/**
 * Accepts spans that a framework adapter has already normalized.
 *
 * @remarks
 * Caller: `packages/core/observation/application/telemetry-ingestion.ts`, `packages/core/observation/application/stored-framework-intake.ts`, `packages/core/evaluation/adapters/evaluator-trace.ts`.
 */
export interface NormalizedTraceIntake {
  /**
   * Accepts normalized spans as one batch.
   *
   * @param context - call context; carries the caller identity, the project and workspace scope, and an optional abort signal
   * @param spans - normalized spans; at least one
   * @param namespace - prefix of the derived receipt key that keeps batches of different adapters apart
   * @param metadata - observations stored with the batch
   * @returns the receipt of the batch; its state is `accepted` when the batch is new
   * @throws {ApplicationError} TRACE_INVALID_SPANS - `spans` is empty, a span is invalid, or two spans with the same id differ
   * @throws {ApplicationError} OBSERVATION_TRACE_DELETED - the batch contains a Trace that has been deleted
   * @throws {ApplicationError} TRACE_ARTIFACT_UNAVAILABLE - the batch could not be stored
   * @throws {ApplicationError} TRACE_STORAGE_UNAVAILABLE - the transactional store did not commit; retryable
   * @remarks
   * Idempotency: no key is needed; the receipt key is derived from `namespace` and the content digest, so the same input is stored once.
   * REST: `POST /v1/projects/{projectId}/observation/logs`.
   */
  acceptSpans(context: WorkspaceContext, spans: readonly ObservationSpan[], namespace?: string,
    metadata?: OtlpIntakeMetadata): Promise<TraceBatchReceipt>;
}

/**
 * Accepts trace batches and reads indexed Traces.
 *
 * @remarks
 * Scope: calls are limited to the project and workspace carried by `context`; reads return only batches reported by the caller, except for project admins.
 * State: a batch is addressed by its receipt id and a Trace by its Trace id; indexing proceeds after acceptance.
 * Caller: `apps/server/src/controllers/observation/observation.ts`, `packages/core/evaluation/adapters/device-execution.ts`, `packages/core/coding-demo/application/device-runs.ts`.
 */
export interface ObservationService extends TraceTransferService, TraceEvidenceService, NativeTraceCollaborationService {
  /**
   * Returns a frozen snapshot that matches an artifact.
   *
   * @param context - call context; carries the caller identity, the project and workspace scope, and an optional abort signal
   * @param traceId - Trace id to match; any Trace when absent
   * @param artifact - artifact id, revision, and digest that the snapshot must match
   * @returns the stored evidence with the full artifact reference
   * @throws {ApplicationError} TRACE_SNAPSHOT_NOT_FOUND - no snapshot of the caller matches the artifact id, or its revision or digest differs
   * @remarks
   * Scope: only snapshots created by the caller are returned.
   */
  getFrozenSnapshot(context: WorkspaceContext, traceId: string | undefined, artifact: Pick<ArtifactRef, 'id' | 'revision' | 'digest'>): Promise<TraceEvidence>;
  /**
   * Accepts an OTLP trace export that must contain at least one span.
   *
   * @param context - call context; carries the caller identity, the project and workspace scope, and an optional abort signal
   * @param content - raw OTLP body; either JSON or protobuf, optionally gzip-compressed
   * @param key - idempotency key; the content digest when absent
   * @param wire - media type, compression, and size limit of the body; the body is read as uncompressed JSON when absent
   * @param metadata - observations stored with the batch
   * @returns the receipt of the stored batch; its state is `accepted` when the batch is new
   * @throws {ApplicationError} TRACE_INVALID_OTLP - the body cannot be decoded, a span is invalid, or the export holds no span
   * @throws {ApplicationError} TRACE_PAYLOAD_TOO_LARGE - the decoded body exceeds `wire.maxBytes`
   * @throws {ApplicationError} TRACE_RECEIPT_CONFLICT - the key was already used for a batch with different content
   * @throws {ApplicationError} OBSERVATION_TRACE_DELETED - the export contains a Trace that has been deleted
   * @throws {ApplicationError} TRACE_ARTIFACT_UNAVAILABLE - the batch could not be stored
   * @throws {ApplicationError} TRACE_STORAGE_UNAVAILABLE - the transactional store did not commit; retryable
   * @remarks
   * Idempotency: the same `key` with the same bytes returns the existing receipt in any state.
   * REST: `POST /v1/projects/{projectId}/observation/traces`.
   * @example
   * ```ts
   * import type { ObservationService } from './trace-service';
   * import type { WorkspaceContext } from '../../foundation/common/context/call-context';
   *
   * declare const service: ObservationService;
   * declare const context: WorkspaceContext;
   * declare const body: Uint8Array;
   *
   * const receipt = await service.acceptOtlp(context, body, 'client-retry-1');
   * console.log(receipt.state);
   * ```
   */
  acceptOtlp(context: WorkspaceContext, content: Uint8Array, key?: string, wire?: OtlpWireFormat,
    metadata?: OtlpIntakeMetadata): Promise<TraceBatchReceipt>;
  /**
   * Returns the receipt of one batch.
   *
   * @param context - call context; carries the caller identity, the project and workspace scope, and an optional abort signal
   * @param id - receipt id; a UUID
   * @returns the receipt with its current indexing state
   * @throws {ApplicationError} TRACE_RECEIPT_NOT_FOUND - no batch with this receipt id is visible to the caller
   * @remarks
   * REST: `GET /v1/projects/{projectId}/observation/trace-batches/{receiptId}`.
   */
  getReceipt(context: WorkspaceContext, id: string): Promise<TraceBatchReceipt>;
  /**
   * Returns the bytes of one batch exactly as they were accepted.
   *
   * @param context - call context; carries the caller identity, the project and workspace scope, and an optional abort signal
   * @param id - receipt id; a UUID
   * @returns the stored bytes; the original OTLP body, the normalized OTLP JSON, or the imported file
   * @throws {ApplicationError} TRACE_RECEIPT_NOT_FOUND - no batch with this receipt id is visible to the caller
   * @throws {ApplicationError} OBSERVATION_TRACE_DELETED - a Trace of the batch has been deleted
   * @throws {ApplicationError} TRACE_ARTIFACT_UNAVAILABLE - the batch artifact could not be read
   * @throws {ApplicationError} TRACE_ARTIFACT_DAMAGED - the stored bytes no longer match their digest
   * @remarks
   * REST: `GET /v1/projects/{projectId}/observation/trace-batches/{receiptId}/raw`.
   */
  getRaw(context: WorkspaceContext, id: string): Promise<Uint8Array>;
  /**
   * Returns a Trace with all visible spans.
   *
   * @param context - call context; carries the caller identity, the project and workspace scope, and an optional abort signal
   * @param id - Trace id; 32 lowercase hexadecimal characters
   * @param executionSpanId - span id of one sub-agent execution; the detail then covers that execution only
   * @returns the detail; `indexing` is `true` while indexing is still in progress
   * @throws {ApplicationError} TRACE_NOT_FOUND - the Trace does not exist, has been deleted entirely, or `executionSpanId` does not select a sub-agent execution
   * @throws {ApplicationError} TRACE_INDEXING - the Trace has been accepted but is not indexed yet; retryable
   * @throws {ApplicationError} TRACE_INDEX_FAILED - every batch of the Trace failed to index
   * @throws {ApplicationError} TRACE_ANALYTICAL_UNAVAILABLE - the analytical index could not be read; retryable
   * @throws {ApplicationError} TRACE_STORAGE_UNAVAILABLE - the transactional store did not commit; retryable
   * @remarks
   * REST: `GET /v1/projects/{projectId}/observation/traces/{traceId}`.
   * @example
   * ```ts
   * import type { ObservationService } from './trace-service';
   * import type { WorkspaceContext } from '../../foundation/common/context/call-context';
   *
   * declare const service: ObservationService;
   * declare const context: WorkspaceContext;
   * declare const traceId: string;
   *
   * const detail = await service.getTraceDetail(context, traceId);
   * console.log(detail.trace.status, detail.spans.length);
   * ```
   */
  getTraceDetail(context: WorkspaceContext, id: string, executionSpanId?: string): Promise<ObservationTraceDetail>;
  /**
   * Reads one page of spans of a Trace.
   *
   * @param context - call context; carries the caller identity, the project and workspace scope, and an optional abort signal
   * @param id - Trace id; 32 lowercase hexadecimal characters
   * @param page - page size, cursor of the previous page, and an optional span to focus on
   * @returns the page; `spans` holds at most `page.limit` spans plus the ancestors of `page.focus`
   * @throws {ApplicationError} TRACE_NOT_FOUND - the Trace does not exist or has been deleted entirely
   * @throws {ApplicationError} TRACE_INDEXING - the Trace has been accepted but is not indexed yet; retryable
   * @throws {ApplicationError} TRACE_INDEX_FAILED - every batch of the Trace failed to index
   * @throws {ApplicationError} TRACE_INVALID_PAGE - `page.cursor` is malformed or belongs to another Trace
   * @throws {ApplicationError} TRACE_SPAN_PAGE_STALE - the Trace revision changed since the cursor was issued; retryable
   * @throws {ApplicationError} TRACE_PROJECTION_INPUT_INVALID - `page.limit` is not an integer from 1 to 100, or `page.focus` is not a 16-digit hexadecimal span id
   * @throws {ApplicationError} TRACE_ANALYTICAL_UNAVAILABLE - the analytical index could not be read; retryable
   * @remarks
   * REST: `GET /v1/projects/{projectId}/observation/traces/{traceId}?spanLimit=&spanCursor=&spanId=`.
   */
  getTraceSpanPage(context: WorkspaceContext, id: string, page: TraceSpanPageQuery): Promise<ObservationTraceSpanPage>;
  /**
   * Reads the team run that a team leader Trace belongs to, without freezing evidence.
   *
   * @param context - call context; carries the caller identity, the project and workspace scope, and an optional abort signal
   * @param id - Trace id of the team leader
   * @returns the merged view when it can be built, or the reason why the recorded history is shown instead
   * @remarks
   * The call waits at most 10 seconds for the native member executions; a timeout yields state `unavailable`.
   * Cancellation: honors `context.signal`.
   * Caller: `apps/server/src/controllers/observation/observation.ts`.
   * REST: `GET /v1/projects/{projectId}/observation/traces/{traceId}/team-view`.
   */
  getTeamTraceView(context: WorkspaceContext, id: string): Promise<TeamTraceView>;
  /**
   * Lists indexed Traces in ascending Trace id order.
   *
   * @param context - call context; carries the caller identity, the project and workspace scope, and an optional abort signal
   * @param page - page size and the Trace id of the last item of the previous page
   * @returns one page of summaries; Traces that are not indexed yet are left out
   * @throws {ApplicationError} TRACE_STORAGE_UNAVAILABLE - the transactional store did not commit; retryable
   * @throws {ApplicationError} TRACE_ANALYTICAL_UNAVAILABLE - the analytical index could not be read; retryable
   * @remarks
   * REST: `GET /v1/projects/{projectId}/observation/traces`.
   */
  listTraces(context: WorkspaceContext, page: Required<PageRequest>): Promise<Page<ObservationTraceSummary>>;
}

/**
 * Purpose of a trace tag.
 *
 * @remarks
 * `version` tags take part in version comparison; `business` tags are not included there.
 */
export type TraceTagKind = 'version' | 'business';

/**
 * Tag fields supplied by the caller.
 */
export interface TraceTagDraft {
  /** Tag name; trimmed before storage and unique within the scope and kind. */
  readonly name: string;
  /** Free text; `null` when there is no description. */
  readonly description: string | null;
  /** Purpose of the tag. */
  readonly kind: TraceTagKind;
  /** Fill color as `#rrggbb`; stored in lowercase. */
  readonly color: string;
}

/**
 * A tag stored for the caller.
 */
export interface TraceTag extends TraceTagDraft {
  /** UUID assigned by the server. */
  readonly id: string;
  /** Number of executions bound to the tag. */
  readonly usageCount: number;
}

/**
 * Tag fields attached to an execution.
 */
export type ExecutionTag = Pick<TraceTag, 'id' | 'name' | 'kind' | 'color'>;

/**
 * Execution archive entry of a Trace together with its bound tags.
 */
export interface TaggedTraceExecution extends ExecutionArchiveEntry {
  /** Trace that contains the execution. */
  readonly traceId: string;
  /** Tags bound to the execution; empty when none is bound. */
  readonly tags: readonly ExecutionTag[];
}

/**
 * Manages tags and their bindings to executions.
 *
 * @remarks
 * Scope: tags are isolated by project, workspace, and principal; a caller sees only its own tags.
 * Caller: `apps/server/src/controllers/observation/trace-tags.ts`, `packages/core/coding-demo/application/coding-demo.ts`.
 */
export interface TraceTagService {
  /**
   * Lists every tag of the caller.
   *
   * @param context - call context; carries the caller identity, the project and workspace scope, and an optional abort signal
   * @returns the tags sorted by kind, name, and id
   * @remarks
   * REST: `GET /v1/projects/{projectId}/observation/tags`.
   */
  listTags(context: WorkspaceContext): Promise<readonly TraceTag[]>;
  /**
   * Creates a tag.
   *
   * @param context - call context; carries the caller identity, the project and workspace scope, and an optional abort signal
   * @param draft - name, description, kind, and color of the new tag; the caller validates the shape before calling
   * @returns the stored tag with a usage count of zero
   * @throws {ApplicationError} TRACE_TAG_NAME_CONFLICT - another tag of the same kind already has this name
   * @remarks
   * REST: `POST /v1/projects/{projectId}/observation/tags`.
   * @example
   * ```ts
   * import type { TraceTagService } from './trace-service';
   * import type { WorkspaceContext } from '../../foundation/common/context/call-context';
   *
   * declare const service: TraceTagService;
   * declare const context: WorkspaceContext;
   *
   * const tag = await service.createTag(context, { name: 'v1.2', description: null, kind: 'version', color: '#7c3aed' });
   * console.log(tag.id);
   * ```
   */
  createTag(context: WorkspaceContext, draft: TraceTagDraft): Promise<TraceTag>;
  /**
   * Replaces name, description, kind, and color of a tag.
   *
   * @param context - call context; carries the caller identity, the project and workspace scope, and an optional abort signal
   * @param tagId - id of the tag to update
   * @param draft - new name, description, kind, and color; the caller validates the shape before calling
   * @returns the updated tag
   * @throws {ApplicationError} TRACE_TAG_NOT_FOUND - no tag with this id belongs to the caller
   * @throws {ApplicationError} TRACE_TAG_NAME_CONFLICT - another tag of the same kind already has the new name
   * @remarks
   * REST: `PUT /v1/projects/{projectId}/observation/tags/{id}`.
   */
  updateTag(context: WorkspaceContext, tagId: string, draft: TraceTagDraft): Promise<TraceTag>;
  /**
   * Deletes a tag and its bindings on executions.
   *
   * @param context - call context; carries the caller identity, the project and workspace scope, and an optional abort signal
   * @param tagId - id of the tag to delete
   * @returns a promise that resolves once the tag is gone
   * @throws {ApplicationError} TRACE_TAG_NOT_FOUND - no tag with this id belongs to the caller
   * @remarks
   * Deletion: executions that were bound to the tag are kept.
   * REST: `DELETE /v1/projects/{projectId}/observation/tags/{id}`.
   */
  deleteTag(context: WorkspaceContext, tagId: string): Promise<void>;
  /**
   * Finds the execution archive entry of a Trace.
   *
   * @param context - call context; carries the caller identity, the project and workspace scope, and an optional abort signal
   * @param traceId - Trace id, or `traceId:spanId` to address one sub-agent execution
   * @returns the entry with its bound tags, or `undefined` when the id is malformed, the Trace is unknown, or the span does not select a sub-agent execution
   * @throws {ApplicationError} TRACE_INDEXING - the Trace has been accepted but is not indexed yet; retryable
   * @throws {ApplicationError} TRACE_INDEX_FAILED - every batch of the Trace failed to index
   * @remarks
   * REST: `GET /v1/projects/{projectId}/observation/observation-data?traceId={traceId}&fields=light`.
   */
  findExecutionForTrace(context: WorkspaceContext, traceId: string): Promise<TaggedTraceExecution | undefined>;
  /**
   * Lists the tags bound to an execution.
   *
   * @param context - call context; carries the caller identity, the project and workspace scope, and an optional abort signal
   * @param executionId - execution id; the Trace id or `traceId:spanId`
   * @returns the bound tags sorted by kind, name, and id; empty when none is bound
   * @throws {ApplicationError} TRACE_TAG_EXECUTION_NOT_FOUND - no execution with this id belongs to the caller
   * @remarks
   * REST: `GET /v1/projects/{projectId}/observation/executions/{executionId}/tags`.
   */
  listExecutionTags(context: WorkspaceContext, executionId: string): Promise<readonly ExecutionTag[]>;
  /**
   * Binds tags to an execution without changing its other bindings.
   *
   * @param context - call context; carries the caller identity, the project and workspace scope, and an optional abort signal
   * @param executionId - execution id; the Trace id or `traceId:spanId`
   * @param tagIds - tags to bind; ids that are already bound are skipped
   * @returns all tags bound to the execution after the call
   * @throws {ApplicationError} TRACE_TAG_EXECUTION_NOT_FOUND - no execution with this id belongs to the caller
   * @throws {ApplicationError} TRACE_TAG_NOT_FOUND - one of the tags does not belong to the caller
   * @remarks
   * REST: `POST /v1/projects/{projectId}/observation/executions/{executionId}/tags`.
   */
  addExecutionTags(context: WorkspaceContext, executionId: string, tagIds: readonly string[]): Promise<readonly ExecutionTag[]>;
  /**
   * Replaces all bindings of an execution with the given tags.
   *
   * @param context - call context; carries the caller identity, the project and workspace scope, and an optional abort signal
   * @param executionId - execution id; the Trace id or `traceId:spanId`
   * @param tagIds - the only tags bound after the call; an empty list removes every binding
   * @returns all tags bound to the execution after the call
   * @throws {ApplicationError} TRACE_TAG_EXECUTION_NOT_FOUND - no execution with this id belongs to the caller
   * @throws {ApplicationError} TRACE_TAG_NOT_FOUND - one of the tags does not belong to the caller
   * @remarks
   * REST: `PUT /v1/projects/{projectId}/observation/executions/{executionId}/tags`.
   */
  replaceExecutionTags(context: WorkspaceContext, executionId: string, tagIds: readonly string[]): Promise<readonly ExecutionTag[]>;
  /**
   * Removes one binding of an execution.
   *
   * @param context - call context; carries the caller identity, the project and workspace scope, and an optional abort signal
   * @param executionId - execution id; the Trace id or `traceId:spanId`
   * @param tagId - tag to unbind; a tag that is not bound is ignored
   * @returns all tags still bound to the execution
   * @throws {ApplicationError} TRACE_TAG_EXECUTION_NOT_FOUND - no execution with this id belongs to the caller
   * @remarks
   * REST: `DELETE /v1/projects/{projectId}/observation/executions/{executionId}/tags?tagId={tagId}`.
   */
  removeExecutionTag(context: WorkspaceContext, executionId: string, tagId: string): Promise<readonly ExecutionTag[]>;
}

/**
 * 标准化后的单个 Span。时间是以字符串表示的 Unix 纳秒，避免数值精度损失。
 *
 * @remarks
 * `traceId` is 32 hexadecimal characters; `spanId` and `parentSpanId` are 16 hexadecimal characters.
 * `attributes` holds every reported key plus the `agent_insight.*` keys added at intake; the values are plain JSON data.
 */
export interface ObservationSpan {
  /** Trace that the span belongs to. */
  readonly traceId: string;
  /** Span id; 16 hexadecimal characters. */
  readonly spanId: string;
  /** Parent span id; absent for a root span. */
  readonly parentSpanId?: string;
  /** Span name. */
  readonly name: string;
  /** Start time as Unix nanoseconds in a decimal string. */
  readonly startTimeUnixNano: string;
  /** End time as Unix nanoseconds in a decimal string; absent while the span is still running. */
  readonly endTimeUnixNano?: string;
  /** Reported attributes of the span. */
  readonly attributes: Readonly<Record<string, ObservationValue>>;
}

/**
 * JSON-compatible value of a span attribute.
 */
export type ObservationValue =
  | string | number | boolean | null
  | readonly ObservationValue[]
  | { readonly [key: string]: ObservationValue };

/** Attribute keys that may carry the Jiuwen framework name. */
export const jiuwenFrameworkKeys = ['agent_insight.framework', 'agent.framework', 'agent.insight.framework', 'service.name'] as const;
/** Framework names, compared case-insensitively, that identify a span as a Jiuwen span. */
export const jiuwenFrameworks: readonly string[] = ['jiuwen', 'jiuwenswarm', 'jiuwenswarm-agent', 'openjiuwen'];

/**
 * Tests whether a span was reported by a Jiuwen framework, judging by the `attributes` of the span that is passed in.
 *
 * @returns `true` when one of the `jiuwenFrameworkKeys` attributes holds a name from `jiuwenFrameworks`
 */
export function isJiuwenSpan({ attributes }: Pick<ObservationSpan, 'attributes'>) {
  return jiuwenFrameworkKeys.some(key => {
    const value = attributes[key];
    return typeof value === 'string' && jiuwenFrameworks.includes(value.toLowerCase());
  });
}

// Team OTLP spans and history records can carry an operation without a chat role.
/**
 * Counts the spans of a Trace that record an interaction.
 *
 * @param spans - spans of one Trace
 * @returns the number of spans with a `role` attribute; in a team run, the `chat` and `execute_tool` operations count as well
 * @remarks
 * Caller: `apps/server/src/bootstrap/http.ts`, `packages/core/diagnosis/application/experiment-case-diagnosis.ts`.
 */
export function traceInteractionCount(spans: readonly ObservationSpan[]): number {
  const team = spans.some(s => ['team_leader', 'team_member'].includes(String(s.attributes['openjiuwen.execution.subject.kind'])));
  return spans.filter(({ attributes: a }) => typeof a.role === 'string' ||
    (team && (a['gen_ai.operation.name'] === 'chat' || a['gen_ai.operation.name'] === 'execute_tool'))).length;
}

/**
 * Tests whether a span records an agent operation.
 *
 * @param span - span whose attributes are inspected
 * @returns `true` when `gen_ai.operation.name` is `invoke_agent`, `execute_agent`, or `create_agent`
 */
export function isAgentOperation(span: Pick<ObservationSpan, 'attributes'>) {
  const operation = span.attributes['gen_ai.operation.name'];
  return operation === 'invoke_agent' || operation === 'execute_agent' || operation === 'create_agent';
}

/**
 * Tests whether a span is an internal agent span of a Jiuwen team run.
 *
 * @param span - span to inspect
 * @returns `true` for a non-root child span whose subject is the main agent, or a task iteration that carries a subject id
 */
export function isJiuwenInternalAgentSpan(span: ObservationSpan) {
  const fields = span.attributes;
  const subject = fields['openjiuwen.execution.subject.id'];
  return !!span.parentSpanId && fields['openjiuwen.trace.root'] !== true &&
    (fields['openjiuwen.execution.subject.kind'] === 'main_agent' ||
      (typeof subject === 'string' && !!subject.trim() && fields['deepagent.task.iteration'] != null));
}

/**
 * Tests whether a span is a Jiuwen `skill_tool` call.
 *
 * @param span - span whose attributes are inspected
 * @returns `true` when `gen_ai.tool.name` is `skill_tool` and the span is a Jiuwen span
 */
export function isJiuwenSkillTool(span: Pick<ObservationSpan, 'attributes'>) {
  return span.attributes['gen_ai.tool.name'] === 'skill_tool' && isJiuwenSpan(span);
}

/**
 * Tests whether a span loads a Skill.
 *
 * @param span - span whose attributes are inspected
 * @returns `true` for a Jiuwen `skill_tool` call whose `kind` is `skill`
 */
export function isJiuwenSkillLoader(span: Pick<ObservationSpan, 'attributes'>) {
  return span.attributes.kind === 'skill' && isJiuwenSkillTool(span);
}

/**
 * Tests whether a Skill load belongs to an agent span.
 *
 * @param load - the Skill load span
 * @param agent - the agent span that may own the load
 * @param single - `true` when the Trace is treated as a single-agent run; the subject ids are then not compared when the agent has none
 * @param linked - `true` when the load is already attached to the agent through its parent chain; defaults to `true`
 * @returns `false` for an unresolved owner, or for an unlinked load that has a parent span; otherwise the subject ids decide
 */
export function belongsToJiuwenAgent(load: ObservationSpan, agent: ObservationSpan, single: boolean, linked = true) {
  if (load.attributes['agent_insight.skill.owner_unresolved'] === true || (!single && !linked)) return false;
  const subject = load.attributes['openjiuwen.execution.subject.id'];
  const owner = agent.attributes['openjiuwen.execution.subject.id'];
  // A member's load may be linked to the leader before the member itself arrives.
  if (typeof subject === 'string' && subject.trim()) {
    if (typeof owner === 'string' && owner.trim()) return subject.trim() === owner.trim();
    if (!single) return false;
  }
  // Older single-agent reports omit the parent. A supplied parent can arrive in a later batch.
  return linked || !load.parentSpanId;
}

/**
 * Tests whether a Skill load ended in failure.
 *
 * @param span - span whose attributes are inspected; must be a Skill loader
 * @param parsedResult - tool result that the caller already parsed; absent when the result is read from the span attributes
 * @returns `true` when the span reports an error, or when the tool result reports `success: false` or an error
 */
export function isFailedJiuwenSkillLoad(span: Pick<ObservationSpan, 'attributes'>, parsedResult?: Record<string, unknown>) {
  if (!isJiuwenSkillLoader(span)) return false;
  const a = span.attributes;
  const status = a['otel.status_code'] ?? a.status ?? a.executionStatus ?? a.execution_status;
  if (a['error.type'] || status === 2 || /^(error|failed|failure|timeout|timed_out|interrupted|status_code_error)$/i.test(String(status))) return true;
  let result: unknown = parsedResult ?? a['gen_ai.tool.call.result'] ?? a['gen_ai.tool.output'] ?? a.output;
  if (typeof result === 'string') {
    try { result = JSON.parse(result); } catch { return false; }
  }
  return !!result && typeof result === 'object' &&
    (('success' in result && result.success === false) || ('error' in result && !!result.error));
}

/**
 * Tests whether a Skill load refers to the given Skill version.
 *
 * @param span - the Skill load span
 * @param skill - expected Skill; a version, digest, or content hash that is absent is not compared
 * @returns `true` when the span is a verified Skill loader whose name matches and whose reported version, digest, and content hash do not differ
 */
export function matchesJiuwenSkillLoad(span: ObservationSpan, skill: {
  readonly name: string; readonly version: number; readonly digest?: string; readonly contentSha256?: string;
}) {
  const a = span.attributes;
  if (!isJiuwenSkillLoader(span) || a['agent_insight.skill.binding_unverified'] === true ||
      (a['skill.name'] ?? a.skillName ?? a.skill) !== skill.name) return false;
  const version = a['skill.version'] ?? a.skillVersion;
  if (version != null && version !== skill.version &&
      !(typeof version === 'string' && /^v?\d+$/.test(version) && Number(version.replace(/^v/, '')) === skill.version)) return false;
  const digest = a['skill.digest'] ?? a['agent_insight.skill.digest'];
  const content = a['agent_insight.skill.content_sha256'];
  return (digest == null || digest === skill.digest) && (content == null || content === skill.contentSha256);
}

/** 宿主读取已授权的原始批次，将输入流交给扩展。 */
export interface ObservationAdapterInput extends TraceBatch {
  /** Media type of the raw bytes. */
  readonly mediaType: string;
  /** Raw bytes of the batch as a stream. */
  readonly content: AsyncIterable<Uint8Array>;
}

/**
 * Converts one raw batch into normalized spans.
 *
 * @remarks
 * Host guarantees: the batch has been authorized before `normalize` is called.
 * Caller: not invoked by the server in this repository at present; implementations are expected under `extensions/observation/agent-runtimes/`.
 */
export interface ObservationAdapter {
  /** Key that identifies the adapter. */
  readonly key: string;
  /** Version of the adapter. */
  readonly version: string;
  /**
   * Normalizes one authorized batch into spans.
   *
   * @param context - call context; carries the caller identity, the project scope, and an optional abort signal
   * @param batch - authorized raw batch as a stream
   * @returns the normalized spans in stream order
   */
  normalize(context: CallContext, batch: ObservationAdapterInput): AsyncIterable<ObservationSpan>;
}

/**
 * Transforms normalized spans at a declared stage.
 *
 * @remarks
 * Caller: no host pipeline invokes processors at present.
 */
export interface ObservationProcessor {
  /** Key that identifies the processor. */
  readonly key: string;
  /** Version of the processor. */
  readonly version: string;
  /** Stage after which the processor runs; `after-normalize` is the only stage defined. */
  readonly stage: 'after-normalize';
  /**
   * Transforms a stream of normalized spans.
   *
   * @param context - call context; carries the caller identity, the project scope, and an optional abort signal
   * @param spans - normalized spans produced by an `ObservationAdapter`
   * @returns the transformed spans in stream order
   */
  process(context: CallContext, spans: AsyncIterable<ObservationSpan>): AsyncIterable<ObservationSpan>;
}
