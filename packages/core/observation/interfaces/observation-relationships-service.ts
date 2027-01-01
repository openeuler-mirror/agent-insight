/**
 * Defines the contracts for collaboration between agent sessions: events derived from a Trace, events reported by frameworks, and the GoalPlus projection.
 *
 * @packageDocumentation
 */
import type { ObservationSpan } from './trace-service';
import type { WorkspaceContext } from '../../foundation/common/context/call-context';

/** A failed or unfinished dispatch cannot bind an independent execution to a team.
 * Recheck at scoring time as well, since historical projections may contain unverified members.
 *
 * @param span - dispatch span whose status and tool result are inspected
 * @returns `success`, `failure`, or `unknown` from the recorded status and result, or `conflict` when both a failure and a success are recorded
 * @remarks
 * Caller: `teamDispatches` in this file and `extensions/evaluation/evaluators/trajectory-judges/team-checks.ts`.
 */
export function teamCallOutcome(span: ObservationSpan): 'success' | 'failure' | 'unknown' | 'conflict' {
  const a = span.attributes;
  const raw = a['gen_ai.tool.call.result'] ?? a['gen_ai.tool.output'] ?? a.output;
  let value: unknown = raw;
  if (typeof raw === 'string') {
    try { value = JSON.parse(raw); } catch { /* plain text output */ }
  }
  const result = value && typeof value === 'object' ? value as Record<string, unknown> : {};
  const states = [a['tool.status'], a.executionStatus, a.status, a['otel.status_code'], result.status]
    .map(s => String(s ?? '').toLowerCase());
  const failure = !!a['error.type'] || !!result.error || result.is_error === true ||
    states.some(s => ['2', 'error', 'failed', 'failure', 'status_code_error', 'interrupted', 'timeout', 'timed_out', 'cancelled', 'canceled'].includes(s));
  if (failure && result.success === true) return 'conflict';
  if (failure || value === false || result.success === false || result.ok === false) return 'failure';
  if (!span.endTimeUnixNano || states.some(s => ['pending', 'running', 'started'].includes(s))) return 'unknown';
  if (result.success === true || states.some(s => ['1', 'ok', 'success', 'completed', 'succeeded'].includes(s))) return 'success';
  return 'unknown';
}

/** Projection and scoring share the same session identity. A missing ID can be
 * inherited on the dispatch path (undefined), but contradictory IDs cannot (null).
 *
 * @param span - span whose `gen_ai.conversation.id`, `agentteam.session.id`, and legacy `task.id` attributes are read
 * @returns the session id, `undefined` when the span carries none, or `null` when it carries contradictory ids
 * @remarks
 * Caller: `inTeamSession` and `teamDispatches` in this file, `packages/core/observation/application/team-evidence.ts`, `packages/core/evaluation/adapters/device-execution.ts`, `extensions/evaluation/evaluators/trajectory-judges/team-executions.ts`.
 */
export function teamSessionId(span?: ObservationSpan): string | undefined | null {
  const field = (key: string) => {
    const value = span?.attributes[key];
    if (value == null || typeof value === 'string' && !value.trim()) return undefined;
    return typeof value === 'string' && value.length <= 256 ? value : null;
  };
  const conversation = field('gen_ai.conversation.id');
  const session = field('agentteam.session.id');
  if (conversation === null || session === null || conversation && session && conversation !== session) return null;
  // Only legacy traces use task.id for the session. agentteam.task.id identifies the assignment.
  return conversation ?? session ?? field('task.id');
}

/** Only a descendant within a trace may inherit a missing session.
 *
 * @param session - session id resolved from the team leader; `null` when the leader carries contradictory ids
 * @param span - span to test
 * @returns `true` when the span carries the same session id or none at all; always `false` for a `null` session
 */
export function inTeamSession(session: ReturnType<typeof teamSessionId>, span: ObservationSpan) {
  const current = teamSessionId(span);
  return session !== null && (current === undefined || current === session);
}

/** Only a unique, verified leader dispatch can select one of several executions.
 * Keep invalid and duplicate assignments distinct from tasks with no dispatch.
 *
 * @param anchor - root span of the team leader
 * @param spans - spans of the leader Trace
 * @returns the assignee of every dispatch task, `null` for a task whose dispatch is invalid or duplicated, and an empty map when the anchor is not a team leader
 */
export function teamDispatches(anchor: ObservationSpan, spans: readonly ObservationSpan[]): ReadonlyMap<string, string | null> {
  const subject = 'openjiuwen.execution.subject.id';
  const owner = anchor.attributes[subject];
  const session = teamSessionId(anchor);
  const assignments = new Map<string, string | null>();
  if (session === null || !owner || anchor.attributes['openjiuwen.execution.subject.kind'] !== 'team_leader') return assignments;
  const index = new Map<string, ObservationSpan>();
  for (const entry of spans) {
    if (entry.traceId !== anchor.traceId) continue;
    if (index.has(entry.spanId)) return assignments;
    index.set(entry.spanId, entry);
  }
  const verified = new Set<string>();
  function reachesLeader(span: ObservationSpan) {
    const seen = new Set<string>();
    let cursor: ObservationSpan | undefined = span;
    while (cursor && cursor !== anchor && !verified.has(cursor.spanId)) {
      const row = cursor.attributes;
      if (seen.has(cursor.spanId) || row['gen_ai.operation.name'] === 'invoke_agent' ||
          !inTeamSession(session, cursor) ||
          row[subject] && row[subject] !== owner ||
          ['device.id', 'evaluation.run_id', 'evaluation.case_id', 'agentteam.team.id', 'openjiuwen.request.id']
            .some(key => row[key] && anchor.attributes[key] && row[key] !== anchor.attributes[key])) return false;
      seen.add(cursor.spanId);
      cursor = cursor.parentSpanId ? index.get(cursor.parentSpanId) : undefined;
    }
    if (!cursor) return false;
    for (const id of seen) verified.add(id);
    return true;
  }
  for (const span of index.values()) {
    const a = span.attributes;
    const task = a['agentteam.task.id'];
    const target = a['agentteam.task.assignee'];
    if (a['agentteam.task.action'] !== 'dispatch' || typeof task !== 'string' || !task.trim() ||
        a[subject] !== owner || a['agent_insight.skill.owner_unresolved'] || teamCallOutcome(span) !== 'success') continue;
    assignments.set(task, !assignments.has(task) && typeof target === 'string' && target.trim() && reachesLeader(span)
      ? target : null);
  }
  return assignments;
}

/**
 * Tests whether a child span is the execution that the dispatch of a task assigned.
 *
 * @param anchor - root span of the team leader
 * @param child - span that is expected to be the dispatched execution
 * @param spans - spans of the leader Trace
 * @returns `true` when the child belongs to the same session, is a direct child of the leader, and is the verified assignee of its task
 */
export function confirmedTeamDispatch(anchor: ObservationSpan, child: ObservationSpan, spans: readonly ObservationSpan[]) {
  const task = child.attributes['agentteam.task.id'];
  const target = child.attributes['openjiuwen.execution.subject.id'];
  return typeof task === 'string' && typeof target === 'string' && teamSessionId(child) === teamSessionId(anchor) &&
    child.attributes['openjiuwen.execution.subject.parent_id'] === anchor.attributes['openjiuwen.execution.subject.id'] &&
    teamDispatches(anchor, spans).get(task) === target;
}

/**
 * The member executions of a team run, projected from the leader Trace and the executions that belong to it.
 *
 * @remarks
 * Caller: `packages/core/observation/application/team-evidence.ts` builds it and `packages/core/observation/application/trace-bundle.ts` serializes it into a trace bundle.
 */
export interface TeamTraceProjection {
  /** Digest of the projection; it changes when a member, an execution, or a handoff changes. */
  readonly revision: string;
  /** Archive revision of the leader Trace that the projection was built from. */
  readonly traceRevision: string;
  /** `true` when the leader or a member Trace is still indexing, or the task has more member executions than were read. */
  readonly incomplete: boolean;
  /** Member executions that belong to the run. */
  readonly members: readonly {
    /** Trace id of the member execution. */
    readonly traceId: string;
    /** Archive revision of the member execution. */
    readonly revision: string;
    /** Spans of the member execution. */
    readonly spans: readonly ObservationSpan[];
  }[];
}

/**
 * Completeness of the observations that a GoalPlus goal was projected from.
 *
 * @remarks
 * `status` is `collecting` while the goal has not settled, `complete` once everything expected was observed, `partial` when categories are still missing, and `unsupported` when the source schema cannot be read.
 */
export interface GoalPlusCompleteness {
  /** State of the observation. */
  status: 'collecting' | 'complete' | 'partial' | 'unsupported';
  /** Number of Traces that the goal is expected to consist of. */
  expectedNativeExecutions: number;
  /** Number of expected Traces that were linked to an execution. */
  linkedNativeExecutions: number;
  /** Number of iterations across all candidates. */
  expectedIterations: number;
  /** Number of iterations that have settled. */
  observedIterations: number;
  /** `true` when the semantic scan has reached the goal snapshot. */
  semanticCheckpointCaughtUp: boolean;
  /** Categories of evidence that are still missing, sorted. */
  missingCategories: string[];
  /** `exact` when no link is derived, `derived` when every link is derived, `summary-only` when there is no link, and `mixed` otherwise. */
  timingFidelity: string;
  /** `bounded` or `metadata-only` for the content mode of the snapshots, and `mixed` when they differ. */
  contentFidelity: string;
}

interface GoalPlusHeader {
  goalPlusId: string;
  boundedGoal?: string | null;
  status: string;
  phase: string;
  currentRevision: number;
  observedAt: string;
  completeness: GoalPlusCompleteness;
}

/**
 * Link between a GoalPlus intent and the execution that was recorded for it.
 */
export interface GoalPlusTraceLink {
  /** `main`, `work-item:<id>`, `final-check:<id>`, or the role of an agent session. */
  role: string;
  /** `native_session_id` when the Trace was matched by its id, `pi_native_passive` for an id that starts with `goal-plus:`, and `task_name` when the Trace was matched by a unique task name. */
  linkMethod: string;
  /** `linked` when exactly one Trace matches; `ambiguous` when several match. */
  linkState: string;
  /** Execution that the intent was linked to. */
  execution: {
    /** Execution id. */
    id: string;
    /** Trace that contains the execution. */
    traceId?: string;
    /** Task that the execution belongs to; `null` when not recorded. */
    taskId?: string | null;
    /** Name of the agent that ran the execution; `null` when not recorded. */
    agentName?: string | null;
    /** Name of the sub-agent that ran the execution; `null` when not recorded. */
    subagentName?: string | null;
    /** Framework that reported the execution; `null` when not recorded. */
    framework?: string | null;
  };
}

interface GoalPlusWorkItem {
  workItemId?: string;
  id?: string;
  title?: string;
  objective?: string;
  route?: string;
  dependsOn?: string[];
  status?: string;
}

interface GoalPlusIteration {
  id: string;
  iteration: number;
  score?: number | null;
  disposition?: string | null;
  failureClass?: string | null;
  selectedModel?: string | null;
  changedFiles?: string[];
  summary?: string | null;
  hypothesis?: string | null;
}

interface GoalPlusCandidate {
  candidateId: string;
  status: string;
  selectedModel?: string | null;
  bestScore?: number | null;
  iterations: GoalPlusIteration[];
  links: GoalPlusTraceLink[];
}

interface GoalPlusRun {
  runId: string;
  state: string;
  strategy?: string | null;
  metricName?: string | null;
  metricDirection?: string | null;
  bestScore?: number | null;
  links: GoalPlusTraceLink[];
  candidates: GoalPlusCandidate[];
  agentSessions: { agentSessionId: string; links: GoalPlusTraceLink[] }[];
}

/**
 * Projection of a GoalPlus goal with its work items, runs, and Trace links.
 */
export interface GoalPlusDetail extends GoalPlusHeader {
  /** Work items of the goal. */
  workItems: GoalPlusWorkItem[];
  /** Final checks of the goal as stored in the snapshot. */
  finalChecks: unknown[];
  /** One entry per run of the goal. */
  runs: GoalPlusRun[];
  /** Trace links of the main session, the work items, and the final checks. */
  links: GoalPlusTraceLink[];
}

/**
 * Entry of the collaboration list.
 */
export interface CollaborationSummary {
  /** Id of the collaboration. */
  collaborationId: string;
  /** Number of events, or of agent sessions for a GoalPlus collaboration. */
  eventCount: number;
  /** `reported` for events that frameworks reported, and `goal-plus-semantic` for the GoalPlus projection. */
  sourceType: string;
  /** Reference to the source of the collaboration. */
  sourceRef?: string | null;
  /** Creation time as an ISO 8601 string. */
  createdAt?: string;
  /** Time of the last change as an ISO 8601 string. */
  updatedAt?: string;
}

/**
 * One agent session of a collaboration.
 */
export interface CollaborationNode {
  /** Session that the node stands for. */
  sessionId: string;
  /** Display name of the node. */
  name: string;
  /** `resolved`, `unresolved`, or `ambiguous` when the session matches several executions. */
  traceResolution: string;
  /** Trace that the session was resolved to; present only for a resolved session. */
  traceId?: string;
  /** Span that the session was resolved to; present only when the resolution is exact. */
  spanId?: string;
  /** Message that belongs to the node. */
  message?: string;
}

/**
 * One hand-over between two agent sessions.
 */
export interface CollaborationEvent {
  /** Id of the event. */
  eventId: string;
  /** Session that handed over. */
  fromSessionId: string;
  /** Session that received the hand-over. */
  toSessionId: string;
  /** Description of the hand-over. */
  description: string;
  /** Content that was handed over. */
  content?: string;
  /** Time when the hand-over was observed as an ISO 8601 string. */
  observedAt?: string;
  /** Time when the hand-over was received as an ISO 8601 string. */
  receivedAt?: string;
  /** Origin of the event, such as `trace`, `reported`, or `goal-plus-semantic`. */
  sources: string[];
  /** Locator of the event within the sending session, as reported. */
  fromLocator?: unknown;
  /** Position of the event within the Trace of the sending session. */
  fromAnchor: {
    /** `not_provided`, `waiting_trace`, `confirmed`, `ambiguous`, or `not_found`. */
    status: string;
    /** Message that the anchor refers to. */
    message?: string;
    /** Span that the anchor was resolved to. */
    spanId?: string;
    /** Position of the interaction that the anchor refers to. */
    position?: { interactionIndex: number };
    /** Candidate spans when the anchor is ambiguous. */
    candidates?: unknown[];
    /** Order of the event within its source. */
    orderIndex?: number;
  };
}

/**
 * One page of a collaboration.
 */
export interface CollaborationPage {
  /** Id of the collaboration; for a Trace-derived collaboration this is the Trace id. */
  collaborationId: string;
  /** Sessions that take part in the events of the page. */
  nodes: CollaborationNode[];
  /** Events that frameworks reported, in the order of their receipt. */
  events: CollaborationEvent[];
  /** Events that were derived from a Trace; empty for reported collaborations. */
  automaticEvents: CollaborationEvent[];
  /** Total number of events of the collaboration. */
  total: number;
  /** Offset of the next page; `null` when this is the last page. */
  nextOffset: number | null;
  /** `true` when every session of the page is resolved to a Trace. */
  resolutionComplete: boolean;
}

/**
 * One agent execution that belongs to a team run.
 */
export interface TeamExecutionRef {
  /** Trace id of the execution. */
  traceId: string;
  /** Archive revision of the Trace that holds the execution. */
  revision: string;
  /** Span id of the `invoke_agent` span that started the execution. */
  spanId: string;
  /** Subject identifier of the agent within the team. */
  subject: string;
  /** Role of the agent in the run. */
  kind: 'team_member' | 'team_leader' | 'subagent';
  /** Task whose dispatch started the execution. */
  taskId?: string;
  /** Start time of the agent invocation in nanoseconds since the Unix epoch. */
  startedAt: string;
  /** Number of spans attributed to the execution. */
  events: number;
  /** Distinct Skill names used by the attributed spans, sorted. */
  skills: string[];
  /** `true` when the invocation or an attributed span failed. */
  failed: boolean;
}

/**
 * One message that was handed over between the executions of a team run.
 */
export interface TeamHandoffRef {
  /** Trace id of the span that carries the message. */
  traceId: string;
  /** Archive revision of that Trace. */
  revision: string;
  /** Span that carries the message. */
  spanId: string;
  /** Execution, by its `invoke_agent` span, that sent or received the message. */
  executionSpanId: string;
  /** Subject identifier of that execution. */
  subject: string;
  /** Task that the message belongs to. */
  taskId?: string;
  /** Identifier of the message. */
  messageId: string;
  /** Direction as recorded; `unknown` when it is missing or the span is recorded history rather than a native span. */
  direction: 'send' | 'receive' | 'unknown';
  /** Other end of a matched send and receive pair with the same task and message. */
  peer?: { traceId: string; spanId: string; subject: string; revision: string };
}

/**
 * The executions and handoffs of one team run, as read at one revision.
 */
export interface TeamRunEvidence {
  /** Trace id of the team leader. */
  traceId: string;
  /** Archive revision of the leader Trace. */
  traceRevision: string;
  /** Digest over the members, executions, handoffs, and conflict state of the run; it changes when any of them changes. */
  revision: string;
  /** Executions of the current page; empty when `view` is `handoffs`. */
  executions: TeamExecutionRef[];
  /** Handoffs of the current page; empty when `view` is `executions`. */
  handoffs: TeamHandoffRef[];
  /** Number of executions that match the subject filter, before paging. */
  executionsTotal: number;
  /** Number of handoffs that match the subject filter, before paging. */
  handoffsTotal: number;
  /** `true` when the leader or a member Trace is still indexing, the task has more member executions than were read, or some spans could not be attributed. */
  incomplete: boolean;
  /** Number of spans that could not be attributed to an execution. */
  conflicts: number;
  /** Offset of the next page; absent when no more rows exist. */
  nextCursor?: number;
}

/**
 * Reads the executions and handoffs of a team run.
 *
 * @remarks
 * Caller: `apps/server/src/controllers/observation/observation.ts`.
 */
export interface TeamEvidenceService {
  /**
   * Reads one page of executions or handoffs.
   *
   * @param context - call context; carries the caller identity, the project and workspace scope, and an optional abort signal
   * @param traceId - Trace id of the team leader
   * @param query - page size, cursor, subject filter, view, and the expected revision; the defaults are a limit of 100 and a cursor of 0
   * @returns the evidence of the run; `nextCursor` is set when more rows exist
   * @throws {ApplicationError} OBSERVATION_FILTER_INVALID - `limit` is outside 1 to 100, `cursor` is negative or used without `revision`, or `subject` is blank or longer than 256 characters
   * @throws {ApplicationError} TRACE_SNAPSHOT_CONFLICT - `revision` does not match the current revision of the run
   * @remarks
   * Cancellation: honors `context.signal` while member executions are loaded.
   * REST: `GET /v1/projects/{projectId}/observation/team-runs/{traceId}` with an optional `/executions` or `/handoffs` suffix.
   */
  read(context: WorkspaceContext, traceId: string, query: {
    view?: 'executions' | 'handoffs'; subject?: string; cursor?: number; limit?: number; revision?: string;
  }): Promise<TeamRunEvidence>;
}

/**
 * Reads the collaboration that a Trace shows between its agent sessions.
 *
 * @remarks
 * Caller: `apps/server/src/controllers/observation/observation.ts`.
 */
export interface NativeTraceCollaborationService {
  /**
   * Returns the collaboration events that were derived from a Trace.
   *
   * @param context - call context; carries the caller identity, the project and workspace scope, and an optional abort signal
   * @param traceId - Trace id; 32 lowercase hexadecimal characters
   * @param page - zero-based offset of the first event and the page size
   * @returns one page; the events are returned in `automaticEvents` and `events` is always empty
   * @throws {ApplicationError} TRACE_NOT_FOUND - the Trace does not exist or has been deleted entirely
   * @throws {ApplicationError} TRACE_INDEXING - the Trace has been accepted but is not indexed yet; retryable
   * @throws {ApplicationError} TRACE_INDEX_FAILED - every batch of the Trace failed to index
   * @throws {ApplicationError} TRACE_ANALYTICAL_UNAVAILABLE - the analytical index could not be read; retryable
   * @throws {ApplicationError} TRACE_STORAGE_UNAVAILABLE - the transactional store did not commit; retryable
   * @remarks
   * REST: `GET /v1/projects/{projectId}/observation/traces/{traceId}/collaboration`.
   * @example
   * ```ts
   * import type { NativeTraceCollaborationService } from './observation-relationships-service';
   * import type { WorkspaceContext } from '../../foundation/common/context/call-context';
   *
   * declare const service: NativeTraceCollaborationService;
   * declare const context: WorkspaceContext;
   * declare const traceId: string;
   *
   * const page = await service.getNativeCollaboration(context, traceId, { offset: 0, limit: 100 });
   * console.log(page.total);
   * ```
   */
  getNativeCollaboration(context: WorkspaceContext, traceId: string, page: { offset: number; limit: number }): Promise<CollaborationPage>;
}

/**
 * Records and reads collaborations that frameworks report as events and session bindings.
 *
 * @remarks
 * Scope: collaborations are isolated by project, workspace, and principal.
 * Caller: `apps/server/src/controllers/observation/observation-relationships.ts`, `packages/core/observation/application/telemetry-ingestion.ts`.
 */
export interface ReportedCollaborationsService {
  /**
   * Records one reported collaboration event.
   *
   * @param context - call context; carries the caller identity, the project and workspace scope, and an optional abort signal
   * @param input - the event with its collaboration, session ids, description, and optional anchor
   * @returns the receipt; `result` is `created` or `duplicate`, `traceResolution` gives the binding state of both sessions, and `detailApiPath` is the path to read the collaboration
   * @throws {ApplicationError} OBSERVATION_RELATIONSHIP_CONFLICT - the same collaboration and event id was already recorded with different content
   * @remarks
   * Idempotency: an event that is delivered again with identical content returns `duplicate` with the time of its first receipt.
   * REST: `POST /v1/projects/{projectId}/observation/ingest/collaborations/events`.
   * @example
   * ```ts
   * import type { ReportedCollaborationsService } from './observation-relationships-service';
   * import type { WorkspaceContext } from '../../foundation/common/context/call-context';
   *
   * declare const service: ReportedCollaborationsService;
   * declare const context: WorkspaceContext;
   *
   * const receipt = await service.recordCollaboration(context, {
   *   collaborationId: 'release-1',
   *   eventId: 'event-1',
   *   fromSessionId: 'leader',
   *   toSessionId: 'worker',
   *   description: 'delegate the build',
   * });
   * console.log(receipt.result);
   * ```
   */
  recordCollaboration(context: WorkspaceContext, input: CollaborationEventInput): Promise<{
    collaborationId: string; eventId: string; result: 'created' | 'duplicate'; receivedAt: string;
    fromAnchor: CollaborationEvent['fromAnchor']; traceResolution: { from: string; to: string }; detailApiPath: string;
  }>;
  /**
   * Binds a session of a collaboration to the Trace session that holds it.
   *
   * @param context - call context; carries the caller identity, the project and workspace scope, and an optional abort signal
   * @param input - the collaboration, the reported session, and the Trace session it is bound to
   * @returns the binding with `result` and the time it was created
   * @throws {ApplicationError} OBSERVATION_RELATIONSHIP_CONFLICT - the session is already bound to another Trace session
   * @remarks
   * Idempotency: a binding that is delivered again with identical content returns `duplicate` with the time of its first receipt.
   * REST: `POST /v1/projects/{projectId}/observation/ingest/collaborations/sessions`.
   */
  bindCollaboration(context: WorkspaceContext, input: CollaborationBindingInput): Promise<CollaborationBindingInput & {
    result: 'created' | 'duplicate'; createdAt: string;
  }>;
  /**
   * Lists the reported and GoalPlus collaborations of the caller.
   *
   * @param context - call context; carries the caller identity, the project and workspace scope, and an optional abort signal
   * @param page - maximum number of collaborations and the cursor of the previous page
   * @returns one page ordered by descending time of the last change
   * @throws {ApplicationError} OBSERVATION_RELATIONSHIP_SCAN_LIMIT - more than 2000 reported collaborations exist
   * @throws {ApplicationError} OBSERVATION_CURSOR_INVALID - `cursor` was not issued for this query or points to a collaboration that no longer exists
   * @remarks
   * REST: `GET /v1/projects/{projectId}/observation/collaborations`.
   */
  listCollaborations(context: WorkspaceContext, page: { cursor?: string; limit: number }): Promise<{ items: readonly CollaborationSummary[]; nextCursor: string | null }>;
  /**
   * Returns one page of a collaboration.
   *
   * @param context - call context; carries the caller identity, the project and workspace scope, and an optional abort signal
   * @param collaborationId - id of the collaboration
   * @param page - zero-based offset of the first event and the page size
   * @returns one page of the collaboration
   * @throws {ApplicationError} OBSERVATION_RELATIONSHIP_NOT_FOUND - no collaboration with this id belongs to the caller
   * @throws {ApplicationError} GOAL_PLUS_TRACE_LOOKUP_LIMIT - paging the indexed Traces of a GoalPlus collaboration does not advance, or exceeds 2000 Traces
   * @remarks
   * REST: `GET /v1/projects/{projectId}/observation/collaborations/{collaborationId}`.
   */
  getCollaboration(context: WorkspaceContext, collaborationId: string, page: { offset: number; limit: number }): Promise<CollaborationPage>;
  /**
   * Returns the current resolution state of a collaboration.
   *
   * @param context - call context; carries the caller identity, the project and workspace scope, and an optional abort signal
   * @param collaborationId - id of the collaboration
   * @returns `resolved` when every session of the collaboration is resolved, and `pending` otherwise
   * @throws {ApplicationError} OBSERVATION_RELATIONSHIP_NOT_FOUND - no collaboration with this id belongs to the caller
   * @throws {ApplicationError} GOAL_PLUS_TRACE_LOOKUP_LIMIT - paging the indexed Traces of a GoalPlus collaboration does not advance, or exceeds 2000 Traces
   * @remarks
   * REST: `POST /v1/projects/{projectId}/observation/collaborations/relink`.
   */
  relinkCollaboration(context: WorkspaceContext, collaborationId: string): Promise<{ status: 'resolved' | 'pending'; collaborationId: string }>;
}

/**
 * Projects GoalPlus snapshots as collaborations.
 *
 * @remarks
 * Caller: `packages/core/observation/adapters/reported-collaboration-records.ts`.
 */
export interface GoalPlusCollaborationProjection {
  /**
   * Lists one collaboration per goal of every data source.
   *
   * @param context - call context; carries the caller identity, the project and workspace scope, and an optional abort signal
   * @returns the collaborations; their `sourceType` is `goal-plus-semantic`
   */
  list(context: WorkspaceContext): Promise<CollaborationSummary[]>;
  /**
   * Returns one page of a GoalPlus collaboration.
   *
   * @param context - call context; carries the caller identity, the project and workspace scope, and an optional abort signal
   * @param collaborationId - id of the form `goal-plus-` followed by 64 hexadecimal characters
   * @param page - zero-based offset of the first agent session and the page size
   * @returns the collaboration, or `undefined` when no goal produces this id
   * @throws {ApplicationError} GOAL_PLUS_TRACE_LOOKUP_LIMIT - paging the indexed Traces does not advance, or exceeds 2000 Traces
   * @remarks
   * Cancellation: honors `context.signal` before each page of indexed Traces.
   */
  detail(context: WorkspaceContext, collaborationId: string, page: { offset: number; limit: number }): Promise<CollaborationPage | undefined>;
}

/**
 * A collaboration event as a framework reports it.
 */
export interface CollaborationEventInput {
  /** Collaboration that the event belongs to; at most 128 characters. */
  readonly collaborationId: string;
  /** Event id that is unique within the collaboration; at most 128 characters. */
  readonly eventId: string;
  /** Session that handed over; at most 512 characters. */
  readonly fromSessionId: string;
  /** Session that received the hand-over; at most 512 characters. */
  readonly toSessionId: string;
  /** Description of the hand-over; at most 500 characters. */
  readonly description: string;
  /** Content that was handed over; at most 4000 characters. */
  readonly content?: string;
  /** Time when the hand-over was observed as a parseable date string. */
  readonly observedAt?: string;
  /** Locator of the event within the sending session, as reported. */
  readonly fromLocator?: import('./trace-service').ObservationValue;
}

/**
 * A session binding as a framework reports it.
 */
export interface CollaborationBindingInput {
  /** Collaboration that the session belongs to. */
  readonly collaborationId: string;
  /** Session that was reported. */
  readonly sessionId: string;
  /** Trace session that the reported session is bound to. */
  readonly traceSessionId: string;
  /** Clock that the event times of the session are based on; `unknown` when not given. */
  readonly eventClock?: 'unknown' | 'source_session' | 'synchronized';
}

/**
 * One stored snapshot of a GoalPlus data source.
 */
export interface GoalPlusSnapshot {
  /** Id of the snapshot. */
  readonly snapshotId: string;
  /** Data source that the snapshot came from. */
  readonly sourceId: string;
  /** Kind of object that the snapshot holds. */
  readonly kind: 'goal' | 'goal_event' | 'frozen_spec' | 'run' | 'candidate' | 'agent_session' | 'best' | 'report_meta';
  /** Key of the object within its kind. */
  readonly objectKey: string;
  /** Keys of the parents of the object, such as `goalId` or `runId`. */
  readonly parentKeys: Readonly<Record<string, unknown>>;
  /** Content of the object; every projected field is read from it. */
  readonly payload: Readonly<Record<string, unknown>>;
  /** Time when the object was observed, as stored by the source. */
  readonly observedAt: string;
  /** Hash of the content. */
  readonly contentHash: string;
  /** Schema version of the source; snapshots above version 1 are `unsupported`. */
  readonly sourceSchemaVersion?: number;
  /** `bounded` when the content is stored up to a limit, and `metadata-only` when only metadata is stored. */
  readonly contentMode?: 'bounded' | 'metadata-only';
}
