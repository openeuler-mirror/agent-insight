import type { ObservationSpan } from './trace-service';
import type { WorkspaceContext } from '../../foundation/common/context/call-context';

/** A failed or unfinished dispatch cannot bind an independent execution to a team.
 * Recheck at scoring time as well, since historical projections may contain unverified members. */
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
 * inherited on the dispatch path (undefined), but contradictory IDs cannot (null). */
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

/** Only a descendant within a trace may inherit a missing session. */
export function inTeamSession(session: ReturnType<typeof teamSessionId>, span: ObservationSpan) {
  const current = teamSessionId(span);
  return session !== null && (current === undefined || current === session);
}

/** Only a unique, verified leader dispatch can select one of several executions.
 * Keep invalid and duplicate assignments distinct from tasks with no dispatch. */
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

export function confirmedTeamDispatch(anchor: ObservationSpan, child: ObservationSpan, spans: readonly ObservationSpan[]) {
  const task = child.attributes['agentteam.task.id'];
  const target = child.attributes['openjiuwen.execution.subject.id'];
  return typeof task === 'string' && typeof target === 'string' && teamSessionId(child) === teamSessionId(anchor) &&
    child.attributes['openjiuwen.execution.subject.parent_id'] === anchor.attributes['openjiuwen.execution.subject.id'] &&
    teamDispatches(anchor, spans).get(task) === target;
}

export interface TeamTraceProjection {
  readonly revision: string;
  readonly traceRevision: string;
  readonly incomplete: boolean;
  readonly members: readonly {
    readonly traceId: string;
    readonly revision: string;
    readonly spans: readonly ObservationSpan[];
  }[];
}

export interface GoalPlusCompleteness {
  status: 'collecting' | 'complete' | 'partial' | 'unsupported';
  expectedNativeExecutions: number;
  linkedNativeExecutions: number;
  expectedIterations: number;
  observedIterations: number;
  semanticCheckpointCaughtUp: boolean;
  missingCategories: string[];
  timingFidelity: string;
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

export interface GoalPlusTraceLink {
  role: string;
  linkMethod: string;
  linkState: string;
  execution: {
    id: string;
    traceId?: string;
    taskId?: string | null;
    agentName?: string | null;
    subagentName?: string | null;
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

export interface GoalPlusDetail extends GoalPlusHeader {
  workItems: GoalPlusWorkItem[];
  finalChecks: unknown[];
  runs: GoalPlusRun[];
  links: GoalPlusTraceLink[];
}

export interface CollaborationSummary {
  collaborationId: string;
  eventCount: number;
  sourceType: string;
  sourceRef?: string | null;
  createdAt?: string;
  updatedAt?: string;
}

export interface CollaborationNode {
  sessionId: string;
  name: string;
  traceResolution: string;
  traceId?: string;
  spanId?: string;
  message?: string;
}

export interface CollaborationEvent {
  eventId: string;
  fromSessionId: string;
  toSessionId: string;
  description: string;
  content?: string;
  observedAt?: string;
  receivedAt?: string;
  sources: string[];
  fromLocator?: unknown;
  fromAnchor: {
    status: string;
    message?: string;
    spanId?: string;
    position?: { interactionIndex: number };
    candidates?: unknown[];
    orderIndex?: number;
  };
}

export interface CollaborationPage {
  collaborationId: string;
  nodes: CollaborationNode[];
  events: CollaborationEvent[];
  automaticEvents: CollaborationEvent[];
  total: number;
  nextOffset: number | null;
  resolutionComplete: boolean;
}

export interface TeamExecutionRef {
  traceId: string;
  revision: string;
  spanId: string;
  subject: string;
  kind: 'team_member' | 'team_leader' | 'subagent';
  taskId?: string;
  startedAt: string;
  events: number;
  skills: string[];
  failed: boolean;
}
export interface TeamHandoffRef {
  traceId: string;
  revision: string;
  spanId: string;
  executionSpanId: string;
  subject: string;
  taskId?: string;
  messageId: string;
  direction: 'send' | 'receive' | 'unknown';
  peer?: { traceId: string; spanId: string; subject: string; revision: string };
}
export interface TeamRunEvidence {
  traceId: string;
  traceRevision: string;
  revision: string;
  executions: TeamExecutionRef[];
  handoffs: TeamHandoffRef[];
  executionsTotal: number;
  handoffsTotal: number;
  incomplete: boolean;
  conflicts: number;
  nextCursor?: number;
}
export interface TeamEvidenceService {
  read(context: WorkspaceContext, traceId: string, query: {
    view?: 'executions' | 'handoffs'; subject?: string; cursor?: number; limit?: number; revision?: string;
  }): Promise<TeamRunEvidence>;
}

export interface NativeTraceCollaborationService {
  getNativeCollaboration(context: WorkspaceContext, traceId: string, page: { offset: number; limit: number }): Promise<CollaborationPage>;
}

export interface ReportedCollaborationsService {
  recordCollaboration(context: WorkspaceContext, input: CollaborationEventInput): Promise<{
    collaborationId: string; eventId: string; result: 'created' | 'duplicate'; receivedAt: string;
    fromAnchor: CollaborationEvent['fromAnchor']; traceResolution: { from: string; to: string }; detailApiPath: string;
  }>;
  bindCollaboration(context: WorkspaceContext, input: CollaborationBindingInput): Promise<CollaborationBindingInput & {
    result: 'created' | 'duplicate'; createdAt: string;
  }>;
  listCollaborations(context: WorkspaceContext, page: { cursor?: string; limit: number }): Promise<{ items: readonly CollaborationSummary[]; nextCursor: string | null }>;
  getCollaboration(context: WorkspaceContext, collaborationId: string, page: { offset: number; limit: number }): Promise<CollaborationPage>;
  relinkCollaboration(context: WorkspaceContext, collaborationId: string): Promise<{ status: 'resolved' | 'pending'; collaborationId: string }>;
}

export interface GoalPlusCollaborationProjection {
  list(context: WorkspaceContext): Promise<CollaborationSummary[]>;
  detail(context: WorkspaceContext, collaborationId: string, page: { offset: number; limit: number }): Promise<CollaborationPage | undefined>;
}

export interface CollaborationEventInput {
  readonly collaborationId: string;
  readonly eventId: string;
  readonly fromSessionId: string;
  readonly toSessionId: string;
  readonly description: string;
  readonly content?: string;
  readonly observedAt?: string;
  readonly fromLocator?: import('./trace-service').ObservationValue;
}

export interface CollaborationBindingInput {
  readonly collaborationId: string;
  readonly sessionId: string;
  readonly traceSessionId: string;
  readonly eventClock?: 'unknown' | 'source_session' | 'synchronized';
}

export interface GoalPlusSnapshot {
  readonly snapshotId: string;
  readonly sourceId: string;
  readonly kind: 'goal' | 'goal_event' | 'frozen_spec' | 'run' | 'candidate' | 'agent_session' | 'best' | 'report_meta';
  readonly objectKey: string;
  readonly parentKeys: Readonly<Record<string, unknown>>;
  readonly payload: Readonly<Record<string, unknown>>;
  readonly observedAt: string;
  readonly contentHash: string;
  readonly sourceSchemaVersion?: number;
  readonly contentMode?: 'bounded' | 'metadata-only';
}
