/**
 * Defines the read-only contract for listing the Agent background tasks of the platform and the current execution capacity.
 *
 * @packageDocumentation
 */
import type { CallContext } from '../../common/context/call-context';

/**
 * Narrows the tasks returned by an `AgentBackgroundTaskReader`; an omitted field matches every task.
 *
 * @remarks
 * All fields are optional and combined with AND.
 */
export interface BackgroundTaskQuery {
  /** Only tasks of the Skill with this name. */
  skill?: string;
  /** Only tasks of this Skill version. */
  version?: number;
  /** Only tasks of this type; see `AgentBackgroundTask.taskType`. */
  taskType?: string;
}

/**
 * Lifecycle state of a background task.
 *
 * @remarks
 * `queued` and `running` are transient; `done` and `failed` are final. A `running` task whose lease has expired is reported as `failed`.
 */
export type BackgroundTaskStatus = 'queued' | 'running' | 'done' | 'failed';

/**
 * One background Agent task recorded for the calling account.
 */
export interface AgentBackgroundTask {
  /** Stable identifier of the task. */
  id: string;
  /** Task type; one of `agent-run` and `agent-stream`. */
  taskType: 'agent-run' | 'agent-stream';
  /** Lifecycle state of the task. */
  status: BackgroundTaskStatus;
  /** When the task was admitted; milliseconds since the Unix epoch. */
  queuedAt: number;
  /** When execution started; `null` while the task is queued. */
  startedAt: number | null;
  /** When the task reached `done` or `failed`; `null` until then. */
  endedAt: number | null;
  /** Short display name of the task. */
  label?: string;
  /** Name of the Skill that the task belongs to. */
  skill?: string;
  /** Version of the Skill that the task belongs to. */
  skillVersion?: number;
}

/**
 * The tasks visible to the caller together with per-status counts and a capacity snapshot.
 *
 * @remarks
 * The reader over the stored task journal fills `snapshot` from the returned tasks: `max` is 1, `active` is the number of running tasks, and `waiting` is 0.
 */
export interface AgentBackgroundTasks {
  /** Tasks that match the query. */
  tasks: AgentBackgroundTask[];
  /** Number of returned tasks in each status; all four statuses are always present. */
  counts: Record<BackgroundTaskStatus, number>;
  /** Execution capacity at read time. */
  snapshot: {
    /** Configured number of concurrent executions. */
    max: number;
    /** Configured concurrency minus the running tasks. */
    permitsLeft: number;
    /** Number of tasks that were running at read time. */
    active: number;
    /** Number of tasks waiting for a free slot. */
    waiting: number;
  };
}

/**
 * Reads the Agent background tasks recorded for the calling account.
 *
 * @param context - call context; the caller identity selects the visible tasks
 * @param query - filters; an omitted field matches every task
 * @returns the matching tasks, their per-status counts, and the capacity snapshot; a `running` task whose lease has expired is reported as `failed`
 * @remarks
 * Caller: `apps/server/src/controllers/foundation/agent-runtime/platform-operations.ts`.
 * REST: `GET /v1/platform/background-tasks`.
 * @example
 * ```ts
 * import type { AgentBackgroundTaskReader } from './background-task-service';
 * import type { WorkspaceContext } from '../../common/context/call-context';
 *
 * declare const reader: AgentBackgroundTaskReader;
 * declare const context: WorkspaceContext;
 *
 * const { tasks, counts } = await reader(context, { skill: 'patchCodingAgent' });
 * ```
 */
export type AgentBackgroundTaskReader = (context: CallContext, query: BackgroundTaskQuery) => Promise<AgentBackgroundTasks>;
