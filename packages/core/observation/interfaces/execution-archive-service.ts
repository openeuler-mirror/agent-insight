/**
 * Defines the execution archive contracts for recorded executions, their sessions, and reliability evidence.
 *
 * @packageDocumentation
 */
import type { CallContext } from '../../foundation/common/context/call-context';

/**
 * One recorded execution as stored in the archive.
 *
 * @remarks
 * `status` is the scoring state: `evaluating` while a re-judge is queued or running, `passed` or `failed` once a score exists, and `unscored` otherwise.
 */
export interface ExecutionArchiveEntry {
  /** Execution id; the Trace id for a main execution, or `traceId:spanId` for a sub-agent execution. */
  readonly executionId: string;
  /** Task that the execution belongs to. */
  readonly taskId?: string;
  /** Trace that contains the execution. */
  readonly traceId?: string;
  /** Start time as an ISO 8601 UTC string. */
  readonly timestamp: string;
  /** Platform or framework that reported the execution. */
  readonly platform?: string;
  /** Name of the agent that ran the execution. */
  readonly agentName?: string;
  /** Input of the execution. */
  readonly input?: string;
  /** Final output of the execution. */
  readonly output?: string | null;
  /** Scoring state of the execution. */
  readonly status: 'evaluating' | 'passed' | 'failed' | 'unscored';
  /** Number of tool calls that ended with an error. */
  readonly toolCallErrorCount?: number;
}

/**
 * Filters for listing recorded executions.
 */
export interface ExecutionArchiveQuery {
  /** Exact match on the execution id. */
  readonly executionId?: string;
  /** Exact match on the task id. */
  readonly taskId?: string;
  /** Matches the Trace status or the scoring status of an execution. */
  readonly status?: ExecutionArchiveEntry['status'];
  /** Case-insensitive substring matched against input, output, task id, execution id, and Trace id. */
  readonly query?: string;
  /** Maximum number of items; the REST entry accepts an integer from 1 to 200 and defaults to 50. */
  readonly limit: number;
}

/**
 * Messages and trace nodes of one recorded execution.
 */
export interface ExecutionArchiveSession {
  /** Execution that the session belongs to. */
  readonly executionId: string;
  /** Messages of the execution in time order. */
  readonly interactions: readonly {
    /** Role attribute reported on the message span. */
    readonly role: string;
    /** Text of the message. */
    readonly content: string;
  }[];
  /** Spans of the execution that the archive shows as nodes. */
  readonly traceNodes: readonly {
    /** Span id of the node. */
    readonly id: string;
    /** `kind` attribute or `gen_ai.operation.name` of the span; `span` when neither is reported. */
    readonly kind: string;
  }[];
}

/**
 * Trace position that a reliability marker refers to.
 */
export interface ExecutionReliabilityAnchor {
  /** Span that the marker refers to. */
  readonly spanId?: string;
  /** Message that the marker refers to. */
  readonly messageId?: string;
  /** Part of the message that the marker refers to. */
  readonly partId?: string;
  /** Model call that the marker refers to. */
  readonly callId?: string;
  /** Delivery channel reported for the marker. */
  readonly channel?: string;
}

/**
 * Recovery action that a framework announced for an anomaly.
 */
export interface ExecutionRecoveryAction {
  /** Action type reported by the framework, such as `notify_user` or `abort_stream`. */
  readonly type: string;
  /** Message that belongs to the action. */
  readonly message?: string;
}

/**
 * Outcome of one recovery action.
 */
export interface ExecutionRecoveryResult {
  /** Action that was executed. */
  readonly action: string;
  /** Time of the outcome as an ISO 8601 string. */
  readonly occurredAt: string;
  /** `true` when the action succeeded; always `false` for the `failed` phase. */
  readonly ok: boolean;
  /** Present only when the reported phase is `terminating` or `failed`. */
  readonly phase?: 'terminating' | 'failed';
  /** Channel through which the action was delivered. */
  readonly channel?: string;
  /** Error reported for a failed action. */
  readonly error?: string;
  /** Message reported for the outcome. */
  readonly message?: string;
  /** Id of the message that delivered the action. */
  readonly deliveryMessageId?: string;
}

/**
 * One anomaly event of an execution with its recovery actions and results.
 */
export interface ExecutionReliabilityMarker {
  /** Event id; a UUID assigned by the server. */
  readonly id: string;
  /** Kind of the anomaly; `unknown` when none was reported. */
  readonly kind: string;
  /** Severity of the anomaly; `low` when none was reported. */
  readonly severity: string;
  /** Summary of the anomaly. */
  readonly summary?: string;
  /** Time of the event as an ISO 8601 string. */
  readonly occurredAt: string;
  /** Trace position that the event refers to; absent when the event carries no anchor. */
  readonly anchor?: ExecutionReliabilityAnchor;
  /** Recovery actions announced by the event. */
  readonly actions: readonly ExecutionRecoveryAction[];
  /** Outcomes reported for the actions. */
  readonly results: readonly ExecutionRecoveryResult[];
}

/**
 * Reliability evidence of one execution.
 */
export interface ExecutionArchiveReliability {
  /** Execution that the evidence belongs to. */
  readonly executionId: string;
  /** Trace status of the execution. */
  readonly lifecycleStatus: string;
  /** `detected` when anomaly events exist; otherwise the anomaly state of the execution, such as `normal` or `abnormal`. */
  readonly anomalyStatus: string;
  /** Number of anomaly events. */
  readonly anomalyCount: number;
  /** Fault and recovery conclusion of the execution. */
  readonly summary: {
    /** An anomaly was detected. */
    readonly faultDetected: boolean;
    /** A recovery action was announced. */
    readonly mitigationTriggered: boolean;
    /** Recovery concluded with success. */
    readonly recovered: boolean;
    /** Trace status of the execution. */
    readonly finalOutcome: string;
  };
  /** Anomaly events in time order; empty when there are none. */
  readonly markers?: readonly ExecutionReliabilityMarker[];
  /** One entry per anomaly event. */
  readonly faults: readonly {
    /** Type of the fault; `-` when none was reported. */
    readonly faultType: string;
    /** Severity of the fault; `-` when none was reported. */
    readonly severity: string;
    /** Time of the fault event as an ISO 8601 string. */
    readonly firstOccurredAt: string;
    /** Summary of the fault event. */
    readonly summary: string | null;
    /** Phases of the fault; the main implementation reports only `detected`. */
    readonly timeline: readonly {
      /** Name of the phase. */
      readonly phase: string;
      /** Id of the event that marks the phase. */
      readonly eventId: string;
      /** Time of the phase as an ISO 8601 string. */
      readonly occurredAt: string;
    }[];
  }[];
}

/**
 * Reads recorded executions with their sessions and reliability evidence.
 *
 * @remarks
 * Scope: calls are limited to the project carried by `context`.
 * Caller: `apps/server/src/controllers/observation/execution-archive.ts`, `packages/core/diagnosis/application/native-execution-diagnosis.ts`.
 */
export interface ExecutionArchiveService {
  /**
   * Lists recorded executions that match the filters.
   *
   * @param context - call context; carries the caller identity, the project scope, and an optional abort signal
   * @param query - filters and the maximum number of items
   * @returns at most `query.limit` executions with their tags and annotations; `modelCalls` and `toolCalls` are left out
   * @throws {ApplicationError} TRACE_STORAGE_UNAVAILABLE - the transactional store did not commit; retryable
   * @throws {ApplicationError} TRACE_ANALYTICAL_UNAVAILABLE - the analytical index could not be read; retryable
   */
  list(context: CallContext, query: ExecutionArchiveQuery): Promise<{ readonly items: readonly ExecutionArchiveEntry[] }>;
  /**
   * Returns the messages and trace nodes of one execution.
   *
   * @param context - call context; carries the caller identity, the project scope, and an optional abort signal
   * @param executionId - execution id; the Trace id, or `traceId:spanId` for one sub-agent execution
   * @returns the session; it covers only that sub-agent execution when the id contains a span id
   * @throws {ApplicationError} EXECUTION_ARCHIVE_NOT_FOUND - the id is malformed or does not belong to a visible execution
   * @throws {ApplicationError} TRACE_NOT_FOUND - the Trace does not exist or has been deleted entirely
   * @throws {ApplicationError} TRACE_INDEXING - the Trace has been accepted but is not indexed yet; retryable
   * @throws {ApplicationError} TRACE_INDEX_FAILED - every batch of the Trace failed to index
   * @remarks
   * REST: `GET /v1/projects/{projectId}/observation/session?executionId={executionId}`.
   * @example
   * ```ts
   * import type { ExecutionArchiveService } from './execution-archive-service';
   * import type { CallContext } from '../../foundation/common/context/call-context';
   *
   * declare const service: ExecutionArchiveService;
   * declare const context: CallContext;
   * declare const executionId: string;
   *
   * const session = await service.session(context, executionId);
   * console.log(session.interactions.length);
   * ```
   */
  session(context: CallContext, executionId: string): Promise<ExecutionArchiveSession>;
  /**
   * Returns the reliability evidence of one execution.
   *
   * @param context - call context; carries the caller identity, the project scope, and an optional abort signal
   * @param executionId - execution id; the Trace id, or `traceId:spanId` for one sub-agent execution
   * @returns the evidence; `markers` lists the anomaly events with their actions and results
   * @throws {ApplicationError} EXECUTION_ARCHIVE_NOT_FOUND - no visible execution has this id
   * @throws {ApplicationError} TRACE_NOT_FOUND - the Trace does not exist or has been deleted entirely
   * @throws {ApplicationError} TRACE_INDEXING - the Trace has been accepted but is not indexed yet; retryable
   * @throws {ApplicationError} TRACE_INDEX_FAILED - every batch of the Trace failed to index
   * @throws {ApplicationError} TRACE_ANALYTICAL_UNAVAILABLE - the analytical index could not be read; retryable
   * @remarks
   * REST: `GET /v1/projects/{projectId}/observation/executions/{executionId}/reliability`.
   */
  reliability(context: CallContext, executionId: string): Promise<ExecutionArchiveReliability>;
}
