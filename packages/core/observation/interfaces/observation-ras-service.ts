/**
 * Defines the contracts for recording and summarizing RAS events of tasks.
 *
 * @packageDocumentation
 */
import type { WorkspaceContext } from '../../foundation/common/context/call-context';
import type { ObservationValue } from './trace-service';

/**
 * One RAS event as it is reported for a task.
 *
 * @remarks
 * `type` is summarized for `anomaly`, which reports a fault, for `actions`, which announces recovery actions, and for `action_result`, which reports the outcome of a recovery action; other values are stored only.
 */
export interface RasEventInput {
  /** Task that the event belongs to; at most 512 characters. */
  readonly taskId: string;
  /** Delivery id that identifies one delivery within the task; at most 512 characters. */
  readonly deliveryId: string;
  /** Type of the event. */
  readonly type: string;
  /** Time of the event as a parseable date string or in Unix milliseconds; the server time when absent. */
  readonly ts?: string;
  /** Framework that reported the event. */
  readonly framework?: string;
  /** Kind of the anomaly. */
  readonly anomalyKind?: string;
  /** Severity of the anomaly; `low`, `medium`, `high`, and `critical` take part in ranking. */
  readonly severity?: string;
  /** Summary of the anomaly. */
  readonly summary?: string;
  /** Comma-separated names of the recovery actions. */
  readonly actionTypes?: string;
  /** Session key that only takes part in duplicate detection. */
  readonly rasSessionKey?: string;
  /** Event details stored as JSON. */
  readonly payload?: ObservationValue;
}

/**
 * A stored RAS event.
 */
export interface RasEvent {
  /** UUID assigned by the server. */
  readonly id: string;
  /** Task that the event belongs to. */
  readonly taskId: string;
  /** Delivery id that the event was reported with. */
  readonly deliveryId: string;
  /** Type of the event. */
  readonly type: string;
  /** Time of the event as an ISO 8601 string. */
  readonly ts: string;
  /** Framework that reported the event; `null` when none was reported. */
  readonly framework: string | null;
  /** Same value as `framework`. */
  readonly platform: string | null;
  /** Kind of the anomaly; `null` for events other than anomalies. */
  readonly anomalyKind: string | null;
  /** Severity of the anomaly; `null` when none was reported. */
  readonly severity: string | null;
  /** Summary of the anomaly; `null` when none was reported. */
  readonly summary: string | null;
  /** Comma-separated names of the recovery actions; `null` when none was announced. */
  readonly actionTypes: string | null;
  /** Event details as JSON text; the JSON value `null` when no payload was given. */
  readonly payloadJson: string;
}

/**
 * Aggregated RAS state of one task.
 */
export interface RasTaskSummary {
  /** Number of events of the task. */
  readonly count: number;
  /** Distinct anomaly kinds of the task. */
  readonly kinds: readonly string[];
  /** Highest severity among the anomalies; `null` when there is none. */
  readonly maxSeverity: string | null;
  /** Distinct anomaly summaries; at most 3. */
  readonly summaries: readonly string[];
  /** Time of the newest event as an ISO 8601 string; `null` when the task has no event. */
  readonly latestTs: string | null;
  /** Recovery actions announced by the events. */
  readonly actionTypes: readonly string[];
  /** Number of RAS events of type `anomaly` that the task reported. */
  readonly anomalyCount: number;
  /** `true` when an anomaly was reported. */
  readonly hasFault: boolean;
  /** `true` when a recovery action was announced. */
  readonly recoveryStarted: boolean;
  /** `none` when no recovery started, `success` or `failed` as reported by an action result, and `unknown` when the outcome cannot be decided. */
  readonly recoveryOutcome: 'none' | 'success' | 'failed' | 'unknown';
  /** `true` when an `abort_stream` action was announced. */
  readonly abortedStream: boolean;
}

/**
 * Anomaly counts of one task.
 */
export interface RasTaskFaultSummary {
  /** Number of RAS events of type `anomaly` that the task reported. */
  readonly anomalyCount: number;
  /** `true` when at least one anomaly was reported. */
  readonly hasFault: boolean;
}

/**
 * A task that reported RAS events, joined with its execution.
 */
export interface RasTaskTrace {
  /** Task that reported the events. */
  readonly taskId: string;
  /** Execution that matches the task. */
  readonly executionId: string;
  /** Time of the newest event as an ISO 8601 string. */
  readonly latestTs: string;
  /** Not reported by the main implementation; `null`. */
  readonly completedAt: string | null;
  /** First anomaly kind of the task; empty when there is none. */
  readonly anomalyKind: string;
  /** Highest severity among the anomalies. */
  readonly severity: string | null;
  /** First anomaly summary of the task. */
  readonly summary: string | null;
  /** Number of events of the task. */
  readonly eventCount: number;
  /** `success` or `running` as reported; `failed` for every other Trace status. */
  readonly traceStatus: 'running' | 'success' | 'failed';
  /** Trace status as reported by the execution. */
  readonly traceStatusReason: string;
  /** `true` when an anomaly was reported. */
  readonly hasFault: boolean;
  /** `true` when a recovery action was announced. */
  readonly recoveryStarted: boolean;
  /** Outcome of the recovery. */
  readonly recoveryOutcome: RasTaskSummary['recoveryOutcome'];
  /** `true` when an `abort_stream` action was announced. */
  readonly abortedStream: boolean;
  /** Platform that reported the execution. */
  readonly platform: string | null;
  /** Framework that reported the execution. */
  readonly framework: string | null;
  /** Name of the agent that ran the execution. */
  readonly agentName: string | null;
  /** Not reported by the main implementation; `null`. */
  readonly clientId: string | null;
  /** Not reported by the main implementation; `null`. */
  readonly hostIp: string | null;
  /** Not reported by the main implementation; `null`. */
  readonly hostName: string | null;
  /** Not reported by the main implementation; `null`. */
  readonly observedIp: string | null;
}

/**
 * Records RAS events and aggregates them per task.
 *
 * @remarks
 * Scope: events are isolated by project and workspace; callers other than project admins read only their own events.
 * Caller: `apps/server/src/controllers/observation/observation-ingest.ts`, `apps/server/src/controllers/foundation/device-management/device-control.ts`.
 */
export interface ObservationRasService {
  /**
   * Records a batch of RAS events.
   *
   * @param context - call context; carries the caller identity, the project and workspace scope, and an optional abort signal
   * @param events - events to record; the caller validates the required fields and timestamps
   * @returns the number of events that were newly stored and, for every input event in order, the id of its stored record
   * @throws {ApplicationError} OBSERVATION_RAS_INPUT_INVALID - `taskId` or `deliveryId` exceeds 512 characters
   * @throws {ApplicationError} OBSERVATION_RAS_DELIVERY_CONFLICT - the same task and delivery id was already recorded with different content
   * @remarks
   * Idempotency: an event that is delivered again with identical content is stored once and returns its earlier id.
   * REST: `POST /v1/projects/{projectId}/observation/ingest/ras-events`.
   * @example
   * ```ts
   * import type { ObservationRasService } from './observation-ras-service';
   * import type { WorkspaceContext } from '../../foundation/common/context/call-context';
   *
   * declare const service: ObservationRasService;
   * declare const context: WorkspaceContext;
   *
   * const result = await service.recordEvents(context, [
   *   { taskId: 'task-1', deliveryId: 'delivery-1', type: 'anomaly', anomalyKind: 'tool_error', severity: 'high' },
   * ]);
   * console.log(result.written);
   * ```
   */
  recordEvents(context: WorkspaceContext, events: readonly RasEventInput[]): Promise<{ written: number; ids: readonly string[] }>;
  /**
   * Lists the newest RAS events of the given tasks.
   *
   * @param context - call context; carries the caller identity, the project and workspace scope, and an optional abort signal
   * @param input - task ids to read and the maximum number of events; every task is read when no id is given
   * @returns the events, newest first; `executionId` is set only when exactly one task was requested and an execution matches it
   * @remarks
   * REST: `GET /v1/projects/{projectId}/observation/ingest/ras-events?taskIds={taskIds}&limit={limit}`.
   */
  listEvents(context: WorkspaceContext, input: { taskIds: readonly string[]; limit: number }): Promise<{ events: readonly RasEvent[]; executionId: string | null }>;
  /**
   * Summarizes the RAS events of the given tasks.
   *
   * @param context - call context; carries the caller identity, the project and workspace scope, and an optional abort signal
   * @param taskIds - tasks to summarize
   * @returns a summary for every requested task id; a task without events reports a count of zero
   * @throws {ApplicationError} OBSERVATION_RAS_SCAN_LIMIT - the requested tasks hold more than 20000 events; retryable
   * @remarks
   * REST: `GET /v1/projects/{projectId}/observation/ingest/ras-events?summary=1&taskIds={taskIds}`.
   */
  summarizeTasks(context: WorkspaceContext, taskIds: readonly string[]): Promise<Readonly<Record<string, RasTaskSummary>>>;
  /**
   * Counts the anomalies of the given tasks.
   *
   * @param context - call context; carries the caller identity, the project and workspace scope, and an optional abort signal
   * @param taskIds - tasks to count
   * @returns the anomaly count and fault flag of every requested task; an empty record when no task is requested
   * @remarks
   * Caller: `packages/core/observation/application/indexed-execution-archive.ts`.
   */
  countAnomalies(context: WorkspaceContext, taskIds: readonly string[]): Promise<Readonly<Record<string, RasTaskFaultSummary>>>;
  /**
   * Lists the tasks with the newest RAS events.
   *
   * @param context - call context; carries the caller identity, the project and workspace scope, and an optional abort signal
   * @param limit - maximum number of tasks; at most 200
   * @returns one entry per task that has a matching execution, newest first
   * @throws {ApplicationError} OBSERVATION_RAS_SCAN_LIMIT - the events of the newest tasks exceed 20000; retryable
   * @remarks
   * REST: `GET /v1/projects/{projectId}/observation/ingest/ras-events?summary=1`.
   */
  listRecentTraces(context: WorkspaceContext, limit: number): Promise<readonly RasTaskTrace[]>;
  /**
   * Deletes the RAS events of the given tasks.
   *
   * @param context - call context; carries the caller identity, the project and workspace scope, and an optional abort signal
   * @param taskIds - tasks whose events are deleted
   * @returns the task ids that were passed and the number of deleted RAS events; `executions` and `sessions` are always zero
   * @remarks
   * Deletion: only RAS events are removed; the executions and sessions of the tasks are kept.
   * Scope: the events of every caller within the workspace are deleted.
   * REST: `DELETE /v1/projects/{projectId}/observation/ingest/ras-events`.
   */
  deleteTasks(context: WorkspaceContext, taskIds: readonly string[]): Promise<{ taskIds: readonly string[]; deleted: { ras: number; executions: number; sessions: number } }>;
}
