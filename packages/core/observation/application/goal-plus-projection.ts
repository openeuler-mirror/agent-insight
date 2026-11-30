import { createHash } from 'node:crypto';
import type { GoalPlusDetail, GoalPlusSnapshot, GoalPlusTraceLink } from '../observation-relationships-service';

type Row = Readonly<Record<string, unknown>>;
type Run = GoalPlusDetail['runs'][number];
type Candidate = Run['candidates'][number];

const secretField = /(?:^|[-_.])(api[-_]?key|authorization|token|secret|password|passwd|private[-_]?key|cookie|hidden[-_]?(?:gold|grader|answer)|gold[-_]?(?:answer|label)|private[-_]?dataset)(?:$|[-_.])/i;
const inlineSecret = /\b(api[-_]?key|token|secret|password|passwd)\b\s*([=:])\s*(?:"[^"\r\n]*"|'[^'\r\n]*'|[^\s,;]+)/gi;
const absolutePath = /(?:\b[A-Za-z]:[\\/][^\s"'<>|*?]+|\\\\[^\s"'<>|*?]+(?:\\[^\s"'<>|*?]+)+|\/(?:Users|home)\/[^\s/"']+(?:\/[^\s"']+)*)/g;
function isRecord(value: unknown): value is Row {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}
export const record = (value: unknown): Row => isRecord(value) ? value : {};
const records = (value: unknown): Row[] => Array.isArray(value) ? value.filter(isRecord) : [];
export const nonempty = (...values: unknown[]): string[] =>
  [...new Set(values.flatMap(value => typeof value === 'string' && value.trim() ? [value.trim()] : []))];
const first = (...values: unknown[]) => nonempty(...values)[0];
const integer = (value: unknown): number | undefined =>
  typeof value === 'number' && Number.isSafeInteger(value) && value > 0 && value <= 2_147_483_647 ? value : undefined;
const finite = (value: unknown): number | undefined => typeof value === 'number' && Number.isFinite(value) ? value : undefined;
export const hashIdentity = (values: readonly string[]) => createHash('sha256').update(JSON.stringify(values)).digest('hex');

export function sanitizeGoalPlusText(value: string, max: number) {
  return value.replace(inlineSecret, (_match, key, separator) => key + separator + '[REDACTED]')
    .replace(absolutePath, '[LOCAL_PATH]').slice(0, max);
}
export function sanitizeGoalPlusPayload(value: unknown, depth = 0): unknown {
  if (depth > 12) return '[TRUNCATED_DEPTH]';
  if (typeof value === 'string') return sanitizeGoalPlusText(value, 32 * 1024);
  if (value == null || typeof value !== 'object') return value;
  if (Array.isArray(value)) return value.slice(0, 512).map(item => sanitizeGoalPlusPayload(item, depth + 1));
  return Object.fromEntries(Object.entries(record(value)).slice(0, 512).flatMap(([key, item]) =>
    secretField.test(key.replace(/([a-z0-9])([A-Z])/g, '$1_$2')) || ['__proto__', 'constructor', 'prototype'].includes(key) ? [] :
      [[key, sanitizeGoalPlusPayload(item, depth + 1)]]));
}

export type GoalTraceIntent = {
  role: string;
  ids: string[];
  fallback?: string;
  framework?: string;
};
export type Resolution = { state: 'linked' | 'ambiguous' | 'unresolved'; links: GoalPlusTraceLink[] };
export type GoalTraceResolver = (intent: GoalTraceIntent) => Resolution;
export type GoalProjectionSource = { sourceId: string; scanCompletedAt?: string };
type SessionProjection = { id: string; role: string; candidateId?: string; resolved: Resolution; observedAt: string };
export type RunProjection = { run: Run; sessions: SessionProjection[]; observations: GoalPlusSnapshot[]; verifiedIterations: number };
export type GoalProjection = { goal: GoalPlusDetail; runs: RunProjection[]; main: Resolution[]; resolutions: Resolution[]; currentRuns: Set<string> };

function model(value: unknown) {
  return first(value, record(value).model, record(value).modelId, record(value).model_id);
}
function framework(host: unknown) {
  if (host === 'pi' || host === 'pi-rpc' || host === 'pi-agent') return 'pi-agent';
  return first(host);
}
function codexIdentity(meta: Row) {
  const thread = first(meta.codexConversationId, meta.conversationId, meta.conversation_id);
  const turn = first(meta.codexTurnId, meta.turnId, meta.turn_id);
  return first(meta.codexExecutionId, meta.executionId, thread && turn ? thread + ':turn:' + turn : undefined);
}

const sessionIds = (value: Row) => nonempty(codexIdentity(value), value.sessionId, value.session_id, value.nativeSessionId, value.native_session_id);
export const goalPlusGoalId = (snapshot: GoalPlusSnapshot) => first(snapshot.payload.goalPlusId, snapshot.parentKeys.goalId, snapshot.objectKey)!;
export const goalPlusRunId = (snapshot: GoalPlusSnapshot) => first(snapshot.parentKeys.runId, snapshot.payload.runId, snapshot.kind === 'run' ? snapshot.objectKey : undefined);
const candidateId = (snapshot: GoalPlusSnapshot) => first(snapshot.parentKeys.candidateId, snapshot.payload.candidateId, snapshot.objectKey)!;
const sessionId = (snapshot: GoalPlusSnapshot) => first(snapshot.parentKeys.agentSessionId, snapshot.payload.agentSessionId, snapshot.objectKey)!;
export const snapshotRevision = (snapshot: GoalPlusSnapshot) => snapshot.kind === 'goal'
  ? integer(snapshot.payload.currentRevision) ?? integer(snapshot.parentKeys.goalRevision) ?? 1
  : 1;

export function snapshotEntity(snapshot: GoalPlusSnapshot) {
  const id = goalPlusRunId(snapshot) ?? '';
  switch (snapshot.kind) {
    case 'goal': return hashIdentity([goalPlusGoalId(snapshot)]);
    case 'run': return hashIdentity([id]);
    case 'candidate': return hashIdentity([id, candidateId(snapshot)]);
    case 'agent_session': return hashIdentity([id, sessionId(snapshot)]);
    default: return hashIdentity([id, snapshot.objectKey]);
  }
}

function projectionSort<T extends { observedAt: string; snapshotId: string }>(a: T, b: T) {
  return a.observedAt.localeCompare(b.observedAt) || a.snapshotId.localeCompare(b.snapshotId);
}
function goalIntents(snapshot: GoalPlusSnapshot) {
  const active = record(snapshot.payload.activeSession);
  const discovered = [...records(active.mainSessions), ...records(active.main_sessions)];
  const direct = sessionIds(active);
  const aliases = discovered.filter(session => sessionIds(session).some(id => direct.includes(id)));
  const mainSessions = direct.length && !aliases.length ? [active] : aliases.length ? aliases : discovered;
  const main: GoalTraceIntent[] = [];
  const seen = new Set<string>();
  for (const session of mainSessions) {
    const ids = nonempty(...sessionIds(session), ...(direct.length ? direct : []));
    if (!ids.length || ids.some(id => seen.has(id))) continue;
    ids.forEach(id => seen.add(id));
    main.push({ role: 'main', ids, framework: framework(session.host ?? session.agentHarness ?? active.host) });
  }
  const workers = records(snapshot.payload.workItems).filter(item => item.route !== 'search' && first(item.agentId, item.taskName))
    .map(item => ({ role: 'work-item:' + (first(item.workItemId, item.id) ?? 'unknown'), ids: nonempty(item.agentId),
      fallback: first(item.taskName), framework: framework(item.host ?? item.agentHarness) }));
  const checks = records(snapshot.payload.finalChecks).filter(item => item.status !== 'pending').map(item => {
    const metadata = record(item.checkerMetadata);
    return { role: 'final-check:' + (first(item.checkId, item.id) ?? 'unknown'),
      ids: nonempty(codexIdentity(metadata), metadata.sessionId, metadata.agentId, metadata.externalId),
      fallback: first(metadata.taskName), framework: framework(item.checkerHost ?? metadata.host) };
  });
  return { main, related: [...workers, ...checks] };
}

export type GoalSourceSnapshots = ReturnType<typeof collectGoalSnapshots>;
export function collectGoalSnapshots(snapshots: readonly GoalPlusSnapshot[]) {
  const goals = snapshots.filter(row => row.kind === 'goal');
  const runs = snapshots.filter(row => row.kind === 'run');
  const byRun = new Map<string, GoalPlusSnapshot[]>();
  const byGoal = new Map<string, GoalPlusSnapshot[]>();
  for (const row of snapshots) {
    if (row.kind === 'goal') continue;
    const id = goalPlusRunId(row);
    if (id) {
      const results = byRun.get(id) ?? [];
      results.push(row);
      byRun.set(id, results);
    }
    const parentGoal = first(row.parentKeys.goalId);
    if (parentGoal) {
      const results = byGoal.get(parentGoal) ?? [];
      results.push(row);
      byGoal.set(parentGoal, results);
    }
  }
  return { goals, runs, byRun, byGoal };
}

function sessionIntent(sourceId: string, snapshot: GoalPlusSnapshot): GoalTraceIntent {
  const row = snapshot.payload;
  const handle = record(row.sessionHandle ?? row.hostHandle);
  const id = sessionId(snapshot);
  return {
    role: first(row.role) ?? 'candidate-worker',
    ids: nonempty(codexIdentity(record(row.hostMetadata)), 'goal-plus:' + sourceId + ':' + id, row.nativeSessionId, handle.externalId, id),
    fallback: first(row.taskName, handle.taskName),
    framework: framework(row.agentHarness ?? row.host ?? handle.agentHarness),
  };
}

export function goalPlusIntents(source: GoalProjectionSource, rows: GoalSourceSnapshots): GoalTraceIntent[] {
  return [...rows.goals.flatMap(goal => {
    const intents = goalIntents(goal);
    return [...intents.main, ...intents.related];
  }), ...rows.runs.flatMap(row => (rows.byRun.get(goalPlusRunId(row)!) ?? [])
    .filter(item => item.kind === 'agent_session').map(item => sessionIntent(source.sourceId, item)))];
}

function projectCandidate(row: GoalPlusSnapshot, sessions: readonly SessionProjection[]) {
  const candidate = row.payload;
  const id = candidateId(row);
  const iterationRows = new Map<number, Row>();
  for (const item of records(candidate.iterations)) {
    const iteration = integer(item.iteration);
    if (iteration) iterationRows.set(iteration, item);
  }
  const settled = (value: Row) => value.disposition != null || typeof value.processPassed === 'boolean' || value.failureClass != null;
  const scoreReport = record(candidate.scoreReport);
  const best = iterationRows.get(integer(scoreReport.bestIteration) ?? -1) ?? [...iterationRows.values()]
    .filter(item => item.processPassed === true && finite(item.score) !== undefined)
    .sort((a, b) => finite(b.score)! - finite(a.score)!)[0];
  const result: Candidate = {
    candidateId: id, status: first(candidate.status) ?? 'created',
    selectedModel: model(record(candidate.task).selectedModel) ?? model(candidate.selectedModel),
    bestScore: finite(scoreReport.aggregateScore) ?? finite(best?.score),
    iterations: [...iterationRows].sort(([left], [right]) => left - right).map(([iteration, item]) => ({
      id: hashIdentity([goalPlusRunId(row) ?? '', id, String(iteration)]), iteration, score: finite(item.score), disposition: first(item.disposition),
      failureClass: first(item.failureClass), selectedModel: model(item.selectedModel),
      changedFiles: Array.isArray(item.changedFiles) ? nonempty(...item.changedFiles) : [],
      summary: first(item.summary), hypothesis: first(item.hypothesis),
    })),
    links: sessions.filter(session => session.candidateId === id).flatMap(session => session.resolved.links),
  };
  return { result, verified: [...iterationRows.values()].filter(settled).length };
}

export function projectGoalPlusRun(source: GoalProjectionSource, rows: GoalSourceSnapshots, row: GoalPlusSnapshot, resolve: GoalTraceResolver): RunProjection {
  const id = goalPlusRunId(row)!;
  const observations = rows.byRun.get(id) ?? [];
  const sessions = observations.filter(item => item.kind === 'agent_session').sort(projectionSort).map(item => {
    const intent = sessionIntent(source.sourceId, item);
    return { id: sessionId(item), role: intent.role, candidateId: first(item.parentKeys.candidateId, item.payload.candidateId),
      observedAt: item.observedAt, resolved: resolve(intent) };
  });
  const candidates = observations.filter(item => item.kind === 'candidate').sort(projectionSort)
    .map(item => projectCandidate(item, sessions));
  const best = observations.filter(item => item.kind === 'best').sort(projectionSort).at(-1);
  const specId = first(row.parentKeys.specId, row.payload.frozenSpecId);
  const spec = record(rows.byGoal.get(first(row.parentKeys.goalId) ?? '')?.find(item =>
    item.kind === 'frozen_spec' && first(item.parentKeys.specId, item.payload.specId, item.objectKey) === specId)?.payload.spec);
  const run: Run = {
    runId: id, state: first(row.payload.state) ?? 'frozen_spec', strategy: first(row.payload.strategy, spec.strategy),
    metricName: first(row.payload.metricName, record(spec.metric).name), metricDirection: first(row.payload.metricDirection, record(spec.metric).direction),
    bestScore: finite(row.payload.bestScore) ?? finite(best?.payload.bestScore),
    candidates: candidates.map(item => item.result), links: sessions.flatMap(session => session.resolved.links),
    agentSessions: sessions.map(session => ({ agentSessionId: session.id, links: session.resolved.links })),
  };
  return { run, sessions, observations, verifiedIterations: candidates.reduce((count, candidate) => count + candidate.verified, 0) };
}

const terminalGoals = new Set(['complete', 'blocked', 'abandoned']);
const terminalRuns = new Set(['promoted', 'aborted', 'failed', 'selection_blocked']);

export function projectGoalPlusGoal(source: GoalProjectionSource, rows: GoalSourceSnapshots, row: GoalPlusSnapshot, resolve: GoalTraceResolver): GoalProjection {
  const id = goalPlusGoalId(row);
  const payload = row.payload;
  const currentRuns = new Set(records(payload.searchTasks).flatMap(item =>
    ['invalidated', 'superseded', 'replaced'].includes(String(item.state ?? item.status)) || !first(item.runId) ? [] : [first(item.runId)!]));
  const runs = rows.runs.filter(item => {
    const parent = first(item.parentKeys.goalId, item.payload.goalPlusId);
    return parent === id || (!parent && currentRuns.has(goalPlusRunId(item)!));
  }).sort(projectionSort).map(item => projectGoalPlusRun(source, rows, item, resolve));
  const { main: mainIntents, related } = goalIntents(row);
  const main = mainIntents.map(resolve);
  const other = related.map(resolve);
  const goalLinks = [...main, ...other].flatMap(item => item.links);
  const sessions = runs.flatMap(item => item.sessions);
  const resolutions = [...main, ...other, ...sessions.map(item => item.resolved)];
  const missing = [
    ...main.filter(item => item.state !== 'linked').map(() => 'native_execution:main'),
    ...other.flatMap((item, index) => item.state === 'linked' ? [] : ['native_execution:' + related[index].role]),
    ...sessions.flatMap(item => item.resolved.state === 'linked' ? [] : ['native_execution:' + item.role + ':' + item.id]),
  ];
  if (resolutions.some(item => item.state === 'ambiguous')) missing.push('ambiguous_link');
  const expectedIterations = runs.reduce((count, item) => count + item.run.candidates.reduce((inner, candidate) => inner + candidate.iterations.length, 0), 0);
  const observedIterations = runs.reduce((count, item) => count + item.verifiedIterations, 0);
  if (expectedIterations > observedIterations) missing.push('verifier_settlement');
  for (const { run, observations } of runs) {
    const raw = observations.find(item => item.kind === 'run')?.payload ?? {};
    if (raw.selectedCandidateId && (!raw.selectedIteration || !raw.selectedArtifactHash)) missing.push('selection_evidence:' + run.runId);
    if (run.state === 'promoted' && !observations.some(item => item.kind === 'report_meta')) missing.push('report_metadata:' + run.runId);
  }

  const facts = new Set([row, ...(rows.byGoal.get(id) ?? []), ...runs.flatMap(item => item.observations)]);
  const modes = new Set([...facts].map(item => item.contentMode ?? 'bounded'));
  const unsupported = [...facts].some(item => (item.sourceSchemaVersion ?? 1) > 1 || item.payload.parserStatus === 'unsupported');
  const status = first(payload.status) ?? 'active';
  const semanticCheckpointCaughtUp = !!source.scanCompletedAt && source.scanCompletedAt >= row.observedAt;
  const settled = terminalGoals.has(status) && runs.every(item => terminalRuns.has(item.run.state)) && semanticCheckpointCaughtUp;
  const linked = resolutions.filter(item => item.state === 'linked').flatMap(item => item.links);
  const derived = linked.filter(item => item.linkMethod === 'pi_native_passive').length;
  const goal: GoalPlusDetail = {
    goalPlusId: id, boundedGoal: first(payload.boundedGoal), currentRevision: snapshotRevision(row),
    status, phase: first(payload.phase) ?? 'intake', observedAt: row.observedAt,
    workItems: records(payload.workItems).map(item => ({
      workItemId: first(item.workItemId), id: first(item.id), title: first(item.title), objective: first(item.objective),
      route: first(item.route), status: first(item.status), dependsOn: Array.isArray(item.dependsOn) ? nonempty(...item.dependsOn) : [],
    })),
    finalChecks: records(payload.finalChecks), runs: runs.map(item => item.run), links: goalLinks,
    completeness: {
      status: unsupported ? 'unsupported' : !settled ? 'collecting' : missing.length ? 'partial' : 'complete',
      expectedNativeExecutions: resolutions.length, linkedNativeExecutions: linked.length,
      expectedIterations, observedIterations, semanticCheckpointCaughtUp, missingCategories: [...new Set(missing)].sort(),
      timingFidelity: !linked.length ? 'summary-only' : !derived ? 'exact' : derived === linked.length ? 'derived' : 'mixed',
      contentFidelity: modes.size > 1 ? 'mixed' : modes.has('metadata-only') ? 'metadata-only' : 'bounded',
    },
  };
  return { goal, main, resolutions, runs, currentRuns };
}

export const collaborationIdForGoal = (sourceId: string, id: string) => 'goal-plus-' + hashIdentity([sourceId, id]);
export function collaborationSessions(projected: GoalProjection) {
  return projected.runs.filter(row => projected.currentRuns.has(row.run.runId))
    .flatMap(item => item.sessions.map(session => ({ ...session, runId: item.run.runId })));
}
