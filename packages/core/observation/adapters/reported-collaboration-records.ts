import { registerTransactions } from '../../foundation/storage/runtime/operation-host';
import { hasStorageUniqueConflict } from '../../foundation/storage/runtime/transaction-failure';
import { createHash } from 'node:crypto';
import type { WorkspaceContext } from '../../foundation/common/context/call-context';
import { ApplicationError } from '../../foundation/common/errors/runtime';
import { defineStatement as stmt } from '../../foundation/storage/runtime/statements';
import type { TransactionRunner, WriteSession } from '../../foundation/storage/interfaces/transactional/session';
import { observationError } from '../validation/observation-errors';
import { readObservationPage } from '../application/observation-browser-query';
import type { ObservedExecution } from '../interfaces/observation-browser-service';
import type { CollaborationBindingInput, CollaborationEvent, CollaborationEventInput, CollaborationNode, GoalPlusCollaborationProjection, ReportedCollaborationsService } from '../interfaces/observation-relationships-service';
import type { ObservationService, ObservationSpan } from '../interfaces/trace-service';

type Owner = Pick<WorkspaceContext,'projectId'|'workspaceId'|'principalId'>;
type Key = Owner & { collaborationId: string };
type DatabaseTimestamp = Date | string;
type EventRow = { body_json: string; received_at: DatabaseTimestamp; fingerprint: string };
type BindingRow = { body_json: string; created_at: DatabaseTimestamp; fingerprint: string };
type SummaryRow = { collaboration_id: string; created_at: DatabaseTimestamp; updated_at: DatabaseTimestamp; events: number };
const owner = ({ projectId, workspaceId, principalId }: Owner) => [projectId,workspaceId,principalId];
const key = (input: Key) => [...owner(input),input.collaborationId];
const columns = 'project_id,workspace_id,principal_id,collaboration_id';
const scoped = 'project_id=$1 AND workspace_id=$2 AND principal_id=$3';
const where = scoped + ' AND collaboration_id=$4';
const lock = stmt<'lock',Key,{ collaboration_id: string }>('lock','observation.collaboration.lock',
  `SELECT collaboration_id FROM observation_reported_collaborations WHERE ${where}`,key);
const exists = stmt<'read',Key,{ collaboration_id: string }>('read','observation.collaboration.exists',
  `SELECT collaboration_id FROM observation_reported_collaborations WHERE ${where}`,key);
const create = stmt<'write',Key & { time: string },never>('write','observation.collaboration.create',
  `INSERT INTO observation_reported_collaborations (${columns},created_at,updated_at) VALUES ($1,$2,$3,$4,$5,$5)`,input => [...key(input),input.time], { utcParams: [5] });
const touch = stmt<'write',Key & { time: string },never>('write','observation.collaboration.touch',
  `UPDATE observation_reported_collaborations SET updated_at=GREATEST(updated_at,$5) WHERE ${where}`,input => [...key(input),input.time]);
const summaries = stmt<'read',Owner,SummaryRow>('read','observation.collaboration.list',
  `SELECT c.collaboration_id,c.created_at,c.updated_at,(SELECT COUNT(*)::integer FROM observation_reported_collaboration_events e
    WHERE (c.project_id,c.workspace_id,c.principal_id,c.collaboration_id)=(e.project_id,e.workspace_id,e.principal_id,e.collaboration_id)) AS events
    FROM observation_reported_collaborations c
    WHERE c.project_id=$1 AND c.workspace_id=$2 AND c.principal_id=$3
    ORDER BY c.updated_at DESC,c.collaboration_id LIMIT 2001`,owner);
const findEvent = stmt<'read',Key & { eventId: string },EventRow>('read','observation.collaboration.event',
  `SELECT body_json,received_at,fingerprint FROM observation_reported_collaboration_events WHERE ${where} AND event_id=$5`,input => [...key(input),input.eventId]);
const addEvent = stmt<'write',Key & { event: CollaborationEventInput; time: string; fingerprint: string },never>('write','observation.collaboration.add-event',
  `INSERT INTO observation_reported_collaboration_events (${columns},event_id,received_at,fingerprint,body_json)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,input => [...key(input),input.event.eventId,input.time,input.fingerprint,JSON.stringify(input.event)], { utcParams: [6] });
const readEvents = stmt<'read',Key & { offset: number; limit: number },EventRow>('read','observation.collaboration.read-events',
  `SELECT body_json,received_at,fingerprint FROM observation_reported_collaboration_events WHERE ${where}
    ORDER BY received_at,event_id LIMIT $5 OFFSET $6`,input => [...key(input),input.limit,input.offset]);
const countEvents = stmt<'read',Key,{ total: number }>('read','observation.collaboration.count-events',
  `SELECT COUNT(*)::integer AS total FROM observation_reported_collaboration_events WHERE ${where}`,key);
const findBinding = stmt<'read',Key & { sessionKey: string },BindingRow>('read','observation.collaboration.binding',
  `SELECT body_json,created_at,fingerprint FROM observation_reported_collaboration_bindings WHERE ${where} AND session_key=$5`,input => [...key(input),input.sessionKey]);
const readBindings = stmt<'read',Key & { sessions: readonly string[] },BindingRow>('read','observation.collaboration.read-bindings',
  `SELECT body_json,created_at,fingerprint FROM observation_reported_collaboration_bindings WHERE ${where}
    AND ($5 OR session_key=ANY($6::varchar[])) ORDER BY created_at,session_key LIMIT 201`,
  input => [...key(input),!input.sessions.length,input.sessions]);
const addBinding = stmt<'write',Key & { binding: CollaborationBindingInput; sessionKey: string; time: string; fingerprint: string },never>(
  'write','observation.collaboration.add-binding',`INSERT INTO observation_reported_collaboration_bindings
    (${columns},session_key,created_at,fingerprint,body_json) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
  input => [...key(input),input.sessionKey,input.time,input.fingerprint,JSON.stringify(input.binding)], { utcParams: [6] });

const hash = (input: unknown) => createHash('sha256').update(JSON.stringify(input, (_, value: unknown) =>
  value && typeof value === 'object' && !Array.isArray(value)
    ? Object.fromEntries(Object.entries(value).sort(([a],[b]) => a < b ? -1 : a > b ? 1 : 0))
    : value)).digest('hex');
const duplicate = () => observationError('OBSERVATION_RELATIONSHIP_CONFLICT','conflict','The relationship ID already belongs to different data.');
const missing = () => observationError('OBSERVATION_RELATIONSHIP_NOT_FOUND','not-found','Observation relationship not found.');
const stamp = (date: DatabaseTimestamp) => new Date(date).toISOString();
const data = (value: unknown): Record<string,unknown> => value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string,unknown> : {};

function interactionTools(span: ObservationSpan) {
  const interaction = data(span.attributes.interaction);
  const calls = Array.isArray(interaction.tool_calls) ? interaction.tool_calls : [];
  const parts = Array.isArray(interaction.parts) ? interaction.parts.filter(item => data(item).type === 'tool') : [];
  return [...calls, ...parts].map(raw => {
    const item = data(raw);
    return { name: item.tool ?? item.name ?? data(item.function).name, ids: [item.id, item.callID, item.tool_call_id] };
  });
}

function matchesLocator(span: ObservationSpan, locator: Record<string, unknown>) {
  if (typeof locator.spanId === 'string') return span.spanId === locator.spanId;
  if (locator.recordType !== 'tool' || (typeof locator.name !== 'string' && typeof locator.recordId !== 'string')) return false;
  const named = (name: unknown, ids: unknown[]) =>
    (locator.name === undefined || name === locator.name) && (locator.recordId === undefined || ids.includes(locator.recordId));
  return (span.attributes['gen_ai.operation.name'] === 'execute_tool' &&
    named(span.attributes['gen_ai.tool.name'], [span.attributes['gen_ai.tool.call.id']])) ||
    interactionTools(span).some(call => named(call.name, call.ids));
}

function anchor(input: CollaborationEventInput, trace: { spans: readonly ObservationSpan[] } | undefined): CollaborationEvent['fromAnchor'] {
  if (input.fromLocator == null) return { status: 'not_provided' };
  if (!trace) return { status: 'waiting_trace' };
  const locator = data(input.fromLocator);
  const matches = trace.spans.filter(span => matchesLocator(span, locator));
  const byId = new Map(matches.map(span => [span.spanId, span]));
  const anchors = matches.filter(span => {
    if (typeof locator.spanId === 'string' || span.attributes['gen_ai.operation.name'] !== 'execute_tool' || !span.parentSpanId) return true;
    const name = span.attributes['gen_ai.tool.name'];
    const callId = span.attributes['gen_ai.tool.call.id'];
    const parent = byId.get(span.parentSpanId);
    if (!parent || typeof name !== 'string' || !name || typeof callId !== 'string' || !callId) return true;
    return !interactionTools(parent).some(call => call.name === name && call.ids.includes(callId));
  });
  if (anchors.length === 1) return { status: 'confirmed', spanId: anchors[0].spanId };
  if (anchors.length > 1) return { status: 'ambiguous', candidates: anchors.map(item => ({ spanId: item.spanId, name: item.name })) };
  return { status: 'not_found' };
}

export function createReportedCollaborationRecords(
  db: TransactionRunner<WorkspaceContext>,
  observation: Pick<ObservationService,'getTraceDetail'>,
  findTasks: (context: WorkspaceContext, ids: readonly string[]) => Promise<ReadonlyMap<string, ObservedExecution | null>>,
  now = Date.now,
  projection?: GoalPlusCollaborationProjection,
): ReportedCollaborationsService {
  const operations = registerTransactions(db, 'workspace', 'observation.collaboration');
  async function lockCollaboration(storage: WriteSession, scope: Key, time: string) {
    if (!(await storage.lockRows(lock, scope, 'exclusive')).length) await storage.execute(create, { ...scope, time });
  }
  const readGraph = operations.snapshot('read-graph', async (storage, context, collaborationId: string,
    page: { offset: number; limit: number }) => {
    const scope = { ...context, collaborationId };
    if (!(await storage.query(exists,scope)).length) throw missing();
    const events = (await storage.query(readEvents,{ ...scope, ...page })).map(row => ({
      input: JSON.parse(row.body_json) as CollaborationEventInput, receivedAt: stamp(row.received_at),
    }));
    const sessions = [...new Set(events.flatMap(({ input }) => [input.fromSessionId,input.toSessionId]))];
    const bindings = (await storage.query(readBindings,{ ...scope, sessions: sessions.map(hash) }))
      .map(row => JSON.parse(row.body_json) as CollaborationBindingInput);
    const [count] = await storage.query(countEvents,scope);
    return { events, bindings, total: count.total };
  });
  const runListCollaborations = operations.snapshot('list-collaborations', (storage, context) => storage.query(summaries,context));

  async function retryCreation<T>(operation: () => Promise<T>) {
    try { return await operation(); } catch (error) {
      if (!hasStorageUniqueConflict(error, 'observation_reported_collaborations_pkey')) throw error;
      return operation();
    }
  }
  const addReportedEvent = operations.transaction('record-event', async (storage, context,
    event: CollaborationEventInput, time: string): ReturnType<ReportedCollaborationsService['recordCollaboration']> => {
    const scope = { ...context, collaborationId: event.collaborationId };
    await lockCollaboration(storage, scope, time);
    const fingerprint = hash(event);
    const [previous] = await storage.query(findEvent,{ ...scope,eventId: event.eventId });
    if (previous && previous.fingerprint !== fingerprint) throw duplicate();
    if (!previous) {
      await storage.execute(addEvent,{ ...scope,event,time,fingerprint });
      await storage.execute(touch,{ ...scope,time });
    }
    const bindings = await storage.query(readBindings,{ ...scope,sessions: [event.fromSessionId,event.toSessionId].map(hash) });
    const bound = new Set(bindings.map(item => (JSON.parse(item.body_json) as CollaborationBindingInput).sessionId));
    return { collaborationId: event.collaborationId, eventId: event.eventId, result: previous ? 'duplicate' : 'created',
      receivedAt: previous ? stamp(previous.received_at) : time, fromAnchor: anchor(event,undefined),
      traceResolution: { from: bound.has(event.fromSessionId) ? 'pending' : 'unresolved', to: bound.has(event.toSessionId) ? 'pending' : 'unresolved' },
      detailApiPath: '/v1/projects/' + encodeURIComponent(context.projectId) + '/observation/collaborations/' + encodeURIComponent(event.collaborationId) };
  });
  const addReportedBinding = operations.transaction('bind-session', async (storage, context,
    binding: CollaborationBindingInput, time: string): ReturnType<ReportedCollaborationsService['bindCollaboration']> => {
    const scope = { ...context, collaborationId: binding.collaborationId };
    await lockCollaboration(storage, scope, time);
    const sessionKey = hash(binding.sessionId);
    const fingerprint = hash(binding);
    const [previous] = await storage.query(findBinding,{ ...scope,sessionKey });
    if (previous && previous.fingerprint !== fingerprint) throw duplicate();
    if (!previous) {
      await storage.execute(addBinding,{ ...scope,binding,sessionKey,time,fingerprint });
      await storage.execute(touch,{ ...scope,time });
    }
    return { ...binding,result: previous ? 'duplicate' : 'created',createdAt: previous ? stamp(previous.created_at) : time };
  });

  async function trace(context: WorkspaceContext, id: string) {
    try { return await observation.getTraceDetail(context,id); } catch (error) {
      if (error instanceof ApplicationError && ['TRACE_NOT_FOUND','TRACE_INDEXING'].includes(error.definition.code)) return undefined;
      throw error;
    }
  }

  async function graph(context: WorkspaceContext, collaborationId: string, page: { offset: number; limit: number }) {
    const semantic = await projection?.detail(context, collaborationId, page);
    if (semantic) return semantic;
    const { events, bindings, total } = await readGraph(context, collaborationId, page);
    const bySession = new Map(bindings.map(item => [item.sessionId,item.traceSessionId]));
    const values = [...new Set(bySession.values())];
    const traces = new Map<string,Awaited<ReturnType<typeof trace>>>();
    for (const value of values.filter(value => /^[0-9a-f]{32}$/.test(value))) traces.set(value, await trace(context,value));
    const taskIds = values.filter(value => !traces.get(value));
    const tasks = taskIds.length ? await findTasks(context,taskIds) : new Map<string,ObservedExecution | null>();
    for (const value of taskIds) {
      const found = tasks.get(value)?.traceId;
      if (found) traces.set(value, await trace(context,found));
    }
    const sessions = [...new Set([...events.flatMap(({ input }) => [input.fromSessionId,input.toSessionId]),...bySession.keys()])];
    const nodes: CollaborationNode[] = sessions.slice(0,200).map(sessionId => {
      const binding = bySession.get(sessionId);
      const value = binding ? traces.get(binding) : undefined;
      return { sessionId, name: sessionId, traceId: value?.traceId,
        traceResolution: value ? 'resolved' : binding && tasks.get(binding) === null ? 'ambiguous' : 'unresolved' };
    });
    const returned = events.map(({ input, receivedAt }) => ({
      eventId: input.eventId, fromSessionId: input.fromSessionId, toSessionId: input.toSessionId, description: input.description,
      content: input.content, observedAt: input.observedAt, receivedAt, sources: ['reported'], fromLocator: input.fromLocator,
      fromAnchor: anchor(input,traces.get(bySession.get(input.fromSessionId) ?? '')),
    }));
    return { collaborationId, nodes, events: returned, automaticEvents: [], total,
      nextOffset: page.offset + page.limit < total ? page.offset + page.limit : null,
      resolutionComplete: sessions.length <= nodes.length && nodes.every(node => node.traceResolution === 'resolved') };
  }

  return {
    recordCollaboration(context, event) {
      const time = new Date(now()).toISOString();
      return retryCreation(() => addReportedEvent(context, event, time));
    },
    bindCollaboration(context, binding) {
      const time = new Date(now()).toISOString();
      return retryCreation(() => addReportedBinding(context, binding, time));
    },
    async listCollaborations(context,page) {
      const rows = await runListCollaborations(context);
      if (rows.length > 2000) throw observationError('OBSERVATION_RELATIONSHIP_SCAN_LIMIT','unavailable','The relationship list exceeds the supported query size.');
      const items = rows.map(row => ({ collaborationId: row.collaboration_id,eventCount: row.events,
        sourceType: 'reported',sourceRef: row.collaboration_id,createdAt: stamp(row.created_at),updatedAt: stamp(row.updated_at) }));
      if (projection) items.push(...(await projection.list(context)).map(item => ({ ...item, createdAt: item.createdAt ?? '',
        updatedAt: item.updatedAt ?? '', sourceRef: item.sourceRef ?? item.collaborationId })));
      items.sort((a,b) => b.updatedAt.localeCompare(a.updatedAt) || a.collaborationId.localeCompare(b.collaborationId));
      const result = readObservationPage(context,items,page,item => item.collaborationId,page.limit);
      return { items: result.items,nextCursor: result.nextCursor ?? null };
    },
    getCollaboration: graph,
    async relinkCollaboration(context,collaborationId) {
      const result = await graph(context,collaborationId,{ offset: 0,limit: 100 });
      return { collaborationId,status: result.resolutionComplete && result.nextOffset === null ? 'resolved' : 'pending' };
    },
  };
}
