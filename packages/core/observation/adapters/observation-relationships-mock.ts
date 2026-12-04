import { ApplicationError } from '../../foundation/common/errors/runtime';
import type { WorkspaceContext } from '../../foundation/common/context/call-context';
import { observationError } from '../validation/observation-errors';
import { readObservationPage } from '../application/observation-browser-query';
import type {
  CollaborationBindingInput, CollaborationEvent, CollaborationEventInput, ReportedCollaborationsService,
} from '../interfaces/observation-relationships-service';
import type { ObservationService } from '../interfaces/trace-service';

interface ReceivedCollaboration {
  readonly createdAt: string;
  updatedAt: string;
  readonly events: Map<string, { input: CollaborationEventInput; receivedAt: string }>;
  readonly bindings: Map<string, { input: CollaborationBindingInput; createdAt: string }>;
}
interface Scope {
  readonly receivedCollaborations: Map<string, ReceivedCollaboration>;
  readonly observedAt: string;
  traceId?: string;
  collaborationLinked: boolean;
  updatedAt: string;
}

const collaborationId = 'mock-collaboration-release';
const ownerSession = 'mock-planner';
const checkerSession = 'mock-release-reviewer';

const notFound = () => observationError('OBSERVATION_RELATIONSHIP_NOT_FOUND', 'not-found', 'Observation relationship not found.');

function collaborationEvents(scope: Scope): CollaborationEvent[] {
  const anchor = scope.collaborationLinked && scope.traceId
    ? { status: 'confirmed', message: 'The sample discussion is linked to an observed Trace.', position: { interactionIndex: 0 } }
    : { status: 'unresolved', message: 'A Trace can be linked after an execution is indexed.' };
  return [
    { eventId: 'mock-event-delegate', fromSessionId: ownerSession, toSessionId: checkerSession,
      description: 'Request release evidence review', content: 'Confirm each listed change against the observed run.',
      observedAt: scope.observedAt, receivedAt: scope.observedAt, sources: ['reported'], fromAnchor: { ...anchor, orderIndex: 0 } },
    { eventId: 'mock-event-review', fromSessionId: checkerSession, toSessionId: ownerSession,
      description: 'Return the review findings', content: 'The release checklist contains two confirmed changes.',
      observedAt: scope.observedAt, receivedAt: scope.observedAt, sources: ['reported'], fromAnchor: { ...anchor, orderIndex: 1 } },
  ];
}

export function createObservationRelationshipsMock({
  observation, now = Date.now,
}: { observation: Pick<ObservationService, 'listTraces'> & Partial<Pick<ObservationService, 'getTraceDetail'>>; now?: () => number }): ReportedCollaborationsService {
  const scopes = new Map<string, Scope>();

  function owner(context: WorkspaceContext) {
    const key = JSON.stringify([context.projectId, context.workspaceId, context.principalId]);
    let scope = scopes.get(key);
    if (!scope) {
      const time = new Date(now()).toISOString();
      scope = { observedAt: time, collaborationLinked: false, updatedAt: time,
        receivedCollaborations: new Map() };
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
    async listCollaborations(context, page) {
      const scope = owner(context);
      const response = readObservationPage(context, [{
        collaborationId, sourceType: 'reported', sourceRef: collaborationId, eventCount: collaborationEvents(scope).length,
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
