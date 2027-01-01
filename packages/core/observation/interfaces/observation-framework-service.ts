/**
 * Defines the contracts for uploading framework sessions as interactions and for supplementing `Claude Code` context.
 *
 * @packageDocumentation
 */
import type { WorkspaceContext } from '../../foundation/common/context/call-context';
import type { ObservationValue, OtlpIntakeMetadata } from './trace-service';

/** OTLP log event name that carries a `Claude Code` context item. */
export const claudeContextOtlpEvent = 'agent_insight.claude.context';

/**
 * One interaction turn of a framework session.
 */
export interface FrameworkInteraction {
  /** Type of the interaction; used as the span name. */
  readonly type?: string;
  /** Role of the interaction; used as the span name when `type` is absent. */
  readonly role?: string;
  /** Time of the interaction in Unix milliseconds. */
  readonly timestamp?: number;
  /** Text of the interaction. */
  readonly content?: ObservationValue;
  /** Structured payload of the interaction. */
  readonly data?: Readonly<Record<string, ObservationValue>>;
}

/**
 * A framework session that is uploaded as interactions.
 */
export interface FrameworkUpload {
  /** Task that the session belongs to. */
  readonly taskId: string;
  /** Name of the framework. */
  readonly framework: string;
  /** Interaction turns of the session. */
  readonly interactions: readonly FrameworkInteraction[];
  /** Input of the task. */
  readonly query?: string;
  /** Final result of the task. */
  readonly result?: string;
  /** Name of the agent that ran the session. */
  readonly agentName?: string;
  /** Skill that the session used. */
  readonly skill?: string;
  /** Version of that Skill. */
  readonly skillVersion?: string;
  /** Start time of the session in Unix milliseconds; the server time when absent. */
  readonly timestamp?: number;
  /** `true` once the session has ended; only read for the `opencode` framework. */
  readonly completed: boolean;
}

/**
 * One context item of a `Claude Code` session.
 */
export interface FrameworkContextItem {
  /** Kind of the context item; `value` holds the item itself. */
  readonly kind: 'system_prompt' | 'hook_context' | 'tool_output' | 'subagent_map' | 'turn_end';
  /** The context item as a whole. */
  readonly value: Readonly<Record<string, ObservationValue>>;
}

/**
 * Trace position of the first span of a `Claude Code` session.
 */
export interface ClaudeLogTrace {
  /** `Claude Code` session. */
  readonly sessionId: string;
  /** Trace that holds the session. */
  readonly traceId: string;
  /** First span of the session within the Trace. */
  readonly spanId: string;
  /** Start time of that span as Unix nanoseconds in a decimal string. */
  readonly startTimeUnixNano: string;
}

/**
 * Stores framework sessions and `Claude Code` context as observation data.
 *
 * @remarks
 * Caller: `apps/server/src/controllers/observation/observation-ingest.ts`, `packages/core/observation/application/telemetry-ingestion.ts`.
 */
export interface ObservationFrameworkService {
  /**
   * Stores a framework session and its interactions as spans.
   *
   * @param context - call context; carries the caller identity, the project and workspace scope, and an optional abort signal
   * @param upload - the session with its task, framework, and interactions
   * @param metadata - username of the capture key that is stored with the session
   * @returns the acceptance; `upload_id` is the id of the session Trace and `in_progress` is `true` until the session is completed
   * @throws {ApplicationError} TRACE_INVALID_SPANS - an interaction produces an invalid span
   * @throws {ApplicationError} TRACE_ARTIFACT_UNAVAILABLE - the session could not be stored
   * @throws {ApplicationError} TRACE_STORAGE_UNAVAILABLE - the transactional store did not commit; retryable
   * @remarks
   * REST: `POST /v1/projects/{projectId}/observation/ingest/upload`.
   * @example
   * ```ts
   * import type { ObservationFrameworkService } from './observation-framework-service';
   * import type { WorkspaceContext } from '../../foundation/common/context/call-context';
   *
   * declare const service: ObservationFrameworkService;
   * declare const context: WorkspaceContext;
   *
   * const accepted = await service.uploadInteractions(context, {
   *   taskId: 'task-1',
   *   framework: 'claudecode',
   *   interactions: [{ role: 'user', content: 'hello' }],
   *   completed: false,
   * });
   * console.log(accepted.upload_id);
   * ```
   */
  uploadInteractions(context: WorkspaceContext, upload: FrameworkUpload, metadata?: Pick<OtlpIntakeMetadata, 'captureUsername'>): Promise<{
    success: true; upload_id: string; in_progress: boolean; auto_evaluation: boolean; message: string;
  }>;
  /**
   * Stores context items of a `Claude Code` session.
   *
   * @param context - call context; carries the caller identity, the project and workspace scope, and an optional abort signal
   * @param sessionId - `Claude Code` session that the items belong to
   * @param items - context items to store; at most 512 items are kept per session
   * @returns the acceptance; `stored` counts the items that were newly written and `truncated` the items dropped at the limit
   * @remarks
   * Idempotency: items that are already stored for the session are skipped and not counted in `stored`.
   * REST: `POST /v1/projects/{projectId}/observation/otlp/v1/logs`.
   */
  supplementClaudeContext(context: WorkspaceContext, sessionId: string, items: readonly FrameworkContextItem[]): Promise<{
    status: 'accepted'; received: number; stored: number; truncated: number; sessionId: string;
  }>;
  /**
   * Binds the upload session of a `Claude Code` session to its Trace.
   *
   * @param context - call context; carries the caller identity, the project and workspace scope, and an optional abort signal
   * @param trace - session and Trace position to bind
   * @returns a promise that resolves once the session is bound, or when a binding already exists
   * @remarks
   * Caller: `packages/core/observation/application/telemetry-ingestion.ts`, which checks that the method exists before calling it.
   */
  bindClaudeLogTrace?(context: WorkspaceContext, trace: ClaudeLogTrace): Promise<void>;
}
