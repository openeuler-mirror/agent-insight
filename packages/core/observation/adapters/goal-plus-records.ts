import { registerTransactions } from '../../foundation/storage/runtime/operation-host';
import type { WorkspaceContext } from '../../foundation/common/context/call-context';
import { defineStatement as stmt } from '../../foundation/storage/runtime/statements';
import type { TransactionRunner } from '../../foundation/storage/interfaces/transactional/session';
import {
  collaborationIdForGoal, collaborationSessions, collectGoalSnapshots, goalPlusGoalId, goalPlusIntents, hashIdentity,
  nonempty, projectGoalPlusGoal,
  type GoalProjection, type GoalTraceIntent, type Resolution,
} from '../application/goal-plus-projection';
import { indexedExecutions } from '../application/indexed-observation';
import { observationError } from '../validation/observation-errors';
import type { ObservedExecution } from '../interfaces/observation-browser-service';
import type {
  CollaborationEvent, CollaborationNode, GoalPlusCollaborationProjection, GoalPlusSnapshot, GoalPlusTraceLink,
} from '../interfaces/observation-relationships-service';
import type { ObservationTraceDetail } from '../interfaces/trace-service';

type Owner = Pick<WorkspaceContext, 'projectId' | 'workspaceId' | 'principalId'>;
type SourceRow = { source_id: string; scan_completed_at: Date | null };
type SnapshotRow = { source_id: string; body_json: string };
const owner = ({ projectId, workspaceId, principalId }: Owner) => [projectId, workspaceId, principalId];
const ownerWhere = 'project_id=$1 AND workspace_id=$2 AND principal_id=$3';
const listSources = stmt<'read', Owner, SourceRow>('read', 'observation.goal-plus.list-sources',
  `SELECT source_id,scan_completed_at FROM observation_goal_plus_sources
    WHERE ${ownerWhere} ORDER BY last_seen_at DESC, source_id`, owner);
const readSnapshots = stmt<'read', Owner, SnapshotRow>('read', 'observation.goal-plus.latest-snapshots',
  `SELECT DISTINCT ON (source_id,kind,entity_key) source_id,body_json FROM observation_goal_plus_snapshots
    WHERE ${ownerWhere}
    ORDER BY source_id,kind,entity_key,revision DESC,observed_at DESC,snapshot_id DESC`, owner);

type ReadTracePage = (context: WorkspaceContext, page: { cursor: string; limit: number; ownReceiptsOnly: true }) =>
  Promise<{ items: readonly ObservationTraceDetail[]; nextCursor?: string }>;
type IdentifiedExecution = { execution: ObservedExecution; method: string; priority: number };

async function traceResolver(intents: readonly GoalTraceIntent[], traces: AsyncIterable<ObservationTraceDetail>) {
  const relevant = new Set(intents.flatMap(item => [...item.ids, ...(item.fallback ? [item.fallback, 'name:' + item.fallback] : [])]));
  const fallbackCounts = new Map<string, number>();
  for (const { fallback } of intents) {
    if (fallback) fallbackCounts.set(fallback, (fallbackCounts.get(fallback) ?? 0) + 1);
  }
  const matches = new Map<string, ObservedExecution[]>();
  const add = (id: string, execution: ObservedExecution) => {
    if (!relevant.has(id)) return;
    const group = matches.get(id) ?? [];
    group.push(execution);
    matches.set(id, group);
  };
  for await (const trace of traces) {
    const spans = new Map(trace.spans.map(span => [span.spanId, span.attributes]));
    for (const execution of indexedExecutions(trace)) {
      const attributes = spans.get(execution.spanId ?? trace.rootSpanId ?? '') ?? {};
      const ids = nonempty(execution.taskId, execution.executionId, attributes.executionId,
        attributes.agentSessionId, attributes['agent.session.id'], attributes['session.id'], attributes.subagentSessionId);
      for (const id of ids) add(id, execution);
      for (const name of nonempty(execution.agentName, execution.subagentName)) add('name:' + name, execution);
    }
  }

  return (intent: GoalTraceIntent): Resolution => {
    const permitted = (execution: ObservedExecution) => !intent.framework || execution.framework === intent.framework ||
      intent.framework === 'pi-agent' && ['pi', 'pi-rpc'].includes(execution.framework ?? '');
    const byId = new Map<string, IdentifiedExecution>();
    function addCandidate(execution: ObservedExecution, method: string, priority: number) {
      if (!permitted(execution)) return;
      const prior = byId.get(execution.executionId);
      if (!prior || prior.priority > priority) byId.set(execution.executionId, { execution, method, priority });
    }
    for (const id of intent.ids) {
      for (const execution of matches.get(id) ?? []) {
        const passive = !!execution.taskId?.startsWith('goal-plus:');
        addCandidate(execution, passive ? 'pi_native_passive' : 'native_session_id', passive ? 3 : 1);
      }
    }
    if (!byId.size && intent.fallback && fallbackCounts.get(intent.fallback) === 1) {
      const name = intent.fallback;
      for (const execution of [...(matches.get(name) ?? []), ...(matches.get('name:' + name) ?? [])]) addCandidate(execution, 'task_name', 4);
    }
    const all = [...byId.values()].sort((a, b) => a.priority - b.priority || a.execution.executionId.localeCompare(b.execution.executionId));
    if (!all.length) return { state: 'unresolved', links: [] };
    const candidates = all.filter(item => item.priority === all[0].priority);
    const state = candidates.length > 1 ? 'ambiguous' : 'linked';
    return { state, links: candidates.map(({ execution, method }): GoalPlusTraceLink => ({
      role: intent.role, linkMethod: method, linkState: state, execution: {
        id: execution.executionId, traceId: execution.traceId, taskId: execution.taskId, agentName: execution.agentName,
        subagentName: execution.subagentName, framework: execution.framework,
      },
    })) };
  };
}

function graphNode(sessionId: string, name: string, resolutions: Resolution[]): CollaborationNode {
  const candidates = [...new Set(resolutions.flatMap(item => item.links.flatMap(link => link.execution.traceId ?? [])))];
  const ambiguous = candidates.length > 1 || resolutions.some(item => item.state === 'ambiguous');
  return { sessionId, name, traceId: !ambiguous ? candidates[0] : undefined,
    traceResolution: ambiguous ? 'ambiguous' : candidates.length === 1 ? 'resolved' : 'unresolved' };
}

export function createGoalPlusCollaborationProjection(
  db: TransactionRunner<WorkspaceContext>,
  observation: { listIndexedTraceDetails: ReadTracePage },
): GoalPlusCollaborationProjection {
  const operations = registerTransactions(db, 'workspace', 'observation.goal');
  const runRecords = operations.snapshot('records', async (storage, context) => ({
    sources: await storage.query(listSources, context),
    snapshots: await storage.query(readSnapshots, context),
  }));

  async function records(context: WorkspaceContext) {
    const rows = await runRecords(context);
    const grouped = new Map<string, GoalPlusSnapshot[]>();
    for (const snapshot of rows.snapshots) {
      const source = grouped.get(snapshot.source_id) ?? [];
      source.push(JSON.parse(snapshot.body_json) as GoalPlusSnapshot);
      grouped.set(snapshot.source_id, source);
    }
    return rows.sources.map(row => ({
      source: { sourceId: row.source_id, scanCompletedAt: row.scan_completed_at?.toISOString() },
      rows: collectGoalSnapshots(grouped.get(row.source_id) ?? []),
    }));
  }

  async function* tracePages(context: WorkspaceContext, intents: readonly GoalTraceIntent[]) {
    if (!intents.some(item => item.ids.length || item.fallback)) return;
    let cursor = '';
    let seen = 0;
    for (;;) {
      context.signal?.throwIfAborted();
      const page = await observation.listIndexedTraceDetails(context, { cursor, limit: 50, ownReceiptsOnly: true });
      yield* page.items;
      seen += page.items.length;
      if (!page.nextCursor) return;
      if (page.nextCursor === cursor || seen >= 2000) {
        throw observationError('GOAL_PLUS_TRACE_LOOKUP_LIMIT', 'unavailable', 'The Goal Plus Trace lookup exceeded the current correlation limit.');
      }
      cursor = page.nextCursor;
    }
  }
  const resolveTraces = (context: WorkspaceContext, intents: readonly GoalTraceIntent[]) =>
    traceResolver(intents, tracePages(context, intents));

  function summarizeProjection(sourceId: string, goal: GoalProjection) {
    const main = graphNode('goal-plus:' + sourceId + ':goal:' + goal.goal.goalPlusId + ':main', 'Main', goal.main);
    const sessions = collaborationSessions(goal);
    const workers = sessions.map(session => graphNode('goal-plus:' + sourceId + ':' + session.id, session.role, [session.resolved]));
    return { main, sessions, workers };
  }

  return {
    async list(context) {
      const stored = await records(context);
      return stored.flatMap(({ rows, source }) => rows.goals.map(row => {
        const id = goalPlusGoalId(row);
        const projection = projectGoalPlusGoal(source, rows, row, () => ({ state: 'unresolved', links: [] }));
        return { collaborationId: collaborationIdForGoal(source.sourceId, id), sourceType: 'goal-plus-semantic',
          sourceRef: 'goal-plus:' + source.sourceId + ':' + id, eventCount: collaborationSessions(projection).length,
          createdAt: row.observedAt, updatedAt: row.observedAt };
      }));
    },
    async detail(context, collaborationId, page) {
      if (!/^goal-plus-[a-f0-9]{64}$/.test(collaborationId)) return undefined;
      const stored = await records(context);
      for (const { rows, source } of stored) {
        const row = rows.goals.find(goal => collaborationIdForGoal(source.sourceId, goalPlusGoalId(goal)) === collaborationId);
        if (!row) continue;
        const resolve = await resolveTraces(context, goalPlusIntents(source, rows));
        const projected = projectGoalPlusGoal(source, rows, row, resolve);
        const { main, sessions, workers } = summarizeProjection(source.sourceId, projected);
        const events = sessions.slice(page.offset, page.offset + page.limit).map((session, index): CollaborationEvent => ({
          eventId: 'gp-event-' + hashIdentity([source.sourceId, projected.goal.goalPlusId, session.runId, session.id, session.role]),
          fromSessionId: main.sessionId, toSessionId: workers[page.offset + index].sessionId,
          description: 'Goal Plus: ' + session.role, observedAt: session.observedAt, sources: ['goal-plus-semantic'],
          fromAnchor: { status: 'not_provided' },
        }));
        return { collaborationId, nodes: [main, ...workers.slice(page.offset, page.offset + page.limit)], events,
          automaticEvents: [], total: sessions.length, nextOffset: page.offset + page.limit < sessions.length ? page.offset + page.limit : null,
          resolutionComplete: [main, ...workers].every(node => node.traceResolution === 'resolved') };
      }
    },
  };
}
