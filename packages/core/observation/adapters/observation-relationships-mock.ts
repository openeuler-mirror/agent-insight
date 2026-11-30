import { ApplicationError } from '../../foundation/common/errors/runtime';
import type { WorkspaceContext } from '../../foundation/common/context/call-context';
import { observationError } from '../observation-errors';
import { readObservationPage } from '../application/observation-browser-query';
import type {
  CollaborationBindingInput, CollaborationEvent, CollaborationEventInput, GoalPlusDetail, GoalPlusSnapshot, GoalPlusSource,
  GoalPlusTraceLink, ObservationRelationshipsService,
} from '../observation-relationships-service';
import type { ObservationService } from '../trace-service';

interface ReceivedCollaboration {
  readonly createdAt: string;
  updatedAt: string;
  readonly events: Map<string, { input: CollaborationEventInput; receivedAt: string }>;
  readonly bindings: Map<string, { input: CollaborationBindingInput; createdAt: string }>;
}
interface ReceivedGoalSource {
  source: GoalPlusSource;
  readonly snapshots: Map<string, GoalPlusSnapshot>;
}
interface Scope {
  readonly receivedCollaborations: Map<string, ReceivedCollaboration>;
  readonly receivedGoals: Map<string, ReceivedGoalSource>;
  readonly observedAt: string;
  revision: number;
  traceId?: string;
  collaborationLinked: boolean;
  updatedAt: string;
}

const sourceId = 'mock-goal-source';
const goalId = 'mock-goal-release-assessment';
const runId = 'mock-goal-release-run';
const collaborationId = 'mock-collaboration-release';
const ownerSession = 'mock-planner';
const checkerSession = 'mock-release-reviewer';

const notFound = () => observationError('OBSERVATION_RELATIONSHIP_NOT_FOUND', 'not-found', 'Observation relationship not found.');

function links(scope: Scope): GoalPlusTraceLink[] {
  return scope.traceId ? [{
    role: 'assessment', linkMethod: 'mock-relink', linkState: 'linked',
    execution: { id: scope.traceId, traceId: scope.traceId, agentName: 'Mock Agent', framework: 'mock' },
  }] : [];
}

function goal(scope: Scope): GoalPlusDetail {
  const connected = links(scope);
  const candidate = {
    candidateId: 'mock-candidate-diff', status: 'completed', bestScore: .86, selectedModel: 'mock-observation-model',
    iterations: [
      { id: 'mock-iteration-baseline', iteration: 1, score: .42, disposition: 'baseline', summary: 'Collected release evidence.' },
      { id: 'mock-iteration-review', iteration: 2, score: .86, disposition: 'accepted', summary: 'Checked all required changes.' },
    ],
    links: connected,
  };
  return {
    goalPlusId: goalId, boundedGoal: 'Verify the sample release notes against recorded changes',
    status: 'completed', phase: 'review', currentRevision: scope.revision, observedAt: scope.updatedAt,
    completeness: {
      status: scope.traceId ? 'complete' : 'partial', expectedNativeExecutions: 1, linkedNativeExecutions: connected.length,
      expectedIterations: 2, observedIterations: 2, semanticCheckpointCaughtUp: true,
      missingCategories: scope.traceId ? [] : ['native-execution'], timingFidelity: 'observed', contentFidelity: 'summary',
    },
    workItems: [
      { workItemId: 'review-release', title: 'Review release notes', objective: 'Check expected changes', route: 'assessment', status: 'completed' },
      { workItemId: 'verify-links', title: 'Verify evidence', dependsOn: ['review-release'], status: 'completed' },
    ],
    finalChecks: [{ name: 'Evidence coverage', status: 'passed' }],
    runs: [{
      runId, state: 'completed', strategy: 'sample-verify', metricName: 'evidenceCoverage', metricDirection: 'maximize', bestScore: .86,
      links: connected, candidates: [candidate], agentSessions: [{ agentSessionId: ownerSession, links: connected }],
    }],
    links: connected,
  };
}

function collaborationEvents(scope: Scope): CollaborationEvent[] {
  const anchor = scope.collaborationLinked && scope.traceId
    ? { status: 'confirmed', message: 'The sample discussion is linked to an observed Trace.', position: { interactionIndex: 0 } }
    : { status: 'unresolved', message: 'A Trace can be linked after an execution is indexed.' };
  return [
    { eventId: 'mock-event-delegate', fromSessionId: ownerSession, toSessionId: checkerSession,
      description: 'Request release evidence review', content: 'Confirm each listed change against the observed run.',
      observedAt: scope.observedAt, receivedAt: scope.observedAt, sources: ['goal-plus'], fromAnchor: { ...anchor, orderIndex: 0 } },
    { eventId: 'mock-event-review', fromSessionId: checkerSession, toSessionId: ownerSession,
      description: 'Return the review findings', content: 'The release checklist contains two confirmed changes.',
      observedAt: scope.observedAt, receivedAt: scope.observedAt, sources: ['goal-plus'], fromAnchor: { ...anchor, orderIndex: 1 } },
  ];
}

function goalFromSnapshots(source: ReceivedGoalSource, id: string): GoalPlusDetail | undefined {
  const ordered = [...source.snapshots.values()].sort((left, right) => right.observedAt.localeCompare(left.observedAt));
  const state = ordered.find(snapshot => snapshot.kind === 'goal' && snapshot.objectKey === id);
  if (!state) return;
  const textual = (row: Record<string, unknown>, key: string, fallback: string) =>
    typeof row[key] === 'string' ? row[key] : fallback;
  const runs = new Map<string, GoalPlusDetail['runs'][number]>();
  for (const snapshot of ordered) {
    if (snapshot.kind !== 'run' || snapshot.parentKeys.goalId !== id || runs.has(snapshot.objectKey)) continue;
    const candidates = new Map<string, GoalPlusDetail['runs'][number]['candidates'][number]>();
    for (const candidate of ordered) {
      if (candidate.kind === 'candidate' && candidate.parentKeys.runId === snapshot.objectKey && !candidates.has(candidate.objectKey)) {
        candidates.set(candidate.objectKey, { candidateId: candidate.objectKey, status: textual(candidate.payload, 'status', 'observed'),
          iterations: [], links: [] });
      }
    }
    runs.set(snapshot.objectKey, { runId: snapshot.objectKey, state: textual(snapshot.payload, 'state', 'observed'),
      candidates: [...candidates.values()], links: [], agentSessions: [] });
  }
  return {
    goalPlusId: id, boundedGoal: textual(state.payload, 'boundedGoal', id),
    status: textual(state.payload, 'status', 'observed'), phase: textual(state.payload, 'phase', 'recorded'),
    currentRevision: typeof state.parentKeys.goalRevision === 'number' ? state.parentKeys.goalRevision : 1,
    observedAt: state.observedAt, completeness: {
      status: 'partial', expectedNativeExecutions: 0, linkedNativeExecutions: 0, expectedIterations: 0, observedIterations: 0,
      semanticCheckpointCaughtUp: false, missingCategories: ['native-execution'], timingFidelity: 'observed', contentFidelity: 'reported',
    }, workItems: [], finalChecks: [], runs: [...runs.values()], links: [],
  };
}

const summarizeGoal = (item: GoalPlusDetail, source: { sourceId: string; label?: string | null }) => {
  const { goalPlusId, boundedGoal, status, phase, currentRevision, observedAt, completeness, runs } = item;
  return { goalPlusId, boundedGoal, status, phase, currentRevision, observedAt, completeness, source,
    runs: runs.map(({ runId, state, candidates }) => ({ runId, state, candidateCount: candidates.length })) };
};

export function createObservationRelationshipsMock({
  observation, now = Date.now,
}: { observation: Pick<ObservationService, 'listTraces'> & Partial<Pick<ObservationService, 'getTraceDetail'>>; now?: () => number }): ObservationRelationshipsService {
  const scopes = new Map<string, Scope>();

  function owner(context: WorkspaceContext) {
    const key = JSON.stringify([context.projectId, context.workspaceId, context.principalId]);
    let scope = scopes.get(key);
    if (!scope) {
      const time = new Date(now()).toISOString();
      scope = { observedAt: time, revision: 1, collaborationLinked: false, updatedAt: time,
        receivedCollaborations: new Map(), receivedGoals: new Map() };
      scopes.set(key, scope);
    }
    return scope;
  }

  async function refresh(context: WorkspaceContext) {
    const scope = owner(context);
    const { items } = await observation.listTraces(context, { limit: 20, cursor: '' });
    const trace = [...items].sort((left, right) => right.timestamp.localeCompare(left.timestamp))[0];
    if (scope.traceId !== trace?.traceId) {
      scope.traceId = trace?.traceId;
      scope.revision++;
      scope.updatedAt = new Date(now()).toISOString();
    }
    scope.collaborationLinked = Boolean(scope.traceId);
    return scope;
  }

  function writableCollaboration(context: WorkspaceContext, id: string) {
    if (id === collaborationId) throw observationError('OBSERVATION_RELATIONSHIP_FIXTURE_READ_ONLY', 'conflict', 'Choose a separate collaboration ID.');
    const state = owner(context);
    let record = state.receivedCollaborations.get(id);
    if (!record) {
      const time = new Date(now()).toISOString();
      record = { events: new Map(), bindings: new Map(), createdAt: time, updatedAt: time };
      state.receivedCollaborations.set(id, record);
    }
    return record;
  }
  const duplicate = () => observationError('OBSERVATION_RELATIONSHIP_CONFLICT', 'conflict', 'The relationship ID already belongs to different data.');

  function persistedEvent(input: CollaborationEventInput, receivedAt: string): CollaborationEvent {
    return {
      eventId: input.eventId, fromSessionId: input.fromSessionId, toSessionId: input.toSessionId,
      description: input.description, content: input.content, observedAt: input.observedAt, receivedAt,
      sources: ['reported'], fromLocator: input.fromLocator, fromAnchor: {
        status: input.fromLocator ? 'candidate' : 'not_provided', message: 'The reporting source supplied this relationship.',
      },
    };
  }

  function persistedEvents(record: ReceivedCollaboration) {
    return [...record.events.values()].map(({ input, receivedAt }) => persistedEvent(input, receivedAt));
  }

  async function linkedTrace(context: WorkspaceContext, value?: string) {
    if (!value || !/^[0-9a-f]{32}$/.test(value)) return undefined;
    if (observation.getTraceDetail) {
      try { return (await observation.getTraceDetail(context, value)).traceId; }
      catch (error) {
        if (error instanceof ApplicationError && error.definition.code === 'TRACE_NOT_FOUND') return undefined;
        throw error;
      }
    }
    const page = await observation.listTraces(context, { cursor: '', limit: 200 });
    return page.items.find(row => row.traceId === value)?.traceId;
  }

  return {
    async recordCollaboration(context, input) {
      const record = writableCollaboration(context, input.collaborationId);
      const previous = record.events.get(input.eventId);
      if (previous && JSON.stringify(previous.input) !== JSON.stringify(input)) throw duplicate();
      const receivedAt = previous?.receivedAt ?? new Date(now()).toISOString();
      if (!previous) {
        record.events.set(input.eventId, { input: structuredClone(input), receivedAt });
        record.updatedAt = receivedAt;
      }
      const resolution = (session: string) => record.bindings.has(session) ? 'pending' : 'unresolved';
      const event = persistedEvent(input, receivedAt);
      return {
        collaborationId: input.collaborationId, eventId: input.eventId, result: previous ? 'duplicate' : 'created', receivedAt,
        fromAnchor: event.fromAnchor, traceResolution: { from: resolution(input.fromSessionId), to: resolution(input.toSessionId) },
        detailApiPath: '/v1/projects/' + encodeURIComponent(context.projectId) + '/observation/collaborations/' + encodeURIComponent(input.collaborationId),
      };
    },
    async bindCollaboration(context, input) {
      const record = writableCollaboration(context, input.collaborationId);
      const before = record.bindings.get(input.sessionId);
      if (before && JSON.stringify(before.input) !== JSON.stringify(input)) throw duplicate();
      const createdAt = before?.createdAt ?? new Date(now()).toISOString();
      if (!before) {
        record.bindings.set(input.sessionId, { input: structuredClone(input), createdAt });
        record.updatedAt = createdAt;
      }
      return { ...input, result: before ? 'duplicate' : 'created', createdAt };
    },
    async recordSnapshots(context, input) {
      if (input.source.sourceId === sourceId) throw observationError('OBSERVATION_RELATIONSHIP_FIXTURE_READ_ONLY', 'conflict', 'Choose a separate source ID.');
      const state = owner(context);
      const existing = state.receivedGoals.get(input.source.sourceId);
      const source = { ...input.source, lastSeenAt: input.source.lastSeenAt ?? new Date(now()).toISOString() };
      const record: ReceivedGoalSource = existing ?? { source, snapshots: new Map() };
      let count = 0;
      let duplicates = 0;
      const rejected = [...(input.invalid ?? []), ...input.snapshots.flatMap((snapshot, index) => {
        const prior = record.snapshots.get(snapshot.snapshotId);
        if (snapshot.sourceId !== input.source.sourceId || prior && prior.contentHash !== snapshot.contentHash) {
          return [{ index: input.indices?.[index] ?? index, snapshotId: snapshot.snapshotId, code: 'GOAL_PLUS_SNAPSHOT_CONFLICT', message: 'Snapshot source or content hash conflicts.' }];
        }
        if (prior) duplicates++;
        else { record.snapshots.set(snapshot.snapshotId, structuredClone(snapshot)); count++; }
        return [];
      })].sort((left, right) => left.index - right.index);
      if (count || duplicates || !input.snapshots.length && !rejected.length) {
        record.source = structuredClone(source);
        state.receivedGoals.set(input.source.sourceId, record);
      }
      return { status: !rejected.length ? 'accepted' : count || duplicates ? 'partially_accepted' : 'rejected',
        accepted: count, duplicate: duplicates, rejected, retryable: false };
    },
    async listSources(context) {
      const state = owner(context);
      return [{ sourceId, label: 'Goal Plus sample source', lastSeenAt: state.updatedAt },
        ...Array.from(state.receivedGoals.values(), item => ({ ...item.source }))];
    },
    async listGoals(context, source) {
      const state = owner(context);
      const received = [...state.receivedGoals.values()].filter(item => source === undefined || item.source.sourceId === source)
        .flatMap(item => [...new Set([...item.snapshots.values()].filter(snapshot => snapshot.kind === 'goal').map(snapshot => snapshot.objectKey))]
          .flatMap(id => { const read = goalFromSnapshots(item, id); return read ? [summarizeGoal(read, item.source)] : []; }));
      const initial = source === undefined || source === sourceId
        ? [summarizeGoal(goal(state), { sourceId, label: 'Goal Plus sample source' })] : [];
      return [...initial, ...received];
    },
    async getGoal(context, source, id) {
      const state = owner(context);
      if (source === sourceId && id === goalId) return goal(state);
      const known = state.receivedGoals.get(source);
      const read = known ? goalFromSnapshots(known, id) : undefined;
      if (!read) throw notFound();
      return read;
    },
    async getRunTrace(context, source, run) {
      const state = owner(context);
      if (source === sourceId && run === runId) return { runId, state: 'completed', executions: links(state) };
      const item = state.receivedGoals.get(source);
      const snapshot = item && [...item.snapshots.values()].find(candidate => candidate.kind === 'run' && candidate.objectKey === run);
      if (!item || !snapshot || typeof snapshot.parentKeys.goalId !== 'string') throw notFound();
      const result = goalFromSnapshots(item, snapshot.parentKeys.goalId)?.runs.find(candidate => candidate.runId === run);
      if (!result) throw notFound();
      return { runId: run, state: result.state, executions: result.links };
    },
    async relinkGoalSource(context, source) {
      if (source !== sourceId) {
        const state = owner(context);
        const item = state.receivedGoals.get(source);
        if (!item) throw notFound();
        const unresolved = [...item.snapshots.values()].filter(snapshot => snapshot.kind === 'run').length;
        return { correlation: { linked: 0, ambiguous: 0, unresolved },
          collaborationProjection: { collaborations: 0, projectedEvents: 0, linkedEndpoints: 0, ambiguousMainSessions: 0 } };
      }
      const resolved = await refresh(context);
      return {
        correlation: { linked: resolved.traceId ? 1 : 0, ambiguous: 0, unresolved: resolved.traceId ? 0 : 1 },
        collaborationProjection: {
          collaborations: 1, projectedEvents: collaborationEvents(resolved).length, linkedEndpoints: resolved.traceId ? 1 : 0, ambiguousMainSessions: 0,
        },
      };
    },
    async listCollaborations(context, page) {
      const scope = owner(context);
      const response = readObservationPage(context, [{
        collaborationId, sourceType: 'goal-plus', sourceRef: goalId, eventCount: collaborationEvents(scope).length,
        createdAt: scope.observedAt, updatedAt: scope.updatedAt,
      }, ...Array.from(scope.receivedCollaborations, ([id, record]) => ({
        collaborationId: id, sourceType: 'reported', sourceRef: id, eventCount: record.events.size, createdAt: record.createdAt, updatedAt: record.updatedAt,
      }))], page, row => row.collaborationId, page.limit);
      return { items: response.items, nextCursor: response.nextCursor ?? null };
    },
    async getCollaboration(context, id, { offset, limit }) {
      const scope = owner(context);
      if (id !== collaborationId) {
        const record = scope.receivedCollaborations.get(id);
        if (!record) throw notFound();
        const all = persistedEvents(record);
        const sessions = [...new Set([...record.bindings.keys(), ...all.flatMap(event => [event.fromSessionId, event.toSessionId])])];
        const nodes = await Promise.all(sessions.map(async sessionId => {
          const traceId = await linkedTrace(context, record.bindings.get(sessionId)?.input.traceSessionId);
          return { sessionId, name: sessionId, traceResolution: traceId ? 'resolved' : 'unresolved', traceId };
        }));
        return { collaborationId: id, nodes, events: all.slice(offset, offset + limit), automaticEvents: [],
          total: all.length, nextOffset: offset + limit < all.length ? offset + limit : null,
          resolutionComplete: nodes.every(node => node.traceResolution === 'resolved') };
      }
      const all = collaborationEvents(scope);
      return {
        collaborationId, total: all.length, nextOffset: offset + limit < all.length ? offset + limit : null,
        resolutionComplete: scope.collaborationLinked,
        nodes: [
          { sessionId: ownerSession, name: 'Planning Agent', traceResolution: scope.traceId ? 'resolved' : 'unresolved', traceId: scope.traceId },
          { sessionId: checkerSession, name: 'Release Reviewer', traceResolution: scope.collaborationLinked ? 'resolved' : 'unresolved',
            message: 'Review event evidence is stored with this sample collaboration.' },
        ],
        events: all.slice(offset, offset + limit), automaticEvents: [],
      };
    },
    async relinkCollaboration(context, id) {
      if (id === collaborationId) await refresh(context);
      else if (!owner(context).receivedCollaborations.has(id)) throw notFound();
      return { status: 'resolved', collaborationId: id };
    },
  };
}
