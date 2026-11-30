import type { WorkspaceContext } from '../foundation/common/context/call-context';

export interface GoalPlusSource {
  sourceId: string;
  label?: string | null;
  lastSeenAt: string;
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

export interface GoalPlusSummary extends GoalPlusHeader {
  source: { sourceId: string; label?: string | null };
  runs: { runId: string; state: string; candidateCount: number }[];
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

export interface GoalPlusRunTrace {
  runId: string;
  state: string;
  executions: GoalPlusTraceLink[];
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

export interface NativeTraceCollaborationService {
  getNativeCollaboration(context: WorkspaceContext, traceId: string, page: { offset: number; limit: number }): Promise<CollaborationPage>;
}

export interface GoalPlusRelink {
  readonly correlation: { linked: number; ambiguous: number; unresolved: number };
  readonly collaborationProjection: { collaborations: number; projectedEvents: number; linkedEndpoints: number; ambiguousMainSessions: number };
}

export interface ObservationRelationshipsService {
  recordCollaboration(context: WorkspaceContext, input: CollaborationEventInput): Promise<{
    collaborationId: string; eventId: string; result: 'created' | 'duplicate'; receivedAt: string;
    fromAnchor: CollaborationEvent['fromAnchor']; traceResolution: { from: string; to: string }; detailApiPath: string;
  }>;
  bindCollaboration(context: WorkspaceContext, input: CollaborationBindingInput): Promise<CollaborationBindingInput & {
    result: 'created' | 'duplicate'; createdAt: string;
  }>;
  recordSnapshots(context: WorkspaceContext, input: GoalPlusSnapshotBatch): Promise<GoalPlusSnapshotReceipt>;
  listSources(context: WorkspaceContext): Promise<GoalPlusSource[]>;
  listGoals(context: WorkspaceContext, sourceId?: string): Promise<GoalPlusSummary[]>;
  getGoal(context: WorkspaceContext, sourceId: string, goalId: string): Promise<GoalPlusDetail>;
  getRunTrace(context: WorkspaceContext, sourceId: string, runId: string): Promise<GoalPlusRunTrace>;
  relinkGoalSource(context: WorkspaceContext, sourceId: string): Promise<GoalPlusRelink>;
  listCollaborations(context: WorkspaceContext, page: { cursor?: string; limit: number }): Promise<{ items: readonly CollaborationSummary[]; nextCursor: string | null }>;
  getCollaboration(context: WorkspaceContext, collaborationId: string, page: { offset: number; limit: number }): Promise<CollaborationPage>;
  relinkCollaboration(context: WorkspaceContext, collaborationId: string): Promise<{ status: 'resolved' | 'pending'; collaborationId: string }>;
}

export type ReportedCollaborationsService = Pick<ObservationRelationshipsService,
  'recordCollaboration' | 'bindCollaboration' | 'listCollaborations' | 'getCollaboration' | 'relinkCollaboration'>;
export interface GoalPlusCollaborationProjection {
  list(context: WorkspaceContext): Promise<CollaborationSummary[]>;
  detail(context: WorkspaceContext, collaborationId: string, page: { offset: number; limit: number }): Promise<CollaborationPage | undefined>;
}

export type GoalPlusObservationService = Pick<ObservationRelationshipsService,
  'recordSnapshots' | 'listSources' | 'listGoals' | 'getGoal' | 'getRunTrace' | 'relinkGoalSource'>;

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

export interface GoalPlusSnapshotIssue {
  readonly index: number;
  readonly snapshotId?: string;
  readonly code: string;
  readonly message: string;
}

export interface GoalPlusSnapshotBatch {
  readonly source: Omit<GoalPlusSource, 'lastSeenAt'> & {
    readonly lastSeenAt?: string;
    readonly workspaceFingerprint?: string;
    readonly collectorVersion?: string;
    readonly semanticCheckpoint?: Readonly<Record<string, unknown>>;
  };
  readonly snapshots: readonly GoalPlusSnapshot[];
  readonly indices?: readonly number[];
  readonly invalid?: readonly GoalPlusSnapshotIssue[];
}

export interface GoalPlusSnapshotReceipt {
  readonly status: 'accepted' | 'partially_accepted' | 'rejected';
  readonly accepted: number;
  readonly duplicate: number;
  readonly rejected: readonly GoalPlusSnapshotIssue[];
  readonly retryable: boolean;
  readonly correlation?: GoalPlusRelink['correlation'];
  readonly collaborationProjection?: GoalPlusRelink['collaborationProjection'];
}
