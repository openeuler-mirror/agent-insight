import { registerTransactions } from '../../foundation/storage/operation-host';
import { hasStorageUniqueConflict } from '../../foundation/storage/transaction-failure';
import type { WorkspaceContext } from '../../foundation/common/context/call-context';
import { defineStatement as stmt } from '../../foundation/storage/statements';
import type { TransactionRunner } from '../../foundation/storage/storage-interfaces/transaction-session';
import {
  collaborationIdForGoal, collaborationSessions, collectGoalSnapshots, goalPlusGoalId, goalPlusIntents, goalPlusRunId, hashIdentity,
  nonempty, projectGoalPlusGoal, projectGoalPlusRun, record, sanitizeGoalPlusPayload, sanitizeGoalPlusText, snapshotEntity, snapshotRevision,
  type GoalProjection, type GoalTraceIntent, type Resolution,
} from '../application/goal-plus-projection';
import { indexedExecutions } from '../application/indexed-observation';
import { observationError } from '../observation-errors';
import type { ObservedExecution } from '../observation-browser-service';
import type {
  CollaborationEvent, CollaborationNode, GoalPlusCollaborationProjection, GoalPlusObservationService, GoalPlusRelink,
  GoalPlusSnapshot, GoalPlusSnapshotBatch, GoalPlusSnapshotIssue, GoalPlusSource, GoalPlusTraceLink,
} from '../observation-relationships-service';
import type { ObservationTraceDetail } from '../trace-service';

type Owner = Pick<WorkspaceContext, 'projectId' | 'workspaceId' | 'principalId'>;
type SourceKey = Owner & { sourceId: string };
type SourceSelector = Owner & { sourceId?: string };
type SourceRow = { source_id: string; workspace_fingerprint: string; label: string | null; last_seen_at: Date; scan_completed_at: Date | null };
type SnapshotRow = { source_id: string; body_json: string };
const owner = ({ projectId, workspaceId, principalId }: Owner) => [projectId, workspaceId, principalId];
const key = (scope: SourceKey) => [...owner(scope), scope.sourceId];
const columns = 'project_id,workspace_id,principal_id,source_id';
const ownerWhere = 'project_id=$1 AND workspace_id=$2 AND principal_id=$3';
const sourceWhere = ownerWhere + ' AND source_id=$4';
const lockSource = stmt<'lock', SourceKey, SourceRow>('lock', 'observation.goal-plus.lock-source',
  'SELECT source_id,workspace_fingerprint,label,last_seen_at,scan_completed_at FROM observation_goal_plus_sources WHERE ' + sourceWhere, key);
const addSource = stmt<'write', SourceKey & { fingerprint: string; version: string; at: string }, never>('write', 'observation.goal-plus.add-source',
  `INSERT INTO observation_goal_plus_sources (${columns},workspace_fingerprint,collector_version,last_seen_at)
    VALUES ($1,$2,$3,$4,$5,$6,$7)`, input => [...key(input), input.fingerprint, input.version, input.at]);
const updateSource = stmt<'write', SourceKey & { version: string; label?: string; at: string; checkpoint?: string; semantic?: string }, never>(
  'write', 'observation.goal-plus.update-source',
  `UPDATE observation_goal_plus_sources SET collector_version=$5,label=COALESCE($6,label),
    last_seen_at=GREATEST(last_seen_at,$7::timestamptz),scan_completed_at=GREATEST(scan_completed_at,$8::timestamptz),
    semantic_checkpoint_json=CASE WHEN $8::timestamptz IS NULL OR scan_completed_at IS NULL OR $8::timestamptz >= scan_completed_at
      THEN COALESCE($9,semantic_checkpoint_json) ELSE semantic_checkpoint_json END
    WHERE ${sourceWhere}`, input => [...key(input), input.version, input.label, input.at, input.checkpoint, input.semantic]);
const listSources = stmt<'read', SourceSelector, SourceRow>('read', 'observation.goal-plus.list-sources',
  `SELECT source_id,workspace_fingerprint,label,last_seen_at,scan_completed_at FROM observation_goal_plus_sources
    WHERE ${ownerWhere} AND ($4::varchar IS NULL OR source_id=$4) ORDER BY last_seen_at DESC, source_id`,
  input => [...owner(input), input.sourceId]);
const hasSnapshot = stmt<'read', SourceKey & { snapshotId: string }, { snapshot_id: string }>('read', 'observation.goal-plus.has-snapshot',
  'SELECT snapshot_id FROM observation_goal_plus_snapshots WHERE ' + sourceWhere + ' AND snapshot_id=$5',
  input => [...key(input), input.snapshotId]);
const addSnapshot = stmt<'write', SourceKey & { snapshot: GoalPlusSnapshot }, never>('write', 'observation.goal-plus.add-snapshot',
  `INSERT INTO observation_goal_plus_snapshots (${columns},snapshot_id,kind,entity_key,revision,observed_at,body_json)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
  ({ snapshot, ...scope }) => [...key(scope), snapshot.snapshotId, snapshot.kind, snapshotEntity(snapshot),
    snapshotRevision(snapshot), snapshot.observedAt, JSON.stringify(snapshot)]);
const readSnapshots = stmt<'read', SourceSelector, SnapshotRow>('read', 'observation.goal-plus.latest-snapshots',
  `SELECT DISTINCT ON (source_id,kind,entity_key) source_id,body_json FROM observation_goal_plus_snapshots
    WHERE ${ownerWhere} AND ($4::varchar IS NULL OR source_id=$4)
    ORDER BY source_id,kind,entity_key,revision DESC,observed_at DESC,snapshot_id DESC`, input => [...owner(input), input.sourceId]);

const notFound = () => observationError('GOAL_PLUS_RECORD_NOT_FOUND', 'not-found', 'Goal Plus source, goal or run was not found.');
const invalidSource = () => observationError('GOAL_PLUS_SOURCE_INVALID', 'invalid-input', 'Provide the Goal Plus workspace fingerprint and collector version.');
const conflictingSource = () => observationError('GOAL_PLUS_SOURCE_CONFLICT', 'conflict', 'This Goal Plus source ID is already bound to another workspace fingerprint.');
const sourceView = (row: SourceRow): GoalPlusSource => ({
  sourceId: row.source_id, label: row.label, lastSeenAt: row.last_seen_at.toISOString(),
});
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

export function createGoalPlusRecords(
  db: TransactionRunner<WorkspaceContext>,
  observation: { listIndexedTraceDetails: ReadTracePage },
  now = Date.now,
): GoalPlusObservationService & { collaborations: GoalPlusCollaborationProjection } {
  const operations = registerTransactions(db, 'workspace', 'observation.goal');
  const runRecords = operations.snapshot('records', async (storage, context, sourceId: string | undefined) => ({
    sources: await storage.query(listSources, { ...context, sourceId }),
    snapshots: await storage.query(readSnapshots, { ...context, sourceId }),
  }));
  const recordSnapshots = operations.transaction('record-snapshots', async (storage, context, input: GoalPlusSnapshotBatch,
    fingerprint: string, version: string, at: string, rejected: readonly GoalPlusSnapshotIssue[]) => {
    const scope = { ...context, sourceId: input.source.sourceId };
    const [source] = await storage.lockRows(lockSource, scope, 'exclusive');
    if (source && source.workspace_fingerprint !== fingerprint) throw conflictingSource();
    if (!source) await storage.execute(addSource, { ...scope, fingerprint, version, at });
    let accepted = 0;
    let duplicate = 0;
    const issues = [...rejected];
    for (const [index, snapshot] of input.snapshots.entries()) {
      if (snapshot.sourceId !== scope.sourceId) {
        issues.push({ index: input.indices?.[index] ?? index, snapshotId: snapshot.snapshotId,
          code: 'GOAL_PLUS_SOURCE_MISMATCH', message: 'Snapshot source differs from the batch source.' });
        continue;
      }
      if ((await storage.query(hasSnapshot, { ...scope, snapshotId: snapshot.snapshotId })).length) {
        duplicate++;
        continue;
      }
      await storage.execute(addSnapshot, { ...scope, snapshot: { ...snapshot, payload: record(sanitizeGoalPlusPayload(snapshot.payload)) } });
      accepted++;
    }
    const checkpoint = issues.length ? undefined : input.source.lastSeenAt;
    const semantic = issues.length ? undefined : input.source.semanticCheckpoint;
    await storage.execute(updateSource, { ...scope, version, at,
      label: input.source.label ? sanitizeGoalPlusText(input.source.label, 160) : undefined, checkpoint,
      semantic: semantic ? JSON.stringify(sanitizeGoalPlusPayload(semantic)) : undefined,
    });
    return { accepted, duplicate, rejected: issues.sort((a, b) => a.index - b.index) };
  });
  const runListSources = operations.snapshot('list-sources', async (storage, context) => (await storage.query(listSources, context)).map(sourceView));

  async function records(context: WorkspaceContext, sourceId?: string) {
    const rows = await runRecords(context, sourceId);
    const grouped = new Map<string, GoalPlusSnapshot[]>();
    for (const snapshot of rows.snapshots) {
      const source = grouped.get(snapshot.source_id) ?? [];
      source.push(JSON.parse(snapshot.body_json) as GoalPlusSnapshot);
      grouped.set(snapshot.source_id, source);
    }
    return rows.sources.map(row => ({
      source: sourceView(row), scanCompletedAt: row.scan_completed_at?.toISOString(),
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

  async function projections(context: WorkspaceContext, sourceId?: string, goalId?: string) {
    const stored = await records(context, sourceId);
    const items = stored.map(({ source, rows, scanCompletedAt }) => ({
      source, rows, selected: rows.goals.filter(goal => !goalId || goalPlusGoalId(goal) === goalId),
      scope: { sourceId: source.sourceId, scanCompletedAt },
    }));
    const intents = items.flatMap(item => item.selected.length ? goalPlusIntents(item.scope, item.rows) : []);
    const resolve = await resolveTraces(context, intents);
    return { sourceExists: stored.length > 0, items: items.flatMap(({ source, rows, selected, scope }) => selected
      .map(goal => ({ source, projected: projectGoalPlusGoal(scope, rows, goal, resolve) }))) };
  }

  function summarizeProjection(sourceId: string, goal: GoalProjection) {
    const main = graphNode('goal-plus:' + sourceId + ':goal:' + goal.goal.goalPlusId + ':main', 'Main', goal.main);
    const sessions = collaborationSessions(goal);
    const workers = sessions.map(session => graphNode('goal-plus:' + sourceId + ':' + session.id, session.role, [session.resolved]));
    return { main, sessions, workers };
  }

  async function relinkGoalSource(context: WorkspaceContext, sourceId: string): Promise<GoalPlusRelink> {
    const { sourceExists, items } = await projections(context, sourceId);
    if (!sourceExists) throw notFound();
    const result: GoalPlusRelink = {
      correlation: { linked: 0, ambiguous: 0, unresolved: 0 },
      collaborationProjection: { collaborations: items.length, projectedEvents: 0, linkedEndpoints: 0, ambiguousMainSessions: 0 },
    };
    for (const { projected } of items) {
      for (const item of projected.resolutions) result.correlation[item.state]++;
      const { main, workers } = summarizeProjection(sourceId, projected);
      result.collaborationProjection.projectedEvents += workers.length;
      result.collaborationProjection.linkedEndpoints += Number(main.traceResolution === 'resolved') * workers.length +
        workers.filter(node => node.traceResolution === 'resolved').length;
      result.collaborationProjection.ambiguousMainSessions += Number(main.traceResolution === 'ambiguous');
    }
    return result;
  }

  return {
    async recordSnapshots(context, input) {
      const fingerprint = input.source.workspaceFingerprint;
      const version = input.source.collectorVersion;
      if (!fingerprint || !version) throw invalidSource();
      const rejected = [...(input.invalid ?? [])];
      if (rejected.length && !input.snapshots.length) return { status: 'rejected', accepted: 0, duplicate: 0, rejected, retryable: false };
      const at = new Date(now()).toISOString();
      const operation = () => recordSnapshots(context, input, fingerprint, version, at, rejected);
      const result = await operation().catch(error => {
        if (!hasStorageUniqueConflict(error, 'observation_goal_plus_sources_pkey')) throw error;
        return operation();
      });
      return { ...result, status: result.rejected.length ? result.accepted || result.duplicate ? 'partially_accepted' : 'rejected' : 'accepted', retryable: false };
    },
    async listSources(context) {
      return runListSources(context);
    },
    async listGoals(context, sourceId) {
      const { items } = await projections(context, sourceId);
      return items.map(({ source, projected }) => {
        const { goalPlusId, boundedGoal, status, phase, currentRevision, observedAt, completeness, runs } = projected.goal;
        return { goalPlusId, boundedGoal, status, phase, currentRevision, observedAt, completeness, source,
          runs: runs.map(run => ({ runId: run.runId, state: run.state, candidateCount: run.candidates.length })) };
      }).sort((a, b) => b.observedAt.localeCompare(a.observedAt) || a.goalPlusId.localeCompare(b.goalPlusId));
    },
    async getGoal(context, sourceId, goalId) {
      const { items } = await projections(context, sourceId, goalId);
      if (!items.length) throw notFound();
      return items[0].projected.goal;
    },
    async getRunTrace(context, sourceId, id) {
      const [stored] = await records(context, sourceId);
      const run = stored?.rows.runs.find(item => goalPlusRunId(item) === id);
      if (!stored || !run) throw notFound();
      const scope = { sourceId, scanCompletedAt: stored.scanCompletedAt };
      const resolve = await resolveTraces(context, goalPlusIntents(scope, stored.rows));
      const { run: projected } = projectGoalPlusRun(scope, stored.rows, run, resolve);
      const executions = new Map(projected.links.map(item => [item.execution.id, item]));
      return { runId: id, state: projected.state, executions: [...executions.values()] };
    },
    relinkGoalSource,
    collaborations: {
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
    },
  };
}
