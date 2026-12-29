import { mariaRas } from './ras-mariadb';
import { createHash } from 'node:crypto';
import type { WorkspaceContext } from '../../foundation/common/context/call-context';
import { clickhouseArray } from './clickhouse-parameters';
import type { AnalyticalExternalTable, AnalyticalQueryClient } from '../../foundation/storage';
import { registerAnalyticalOperations, registerTransactions } from '../../foundation/storage/runtime/operation-host';
import { defineStatement as statement } from '../../foundation/storage/runtime/statements';
import type { ReadSession, TransactionRunner } from '../../foundation/storage/interfaces/transactional/session';
import type { ObservationDashboard, ObservedExecution, ObservedExecutionQuery, ReadTraceExecutionIdentity, TraceFacetColumn, TraceFilterOptions, TraceSearchClause, ObservationExecutionSetIndex } from '../interfaces/observation-browser-service';
import { day, hour } from '../application/observation-fleet';
import { traceFacetLimit } from '../application/observation-browser-query';
import type { TraceVisibilityReader } from '../interfaces/internal/trace-visibility';
import type { TraceBrowserFindQuery, TraceBrowserIndex } from '../interfaces/internal/trace-browser-index';
import type { ResolveTraceReadPrincipal } from '../interfaces/internal/storage-operations';
import { observationError, observationQueryInvalid } from '../validation/observation-errors';
import { splitIndexedExecution } from '../application/indexed-observation';
import { createRasFaultSummary } from '../application/ras-events';
import type { RasEvent } from '../interfaces/observation-ras-service';
import { storedExecutionFacts, storedExecutionFactsSql } from './clickhouse-trace-summaries';
import { summaryVersions } from './trace-summary-versions';

type Scope = Pick<WorkspaceContext, 'projectId' | 'workspaceId' | 'principalId'>;
type Receipt = { trace_id: string; receipt_id: string; observed_ip: string | null };
type Deletion = { trace_id: string; span_id: string };
type Overlay = { execution_id: string; query_text: string | null; label: string | null; final_result: string | null; state: string | null;
  score: number | null };
type TraceScope = { projectId: string; traceId?: string; traceIds?: readonly string[] };
function scopeStatements(restricted: boolean) {
  const ids = (column: string, parameter: number) => restricted ? ` AND ${column}=ANY($${parameter}::varchar[])` : '';
  const key = (name: string) => 'observation.browser.' + name + (restricted ? '-candidates' : '');
  const ownership = statement<'read', TraceScope & { owner?: string }, Receipt>('read', key('published'),
    `SELECT t.trace_id,t.receipt_id,b.artifact_ref::json->>'observedIp' AS observed_ip
     FROM observation_trace_batches t JOIN observation_batches b
     ON (t.project_id,t.receipt_id)=(b.project_id,b.receipt_id)
     WHERE t.project_id=$1 AND b.state='indexed' AND ($2::varchar IS NULL OR b.principal_id=$2)
     AND ($3::varchar IS NULL OR t.trace_id=$3)${ids('t.trace_id',4)} ORDER BY t.trace_id,b.sequence_id`,
    query => [query.projectId, query.owner ?? null, query.traceId ?? null, ...(restricted ? [query.traceIds] : [])]);
  const deletion = statement<'read', TraceScope, Deletion>('read', key('mask'),
    `SELECT trace_id,span_id FROM observation_trace_deletions WHERE project_id=$1 AND ($2::varchar IS NULL OR trace_id=$2)${ids('trace_id',3)}`,
    query => [query.projectId, query.traceId ?? null, ...(restricted ? [query.traceIds] : [])]);
  const annotations = statement<'read', Scope & Pick<TraceScope,'traceIds'>, Overlay>('read', key('overlays'),
    `SELECT a.execution_id,a.query_text,a.label,a.final_result,j.state,
      CASE WHEN j.state='succeeded' AND j.result_json::json->'results'->0->>'caseId' = j.scope_key
        AND j.result_json::json->'results'->0->'evaluator'->>'key' = 'outcome-rejudge'
      THEN CAST(j.result_json::json->'results'->0->>'score' AS double precision)/100 ELSE NULL END AS score
     FROM observation_execution_annotations a LEFT JOIN evaluation_task_jobs j
      ON (a.project_id,a.workspace_id,a.principal_id,a.rejudge_job_id)=(j.project_id,j.workspace_id,j.owner_id,j.job_id)
     AND j.job_kind='independent-evaluation' AND j.scope_key=split_part(a.execution_id,':',1)
     AND j.view_json::json->>'source'='trace_rejudge' AND a.final_result IS NOT NULL
     WHERE (a.project_id,a.workspace_id,a.principal_id)=($1,$2,$3)${ids("split_part(a.execution_id,':',1)",4)}`,
    query => [query.projectId, query.workspaceId, query.principalId, ...(restricted ? [query.traceIds] : [])]);
  const tags = statement<'read', Scope & Pick<TraceScope,'traceIds'> & { ids: readonly string[] }, { trace_id: string; span_id: string }>('read', key('tags'),
    `SELECT trace_id,span_id FROM observation_trace_tag_bindings WHERE (project_id,workspace_id,principal_id)=($1,$2,$3)
      AND tag_id=ANY($4::varchar[])${ids('trace_id',6)} GROUP BY trace_id,span_id HAVING COUNT(DISTINCT tag_id)=$5`,
    query => [query.projectId, query.workspaceId, query.principalId, [...query.ids], query.ids.length, ...(restricted ? [query.traceIds] : [])]);
  return { ownership, deletion, annotations, tags };
}
const fullScope = scopeStatements(false);
const candidateScope = scopeStatements(true);
const faults = statement<'read', { projectId: string; workspaceId: string; owner?: string }, { task_id: string }>('read', 'observation.browser.faults',
  `SELECT DISTINCT task_id FROM observation_ras_events WHERE (project_id,workspace_id)=($1,$2)
    AND ($3::varchar IS NULL OR principal_id=$3) AND event_json::json->>'type'='anomaly'`,
  query => [query.projectId, query.workspaceId, query.owner ?? null], {
    sql: `SELECT DISTINCT ${mariaRas.text('task_id')} AS task_id FROM observation_ras_events WHERE (project_id,workspace_id)=($1,$2)
      AND ($3 IS NULL OR principal_id=$3) AND event_json::json->>'type'='anomaly'`,
  });
const faultBatchSize = 512;
const faultRelevant = `(event_json::json->>'type' IN ('anomaly','actions','action_result')
    OR COALESCE(event_json::json->>'actionTypes','')<>'')`;
const faultEvents = statement<'read', { projectId: string; workspaceId: string; owner?: string; taskIds: readonly string[];
  after?: Pick<RasEvent, 'taskId' | 'deliveryId'> }, { event_json: string }>('read', 'observation.browser.fault-events',
  `SELECT event_json FROM observation_ras_events WHERE (project_id,workspace_id)=($1,$2)
    AND ($3::varchar IS NULL OR principal_id=$3) AND task_id=ANY($4::varchar[])
    AND (task_id,delivery_id)>($5,$6) AND ${faultRelevant}
    ORDER BY task_id,delivery_id LIMIT ${faultBatchSize}`,
  query => [query.projectId, query.workspaceId, query.owner ?? null, query.taskIds,
    query.after?.taskId ?? '', query.after?.deliveryId ?? ''], {
    sql: `SELECT event_json FROM observation_ras_events WHERE (project_id,workspace_id)=($1,$2)
      AND ($3 IS NULL OR principal_id=$3) AND ${mariaRas.tasks('$4')}
      AND (task_id,delivery_id)>(${mariaRas.encode('$5')},${mariaRas.encode('$6')}) AND ${faultRelevant}
      ORDER BY task_id,delivery_id LIMIT ${faultBatchSize}`,
  });
const table = (structure: string, rows: readonly object[]): AnalyticalExternalTable => ({ structure, rows });

const clauseColumns: Record<string, readonly [string,'text' | 'number' | 'array' | 'boolean' | 'date']> = {
  query: ['input_text','text'], finalResult: ['output_text','text'], agentName: ['agent_name','text'],
  subagentName: ['subagent_name','text'], model: ['model_name','text'], label: ['label','text'],
  framework: ['framework','text'], sourceKind: ['source_kind','text'], subagentType: ['subagent_type','text'],
  latency: ['latency_ms','number'], tokens: ['tokens','number'], inputTokens: ['input_tokens','number'],
  outputTokens: ['output_tokens','number'], cost: ['total_cost','number'], toolCallCount: ['tool_count','number'],
  toolCallErrorCount: ['tool_error_count','number'], answerScore: ['answer_score','number'], skillScore: ['skill_score','number'],
  skillTriggerRate: ['CAST(NULL AS Nullable(Float64))','number'], timestamp: ['timestamp_ms','date'],
  isAnswerCorrect: ['answer_correct','boolean'], isSubagent: ['is_subagent','boolean'],
  agents: ['agents','array'], skill: ['skills','array'], status: ['trace_status','text'], ownership: ['ownership','text'],
};
const statuses = new Set(['failed','interrupted','timed_out']);
const sorter = { agent: 'ifNull(agent_name,\'\')', status: 'trace_status', tokens: 'ifNull(tokens,0)', timestamp: 'timestamp_ms' } as const;
const pageKey = (context: WorkspaceContext, query: ObservedExecutionQuery) => {
  const { cursor: _, page: _page, ...filters } = query;
  return createHash('sha256').update(JSON.stringify([context.projectId, context.workspaceId, context.principalId, filters])).digest('base64url');
};
const iso = (milliseconds: string | number) => new Date(Number(milliseconds)).toISOString();
function clauseSql(input: TraceSearchClause, param: (value: string | number | boolean | readonly string[]) => string) {
  const descriptor = Object.hasOwn(clauseColumns, input.column) ? clauseColumns[input.column] : undefined;
  if (!descriptor) throw observationQueryInvalid();
  const [column, type] = descriptor;
  const { operator, value } = input;
  if (operator === 'is null') return `isNull(${column})`;
  if (operator === 'is not null') return `isNotNull(${column})`;
  if (Array.isArray(value)) {
    const array = type === 'array' ? column : `[ifNull(${column},'')]`;
    const test = `${operator === 'all of' ? 'hasAll' : 'hasAny'}(${array},${param(value)})`;
    return operator === 'none of' ? `isNotNull(${column}) AND NOT ${test}` : test;
  }
  if (value === undefined) throw observationQueryInvalid();
  if (type === 'text') {
    const to = param(value);
    const left = `lowerUTF8(${column})`;
    const right = `lowerUTF8(${to})`;
    switch (operator) {
      case '=': return `${left} = ${right}`;
      case 'contains': return `position(${left},${right}) > 0`;
      case 'does not contain': return `position(${left},${right}) = 0`;
      case 'starts with': return `startsWith(${left},${right})`;
      case 'ends with': return `endsWith(${left},${right})`;
      default: throw observationQueryInvalid();
    }
  }
  if (!['=','>','<','>=','<='].includes(operator)) throw observationQueryInvalid();
  return `${column} ${operator} ${param(type === 'date' && typeof value === 'string' ? Date.parse(value) : value)}`;
}

function queryParameters(context: WorkspaceContext, request: TraceBrowserFindQuery) {
  const parameters: Record<string,string> = { project: context.projectId };
  let counter = 0;
  const param = (value: string | number | boolean | readonly string[]) => {
    const name = 'p' + (++counter);
    parameters[name] = typeof value === 'boolean' ? String(Number(value)) : typeof value === 'object' ? clickhouseArray(value) : String(value);
    return '{' + name + ':' + (typeof value === 'number' ? 'Float64' : typeof value === 'boolean' ? 'UInt8' :
      typeof value === 'object' ? 'Array(String)' : 'String') + '}';
  };
  const q = request;
  const terms: string[] = [];
  if (q.query) {
    const word = param(q.query);
    terms.push(`arrayExists(item -> positionCaseInsensitiveUTF8(item,${word}) > 0, [input_text,ifNull(output_text,''),task_key,execution_key,trace_key])`);
  }
  for (const [field, value] of [
    ['execution_key', q.executionId], ['trace_key', q.traceId], ['task_key', q.taskId],
    ['source_kind', q.sourceKind], ['trace_host', q.traceHost], ['trace_user', q.traceUser], ['ownership', q.ownership], ['anomaly', q.anomaly], ['model_name', q.model],
  ] as const) if (value !== undefined) terms.push(`${field} = ${param(value)}`);
  if(q.excludeExecutionSets?.keys.length) {
    const selection=q.excludeExecutionSets;
    if(!/^\d+$/.test(selection.revision)) throw observationQueryInvalid();
    parameters.set_revision=selection.revision;
    terms.push(`execution_key NOT IN (SELECT member_id FROM observation_execution_filter_sets
      WHERE project_id=${param(context.projectId)} AND workspace_id=${param(context.workspaceId)} AND owner_id=${param(context.principalId)}
        AND set_key IN ${param(selection.keys)} AND revision<={set_revision:UInt64}
      GROUP BY set_key,member_id HAVING argMax(present,revision)=1)`);
  }
  if (q.excludeExecutionIds?.length) terms.push('execution_key NOT IN (SELECT execution_id FROM excluded_executions)');
  if (q.taskIds) terms.push(`has(${param(q.taskIds)},task_key)`);
  if (q.traceIds) terms.push('trace_key IN (SELECT trace_id FROM selected_traces)');
  if (q.timeFrom !== undefined) terms.push(`timestamp_ms >= ${param(q.timeFrom)}`);
  if (q.timeTo !== undefined) terms.push(`timestamp_ms < ${param(q.timeTo)}`);
  if (q.framework) { const framework = param(q.framework); terms.push(`(framework=${framework} OR platform=${framework})`); }
  const agentTerms: string[] = [];
  if (q.agentName) agentTerms.push(`agent_name = ${param(q.agentName)}`);
  if (q.agentNames) agentTerms.push(`has(${param(q.agentNames)},ifNull(agent_name,''))`);
  if (q.agentHarnesses) {
    const harness = "coalesce(nullIf(nullIf(lowerUTF8(trimBoth(framework)),''),'unknown'),nullIf(lowerUTF8(trimBoth(platform)),'unknown'),'')";
    agentTerms.push(`has(${param(q.agentHarnesses)},${harness})`);
  }
  if (q.status) { const status = param(q.status); terms.push(`(trace_status=${status} OR score_status=${status})`); }
  if (q.scope && q.scope !== 'all') terms.push(q.scope === 'main' ? 'NOT is_subagent' : 'is_subagent');
  if (q.view === 'experiment') {
    agentTerms.push("lowerUTF8(trimBoth(ifNull(framework,''))) != 'evaluator' AND lowerUTF8(trimBoth(ifNull(platform,''))) != 'evaluator'");
  }
  if (q.view === 'experiment' && q.scope === 'subagent') {
    terms.push(`trace_key IN (SELECT trace_key FROM facts WHERE NOT is_subagent AND ${agentTerms.join(' AND ')})`);
  } else {
    terms.push(...agentTerms);
    if (q.view === 'experiment') terms.push('NOT is_subagent');
  }
  if (q.skill) terms.push(`has(skills,${param(q.skill)})`);
  if (q.ok !== undefined) terms.push(q.ok ? "trace_status='success'" : "trace_status!='success'");
  if (q.tagIds?.length) terms.push('execution_key IN (SELECT execution_id FROM qualified_tags)');
  for (const clause of q.filters ?? []) terms.push('(' + clauseSql(clause,param) + ')');
  return { parameters, terms, param };
}

type Fact = {
  trace_key: string; execution_key: string; span_key: string | null; timestamp_ms: string | number; task_key: string;
  span_name: string; is_subagent: 0 | 1 | boolean; span_count: string | number; framework: string | null; platform: string | null;
  agent_name: string | null; agent_label?: string | null; subagent_name: string | null; subagent_type: string | null;
  input_text: string; output_text: string | null; trace_user: string | null; trace_host: string | null; source_kind: string | null;
  ownership: ObservedExecution['ownership']; trace_status: ObservedExecution['traceStatus']; score_status: ObservedExecution['status'];
  anomaly: ObservedExecution['anomaly']; label: string | null; model_name: string | null; latency_ms: number | null;
  model_ms: number | null; tool_ms: number | null; input_tokens: number | null; output_tokens: number | null; tokens: number | null;
  total_cost: number | null; tool_count: number; tool_error_count: number; llm_count: number; skills: string[]; agents: string[];
  models?: [string, number|null, number|null, number|null, number|null][]; tools?: [string, number|null, 0|1|boolean][];
  answer_score: number|null; answer_correct: 0|1|boolean|null; skill_score: number|null; fault_type: string | null;
  fault_severity: string | null; fault_recovered: 0|1|boolean|null;
  page_value?: string | number;
};
type ProjectedFact = Fact & { visibility_trace_revision: string; visibility_observed_ip: string | null };

function indexedRow(row: Fact, revision: string): ObservedExecution {
  return {
    executionId: row.execution_key, traceId: row.trace_key, spanId: row.span_key ?? undefined, traceRevision: revision,
    timestamp: iso(row.timestamp_ms), taskId: row.task_key || undefined, name: row.span_name, isSubagent: !!row.is_subagent,
    spanCount: Number(row.span_count), framework: row.framework ?? undefined, platform: row.platform ?? undefined,
    sourceKind: row.source_kind ?? undefined, agentName: row.agent_name ?? undefined, subagentName: row.subagent_name ?? undefined,
    agentLabel: row.agent_label ?? undefined,
    subagentType: row.subagent_type ?? undefined, input: row.input_text, output: row.output_text ?? undefined,
    traceHost: row.trace_host ?? undefined, traceUser: row.trace_user ?? undefined, ownership: row.ownership, traceStatus: row.trace_status, status: row.score_status,
    anomaly: row.anomaly, label: row.label ?? undefined, model: row.model_name ?? undefined,
    latencyMs: row.latency_ms ?? undefined, modelTimeMs: row.model_ms ?? undefined, toolTimeMs: row.tool_ms ?? undefined,
    inputTokens: row.input_tokens ?? undefined, outputTokens: row.output_tokens ?? undefined, tokens: row.tokens ?? undefined,
    cost: row.total_cost ?? undefined, toolCallCount: row.tool_count, toolCallErrorCount: row.tool_error_count, llmCalls: row.llm_count,
    skills: row.skills, agents: row.agents, answerScore: row.answer_score ?? undefined,
    isAnswerCorrect: row.answer_correct === null ? undefined : !!row.answer_correct, skillScore: row.skill_score ?? undefined,
    faultType: row.fault_type ?? undefined, faultSeverity: row.fault_severity ?? undefined,
    faultRecovered: row.fault_recovered === null ? undefined : !!row.fault_recovered,
    modelCalls: (row.models ?? []).map(([name,durationMs,inputTokens,outputTokens,cost]) => ({
      name,durationMs: durationMs ?? undefined,inputTokens: inputTokens ?? undefined,outputTokens: outputTokens ?? undefined,cost: cost ?? undefined,
    })),
    toolCalls: (row.tools ?? []).map(([name,durationMs,failed]) => ({ name,durationMs: durationMs ?? undefined,failed: !!failed })),
  };
}

function grouped<T>(values: readonly T[], id: (value: T) => string, key: (value: T) => string) {
  const groups = new Map<string,string[]>();
  for (const value of values) {
    const name = id(value);
    const bucket = groups.get(name) ?? [];
    bucket.push(key(value));
    groups.set(name,bucket);
  }
  return groups;
}
const jsonRows = <T>(response: string): T[] => response.trim().split('\n').filter(Boolean).map(row => JSON.parse(row) as T);
type ExecutionQuery = TraceBrowserFindQuery;
type PageQuery = { limit: number; offset?: number; cursorValue?: string | number; cursorId?: string };
type ScopeQuery = Pick<ExecutionQuery,'traceId'|'traceIds'|'executionId'|'tagIds'|'anomaly'|'excludeExecutionIds'>;
function selectionTables(query: ScopeQuery): Record<string, AnalyticalExternalTable> {
  return {
    ...(query.excludeExecutionIds?.length && { excluded_executions: table('execution_id String', query.excludeExecutionIds.map(execution_id => ({ execution_id }))) }),
    ...(query.traceIds && { selected_traces: table('trace_id String', query.traceIds.map(trace_id => ({ trace_id }))) }),
  };
}
const maxCandidateTraces = 512;

async function findCandidates(
  execute: <T>(sql: string, parameters: Record<string,string>) => Promise<T[]>, context: WorkspaceContext,
  query: ExecutionQuery, page?: PageQuery,
): Promise<{ traceIds: readonly string[]; cutoff?: readonly [number, string] } | undefined> {
  if (query.traceIds) return { traceIds: query.traceIds };
  if (query.traceId || query.executionId) return;
  const dated = query.timeFrom !== undefined || query.timeTo !== undefined;
  const pageSize = page ? 2 * ((page.offset ?? 0) + page.limit + 1) : 0;
  const ordered = !query.query && !query.filters?.length && pageSize > 0 &&
    pageSize <= maxCandidateTraces && (query.sort ?? 'timestamp') === 'timestamp';
  if (!dated && !ordered) return;
  const parameters: Record<string,string> = { project: context.projectId };
  const terms = ['project_id={project:String}'];
  if (query.timeFrom !== undefined) {
    parameters.from = String(query.timeFrom);
    terms.push('timestamp_ms >= {from:Float64}');
  }
  if (query.timeTo !== undefined) {
    parameters.to = String(query.timeTo);
    terms.push('timestamp_ms < {to:Float64}');
  }
  if (query.scope === 'main' || (query.view === 'experiment' && query.scope !== 'subagent')) terms.push('NOT is_subagent');
  if (query.scope === 'subagent') terms.push('is_subagent');
  const ascending = query.dir === 'asc';
  if (ordered && typeof page?.cursorValue === 'number' && page.cursorId !== undefined) {
    parameters.anchor = String(page.cursorValue);
    parameters.cursor = page.cursorId;
    terms.push(`(timestamp_ms ${ascending ? '>' : '<'} {anchor:Float64}
      OR (timestamp_ms={anchor:Float64} AND execution_key>{cursor:String}))`);
  }
  // Older and unpublished summaries can supply candidates. The transaction store resolves the visible revision.
  const cap = ordered ? pageSize : maxCandidateTraces;
  const rows = await execute<{ trace_key: string; edge?: [string | number, string] }>(`SELECT
    ${ordered ? `trace_key,min(tuple(${ascending ? '' : '-'}toInt64(timestamp_ms),execution_key)) AS edge` : 'DISTINCT trace_key'}
    FROM observation_trace_summaries WHERE ${terms.join(' AND ')}
    ${ordered ? 'GROUP BY trace_key ORDER BY edge ASC,trace_key ASC' : ''}
    LIMIT ${cap + 1}`, parameters);
  if (rows.length <= cap) return { traceIds: rows.map(row => row.trace_key) };
  const edge = rows[cap].edge;
  if (ordered && edge) return { traceIds: rows.slice(0,cap).map(row => row.trace_key), cutoff: [Number(edge[0]), edge[1]] };
}

function visibilityRevisionsSql(owner?: string) {
  const owned = "arrayFirst(entry -> entry.1={visibility_owner:String}, owners)";
  const fields = owner === undefined
    ? 'project_revision AS revision, project_observed_ip AS observed_ip'
    : `${owned}.2 AS revision, ${owned}.3 AS observed_ip`;
  return `SELECT trace_id,${fields} FROM observation_trace_visibility FINAL
    WHERE project_id={project:String} AND generation={visibility_generation:String} AND revision!=''`;
}

function readOverlays(db: ReadSession, context: WorkspaceContext, owner: string | undefined, query: ScopeQuery,
  traceIds?: readonly string[]) {
  const statements = traceIds ? candidateScope : fullScope;
  return Promise.all([
    db.query(statements.annotations,{ ...context, traceIds }),
    query.tagIds?.length ? db.query(statements.tags,{ ...context, traceIds, ids: [...new Set(query.tagIds)] }) : [],
    query.anomaly ? db.query(faults,{ ...context, owner }) : [],
  ]).then(([overlays, tags, anomalies]) => ({
    overlays: table('execution_id String, query_text Nullable(String), label Nullable(String), final_result Nullable(String), state Nullable(String), score Nullable(Float64)', overlays),
    qualified_tags: table('execution_id String', tags.map(({ trace_id, span_id }) => ({
      execution_id: span_id ? trace_id + ':' + span_id : trace_id,
    }))),
    ras_faults: table('task_id String', anomalies),
  }));
}

export function createClickHouseTraceBrowserIndex(runner: TransactionRunner<WorkspaceContext>, client: AnalyticalQueryClient,
  readPrincipal: ResolveTraceReadPrincipal, visibility?: TraceVisibilityReader, readTraceIdentity?: ReadTraceExecutionIdentity): TraceBrowserIndex {
  const operations = registerTransactions(runner, 'workspace', 'observation.browser');
  const analytics = registerAnalyticalOperations('workspace', 'observation.browser');
  const runRequestScope = operations.snapshot('request-scope',
    (db, context, owner: string | undefined, traceId: string | undefined, query: ScopeQuery, traceIds?: readonly string[]) => {
      const statements = traceIds ? candidateScope : fullScope;
      return Promise.all([
        db.query(statements.ownership,{ projectId: context.projectId, owner, traceId, traceIds }),
        db.query(statements.deletion,{ projectId: context.projectId, traceId, traceIds }),
        readOverlays(db, context, owner, query, traceIds),
      ]);
    });
  const runOverlays = operations.snapshot('current-overlays', readOverlays);
  const runAddFaultDetails = operations.snapshot('add-fault-details', async (db, context, taskIds: string[]) => {
    const summaries = new Map<string, ReturnType<typeof createRasFaultSummary>>();
    const scope = { ...context, owner: readPrincipal(context), taskIds };
    let after: RasEvent | undefined;
    // Page by the stable primary key in a single snapshot. Even a very old failed recovery matters.
    for (;;) {
      context.signal?.throwIfAborted();
      const batch = await db.query(faultEvents, { ...scope, after });
      for (const record of batch) {
        const row = JSON.parse(record.event_json) as RasEvent;
        const summary = summaries.get(row.taskId) ?? createRasFaultSummary();
        summary.add({ row, payload: row.type === 'action_result' ? JSON.parse(row.payloadJson) : null });
        summaries.set(row.taskId, summary);
        after = row;
      }
      if (batch.length < faultBatchSize) return summaries;
    }
  });

  async function executionIdentityTable(context: WorkspaceContext, query: ScopeQuery, candidates?: readonly string[]) {
    const traceId = query.traceId ?? (query.executionId && splitIndexedExecution(query.executionId)?.traceId);
    const rows = await readTraceIdentity?.(context, traceId ? [traceId] : candidates ?? query.traceIds) ?? [];
    return { trace_execution_identity: table('trace_id String, agent_id Nullable(String), agent_label Nullable(String), input_text Nullable(String)',
      rows.map(row => ({ trace_id: row.traceId, agent_id: row.agentId, agent_label: row.agentLabel ?? null, input_text: row.input }))) };
  }

  async function requestScope(context: WorkspaceContext, query: ScopeQuery = {}, traceIds?: readonly string[]) {
    const traceId = query.traceId ?? (query.executionId ? splitIndexedExecution(query.executionId)?.traceId : undefined);
    const owner = readPrincipal(context);
    try {
      const [[receipts, masks, overlays], identities] = await Promise.all([
        runRequestScope(context, owner, traceId, query, traceIds), executionIdentityTable(context, query, traceIds),
      ]);
      const tables = {
        summary_versions: table('trace_id String, summary_revision String', summaryVersions(receipts, masks)),
        ...overlays,
        ...identities,
        ...selectionTables(query),
      };
      return { tables, receipts, masks };
    } catch (cause) {
      throw observationError('TRACE_STORAGE_UNAVAILABLE', 'unavailable', '观测存储暂时不可用。请稍后重试。', true, cause);
    }
  }
  /** Merge RAS events for visible tasks after pagination, even when no anomaly filter was requested. */
  async function addFaultDetails(context: WorkspaceContext, rows: ObservedExecution[]) {
    const taskIds = [...new Set(rows.flatMap(row => row.taskId ? [row.taskId] : []))];
    if (!taskIds.length) return rows;
    const summaries = await runAddFaultDetails(context, taskIds);
    return rows.map(row => {
      const reported = row.taskId ? summaries.get(row.taskId)?.result() : undefined;
      if (!reported?.hasFault) return row;
      return { ...row, anomaly: 'abnormal' as const, faultType: reported.latestKind, faultSeverity: reported.maxSeverity ?? undefined,
        faultRecovered: reported.recoveryOutcome === 'success' ? true : reported.recoveryOutcome === 'failed' ? false : undefined };
    });
  }
  async function readRows<T>(sql: string, params: Record<string,string>, tables?: Record<string,AnalyticalExternalTable>) {
    try { return jsonRows<T>(await client.execute(sql + ' FORMAT JSONEachRow', params, undefined, tables)); }
    catch (cause) {
      throw observationError('TRACE_ANALYTICAL_UNAVAILABLE','unavailable','Trace analytical storage is temporarily unavailable.',true,cause);
    }
  }
  const execute = <T>(sql: string, params: Record<string,string>, tables: Record<string,AnalyticalExternalTable>) =>
    readRows<T>(storedExecutionFactsSql + '\n' + sql, params, tables);
  async function executeProjected<T>(context: WorkspaceContext, query: ScopeQuery, sql: string, params: Record<string,string>) {
    if (!visibility) return;
    try {
      const checkpoint = await visibility.current(context);
      if (!checkpoint) return;
      const owner = readPrincipal(context);
      const [overlays, identities] = await Promise.all([
        runOverlays(context, owner, query), executionIdentityTable(context, query),
      ]);
      const rows = await readRows<T>(storedExecutionFacts(visibilityRevisionsSql(owner)) + '\n' + sql, {
        ...params, visibility_generation: checkpoint.generation, ...(owner !== undefined && { visibility_owner: owner }),
      }, { ...overlays, ...identities, ...selectionTables(query) });
      if (await visibility.isCurrent(context, checkpoint)) return rows;
    } catch {
      context.signal?.throwIfAborted();
    }
  }
  async function executeAggregate<T>(context: WorkspaceContext, query: ExecutionQuery, sql: string,
    params: Record<string,string>, includeEmptyScope = false) {
    const projected = await executeProjected<T>(context, query, sql, params);
    if (projected) return projected;
    const candidates = await findCandidates(readRows, context, query);
    const scope = await requestScope(context, query, candidates?.traceIds);
    return scope.receipts.length || includeEmptyScope ? execute<T>(sql, params, scope.tables) : [];
  }
  const queryExecutions = analytics.query('executions', async (context, query: ExecutionQuery, page?: PageQuery) => {
    const {parameters, terms, param} = queryParameters(context, query);
    const sort = sorter[query.sort ?? 'timestamp'];
    const ascending = query.dir === 'asc';
    if (page?.cursorId !== undefined && page.cursorValue !== undefined) {
      const anchor = param(page.cursorValue);
      terms.push(`(${sort} ${ascending ? '>' : '<'} ${anchor} OR (${sort}=${anchor} AND execution_key > ${param(page.cursorId)}))`);
    }
    if (page?.offset) parameters.pageOffset = String(page.offset);
    const columns = query.fields === 'light' ? '* EXCEPT (models,tools,output_text)' : '*';
    const sql = `SELECT ${columns}, ${sort} AS page_value FROM facts
      WHERE ${terms.join(' AND ') || '1'} ORDER BY ${sort} ${ascending ? 'ASC' : 'DESC'}, execution_key ASC
      ${page ? 'LIMIT ' + (page.limit + 1) : ''}${page?.offset ? ' OFFSET {pageOffset:UInt64}' : ''}`;
    const projected = await executeProjected<ProjectedFact>(context, query, sql, parameters);
    if (projected) return projected.map(row => ({
      value: row.page_value!, row: { ...indexedRow(row,row.visibility_trace_revision), observedIp: row.visibility_observed_ip ?? undefined },
    }));
    const candidates = await findCandidates(readRows, context, query, page);
    let scope = await requestScope(context, query, candidates?.traceIds);
    let result = scope.receipts.length ? await execute<Fact>(sql, parameters, scope.tables) : [];
    if (candidates?.cutoff && page) {
      const last = result.at(-1);
      const edge = (ascending ? 1 : -1) * Number(last?.page_value);
      const [cutoffTime, cutoffKey] = candidates.cutoff;
      // An omitted trace can outrank the last visible item after the transaction scope and filters are applied.
      const complete = edge < cutoffTime || edge === cutoffTime && last && last.execution_key < cutoffKey;
      if (result.length <= page.limit || !complete) {
        const bounded = await findCandidates(readRows, context, query);
        scope = await requestScope(context, query, bounded?.traceIds);
        result = scope.receipts.length ? await execute<Fact>(sql, parameters, scope.tables) : [];
      }
    }
    const revisions = grouped(scope.receipts,item=>item.trace_id,item=>item.receipt_id);
    const addresses = new Map<string,string>();
    for (const receipt of scope.receipts) {
      if (receipt.observed_ip && !addresses.has(receipt.trace_id)) addresses.set(receipt.trace_id, receipt.observed_ip);
    }
    const masks = grouped(scope.masks,item=>item.trace_id,item=>item.span_id);
    return result.map(row => {
      const batches = revisions.get(row.trace_key) ?? [];
      const deleted = masks.get(row.trace_key)?.sort() ?? [];
      const revision = createHash('sha256').update(JSON.stringify(deleted.length ? [batches,deleted] : batches)).digest('hex');
      return { value: row.page_value!, row: { ...indexedRow(row,revision), observedIp: addresses.get(row.trace_key) } };
    });
  });

  const queryStatistics = analytics.query('statistics', async (context, query: ObservedExecutionQuery, includeFilterOptions: boolean = false) => {
    const { parameters, terms } = queryParameters(context, query);
    const emptyOptions = { frameworks: [], sources: [], agents: [], users: [] };
    const empty = { total: 0, failedCount: 0, avgLatencyMs: 0, toolErrorRate: 0,
      ...(includeFilterOptions ? { filterOptions: emptyOptions } : {}) };
    const choices = (expression: string) =>
      `arraySort(groupUniqArrayIf(200)(ifNull(${expression},''), notEmpty(ifNull(${expression},''))))`;
    const [row] = await executeAggregate<{ total: string; failed: string; avg_ms: number | null; tools: number; tool_errors: number } & Partial<TraceFilterOptions>>(context, query,
      `SELECT count() AS total, countIf(trace_status='failed') AS failed, avg(ifNull(CAST(latency_ms AS Nullable(Float64)),0.0)) AS avg_ms,
        sum(toFloat64(tool_count)) AS tools, sum(toFloat64(tool_error_count)) AS tool_errors
        ${includeFilterOptions ? `, ${choices('coalesce(framework, platform)')} AS frameworks, ${choices('source_kind')} AS sources,
          ${choices('agent_name')} AS agents, ${choices('trace_user')} AS users, ${choices('trace_host')} AS hosts` : ''}
        FROM facts WHERE ${terms.join(' AND ') || '1'}`,
      parameters,
    );
    if (!row || !Number(row.total)) return empty;
    return {
      total: Number(row.total), failedCount: Number(row.failed), avgLatencyMs: row.avg_ms ?? 0,
      ...(includeFilterOptions ? { filterOptions: { frameworks: row.frameworks ?? [], sources: row.sources ?? [],
        agents: row.agents ?? [], users: row.users ?? [], ...(row.hosts?.length && { hosts: row.hosts }) } } : {}),
      toolErrorRate: row.tools ? Math.round(row.tool_errors * 1000 / row.tools) / 10 : 0,
    };
  });

  const queryFacetValues = analytics.query('facet-values', async (context, query: ObservedExecutionQuery, column: TraceFacetColumn) => {
    const { parameters, terms } = queryParameters(context, query);
    const [field] = clauseColumns[column];
    const values = column === 'skill' ? 'arrayDistinct(skills)' : `[ifNull(${field},'')]`;
    if (column !== 'skill') terms.push(column === 'subagentType' ? 'is_subagent' : 'NOT is_subagent');
    const rows = await executeAggregate<{ value: string; count: string }>(context, query,
      `SELECT value, count() AS count FROM (
        SELECT arrayJoin(${values}) AS value FROM facts WHERE ${terms.join(' AND ') || '1'}
      ) WHERE notEmpty(value) GROUP BY value ORDER BY count DESC, value ASC LIMIT ${traceFacetLimit}`,
      parameters,
    );
    return rows.map(row => ({ value: row.value, count: Number(row.count) }));
  });

  const queryDashboard = analytics.query('dashboard', async (context, query: Parameters<TraceBrowserIndex['dashboard']>[1], now: number): Promise<ObservationDashboard> => {
    const { parameters, param } = queryParameters(context,{});
    const today = Math.floor(now/day)*day;
    const conditions = [
      query.platform ? `platform = ${param(query.platform)}` : '',
      query.agentOwnership && query.agentOwnership !== 'all' ? `ownership = ${param(query.agentOwnership)}` : '',
    ].filter(Boolean);
    const match = `ifNull((${conditions.join(' AND ') || '1'}),0)`;
    const todayFilter = `(${match} AND timestamp_ms BETWEEN ${param(today)} AND ${param(now)})`;
    const hourFilter = `(${match} AND timestamp_ms BETWEEN ${param(now-hour)} AND ${param(now)})`;
    const yesterdayFilter = `(${match} AND timestamp_ms >= ${param(today-day)} AND timestamp_ms < ${param(today)})`;
    const recentDays = `(${match} AND timestamp_ms >= ${param(today-6*day)} AND timestamp_ms < ${param(today+day)})`;
    type Aggregate = {
      summary: string | number; agent: string; representative: string; calls: string|number; success: string|number;
      running: string|number; failed: string|number; today: string|number; yesterday: string|number; recent_hour: string|number;
      recent_success: string|number; online_agents: string|number; total_agents: string|number; p95: number; p95_today: number;
      avg_today: number|null; cost: number; platform_list: string[];
      days: [number[],number[],number[]]; recent: [number|string,string,string,string,string,string][];
    };
    const result = await executeAggregate<Aggregate>(context, {}, `SELECT GROUPING(agent_name) AS summary, ifNull(agent_name,'') AS agent,
      argMinIf(ifNull(platform,'unknown'),tuple(-toInt64(timestamp_ms),execution_key),${match}) AS representative,
      countIf(${match}) AS calls, countIf(${match} AND trace_status='success') AS success,
      countIf(${match} AND trace_status='running') AS running,
      countIf(${match} AND trace_status IN ('failed','interrupted','timed_out')) AS failed,
      countIf(${todayFilter}) AS today,countIf(${yesterdayFilter}) AS yesterday,countIf(${hourFilter}) AS recent_hour,
      countIf(${hourFilter} AND trace_status='success') AS recent_success,
      uniqExactIf(ifNull(agent_name,''),${hourFilter} AND isNotNull(agent_name)) AS online_agents,
      uniqExactIf(ifNull(agent_name,''),${match} AND isNotNull(agent_name)) AS total_agents,
      arraySort(groupArrayIf(assumeNotNull(latency_ms), ${match} AND isNotNull(latency_ms))) AS all_latency,
      arraySort(groupArrayIf(assumeNotNull(latency_ms), ${todayFilter} AND isNotNull(latency_ms))) AS today_latency,
      all_latency[toUInt64(ceil(length(all_latency)*0.95))] AS p95,
      today_latency[toUInt64(ceil(length(today_latency)*0.95))] AS p95_today,
      avgOrNullIf(latency_ms,${todayFilter}) AS avg_today,
      sumIf(ifNull(total_cost,0),${todayFilter}) AS cost,
      groupUniqArrayIf(ifNull(platform,''),isNotNull(platform)) AS platform_list,
      sumMapIf([intDiv(timestamp_ms,${day})],[toUInt64(1)],[toUInt64(trace_status='success')],${recentDays}) AS days,
      groupArraySortedIf(10)(tuple(-toInt64(timestamp_ms),execution_key,trace_status,input_text,trace_key,ifNull(agent_name,'')),${match}) AS recent
      FROM facts WHERE NOT is_subagent GROUP BY GROUPING SETS ((agent_name),())`,parameters,true);
    const total = result.find(row => Number(row.summary) === 1);
    const ratio = (success: string | number, total: string | number) => Number(total) ? 100*Number(success)/Number(total) : 0;
    const trend = new Map((total?.days[0] ?? []).map((bucket,index)=>[Number(bucket),[Number(total?.days[1][index]),Number(total?.days[2][index])]]));
    const recent = (total?.recent ?? []).map(([time,id,status,input,trace,agent])=>({
      id,status,input,agent, timestamp: iso(-Number(time)), href: '/trace/' + encodeURIComponent(trace),
    }));
    return {
      health: { totalAgents: Number(total?.total_agents ?? 0), onlineAgents: Number(total?.online_agents ?? 0),
        todayCalls: Number(total?.today ?? 0), yesterdayCalls: Number(total?.yesterday ?? 0),
        successRate1h: total && Number(total.recent_hour) ? ratio(total.recent_success,total.recent_hour) : null,
        p95Latency: total?.p95_today ?? 0, avgLatency: total?.avg_today ?? 0, todayCost: total?.cost ?? 0 },
      trend: Array.from({length:7},(_,i)=>{
        const time = today-(6-i)*day;
        const [calls,success] = trend.get(time/day) ?? [0,0];
        return { day: iso(time).slice(0,10),calls,success };
      }),
      agents: result.filter(row=>!Number(row.summary) && row.agent && Number(row.calls)).map(row=>({
        name: row.agent, platform: row.representative, status: Number(row.running) ? 'running' as const : Number(row.failed) ? 'error' as const : 'idle' as const,
        calls: Number(row.calls), successRate: ratio(row.success,row.calls), p95ms: row.p95,
      })).sort((a,b)=>a.name.localeCompare(b.name)),
      alerts: recent.filter(row=>statuses.has(row.status)).map((row,id)=>({
        id,level:'error',agent:row.agent,desc:row.input || row.id,href:row.href,cta:'Trace',
      })),
      recent: recent.map(row=>({ icon: statuses.has(row.status) ? '⚠' : '✓',text:row.input || row.id,time:row.timestamp,href:row.href })),
      availablePlatforms: (total?.platform_list ?? []).sort(),
    };
  });

  const appendSets=analytics.append('execution-filter-sets',async(context,entries:Parameters<ObservationExecutionSetIndex['append']>[1])=>{
    if(!entries.length) return;
    if(entries.length>256 || entries.some(entry=>!/^\d+$/.test(entry.revision))) throw observationQueryInvalid();
    try {
      await client.execute('INSERT INTO observation_execution_filter_sets FORMAT JSONEachRow',{},entries.map(entry=>({
        project_id:context.projectId,workspace_id:context.workspaceId,owner_id:context.principalId,
        set_key:entry.key,member_id:entry.id,revision:entry.revision,present:Number(entry.present),
      })));
    } catch(cause) { throw observationError('TRACE_ANALYTICAL_UNAVAILABLE','unavailable','Trace analytical storage is temporarily unavailable.',true,cause); }
  });
  return {
    executionSets:{append:appendSets},
    async page(context, query) {
      const signature = pageKey(context,query);
      let cursorValue: string | number | undefined;
      let cursorId: string | undefined;
      if (query.cursor) {
        try {
          const [scope, key, extra] = query.cursor.split('.');
          const data = JSON.parse(Buffer.from(key,'base64url').toString('utf8')) as unknown;
          if (extra !== undefined || scope !== signature || !Array.isArray(data) || data.length !== 2 ||
            typeof data[1] !== 'string' || !splitIndexedExecution(data[1]) ||
            (query.sort === 'agent' || query.sort === 'status'
              ? typeof data[0] !== 'string' : typeof data[0] !== 'number' || !Number.isFinite(data[0]))) throw observationQueryInvalid();
          [cursorValue,cursorId] = data;
        } catch {
          throw observationError('OBSERVATION_CURSOR_INVALID','invalid-input','The cursor does not match the selected query.');
        }
      }
      const result = await queryExecutions(context,query,{ limit: query.limit, offset: ((query.page ?? 1) - 1) * query.limit, cursorId, cursorValue });
      const visible = result.slice(0,query.limit);
      const end = visible.at(-1);
      const numericSort = query.sort !== 'status' && query.sort !== 'agent';
      const items = visible.map(item => item.row);
      return { items: await addFaultDetails(context, items), ...(end && result.length > query.limit && {
        nextCursor: signature + '.' + Buffer.from(JSON.stringify([numericSort ? Number(end.value) : end.value,end.row.executionId])).toString('base64url'),
      }) };
    },
    async find(context, query) { return (await queryExecutions(context,query)).map(item=>item.row); },
    dashboard: queryDashboard,
    statistics: queryStatistics,
    facetValues: queryFacetValues,
  };
}
