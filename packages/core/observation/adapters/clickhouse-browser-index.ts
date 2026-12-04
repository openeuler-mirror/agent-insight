import { createHash } from 'node:crypto';
import type { WorkspaceContext } from '../../foundation/common/context/call-context';
import { clickhouseArray, type ClickHouseExternalTable, type ClickHouseHttp } from '../../foundation/storage/adapters/analytical/clickhouse/http';
import { registerAnalyticalOperations, registerTransactions } from '../../foundation/storage/runtime/operation-host';
import { defineStatement as statement } from '../../foundation/storage/runtime/statements';
import type { TransactionRunner } from '../../foundation/storage/interfaces/transactional/session';
import type { ObservationDashboard, ObservedExecution, ObservedExecutionQuery, TraceFacetColumn, TraceFilterOptions, TraceSearchClause } from '../interfaces/observation-browser-service';
import { day, hour } from '../application/observation-fleet';
import { traceFacetLimit } from '../application/observation-browser-query';
import type { TraceBrowserIndex } from '../application/trace-browser-index';
import { observationError, observationQueryInvalid } from '../validation/observation-errors';
import { splitIndexedExecution } from '../application/indexed-observation';
import { summarizeRasEvents, type RasEventWithPayload } from '../application/ras-events';
import type { RasEvent } from '../interfaces/observation-ras-service';
import { storedExecutionFactsSql } from './clickhouse-trace-summaries';
import { summaryVersions } from './trace-summary-versions';

type Scope = Pick<WorkspaceContext, 'projectId' | 'workspaceId' | 'principalId'>;
type Receipt = { trace_id: string; receipt_id: string; observed_ip: string | null };
type Deletion = { trace_id: string; span_id: string };
type Overlay = { execution_id: string; query_text: string | null; label: string | null; final_result: string | null; state: string | null;
  score: number | null };
const ownership = statement<'read', { projectId: string; owner?: string; traceId?: string }, Receipt>('read', 'observation.browser.published',
  `SELECT t.trace_id,t.receipt_id,b.artifact_ref::json->>'observedIp' AS observed_ip
   FROM observation_trace_batches t JOIN observation_batches b
   ON (t.project_id,t.receipt_id)=(b.project_id,b.receipt_id)
   WHERE t.project_id=$1 AND b.state='indexed' AND ($2::varchar IS NULL OR b.principal_id=$2)
   AND ($3::varchar IS NULL OR t.trace_id=$3) ORDER BY t.trace_id,b.sequence_id`,
  query => [query.projectId, query.owner ?? null, query.traceId ?? null]);
const deletion = statement<'read', { projectId: string; traceId?: string }, Deletion>('read', 'observation.browser.mask',
  `SELECT trace_id,span_id FROM observation_trace_deletions WHERE project_id=$1 AND ($2::varchar IS NULL OR trace_id=$2)`,
  query => [query.projectId, query.traceId ?? null]);
const annotations = statement<'read', Scope, Overlay>('read', 'observation.browser.overlays',
  `SELECT a.execution_id,a.query_text,a.label,a.final_result,j.state,
    CASE WHEN j.state='succeeded' AND j.result_json::json->'results'->0->>'caseId' = j.scope_key
      AND j.result_json::json->'results'->0->'evaluator'->>'key' = 'outcome-rejudge'
    THEN CAST(j.result_json::json->'results'->0->>'score' AS double precision)/100 ELSE NULL END AS score
   FROM observation_execution_annotations a LEFT JOIN evaluation_task_jobs j
    ON (a.project_id,a.workspace_id,a.principal_id,a.rejudge_job_id)=(j.project_id,j.workspace_id,j.owner_id,j.job_id)
   AND j.job_kind='independent-evaluation' AND j.scope_key=split_part(a.execution_id,':',1)
   AND j.view_json::json->>'source'='trace_rejudge' AND a.final_result IS NOT NULL
   WHERE (a.project_id,a.workspace_id,a.principal_id)=($1,$2,$3)`,
  query => [query.projectId, query.workspaceId, query.principalId]);
const tags = statement<'read', Scope & { ids: readonly string[] }, { trace_id: string }>('read', 'observation.browser.tags',
  `SELECT trace_id FROM observation_trace_tag_bindings WHERE (project_id,workspace_id,principal_id)=($1,$2,$3)
    AND tag_id=ANY($4::varchar[]) GROUP BY trace_id HAVING COUNT(DISTINCT tag_id)=$5`,
  query => [query.projectId, query.workspaceId, query.principalId, [...query.ids], query.ids.length]);
const faults = statement<'read', { projectId: string; workspaceId: string; owner?: string }, { task_id: string }>('read', 'observation.browser.faults',
  `SELECT DISTINCT task_id FROM observation_ras_events WHERE (project_id,workspace_id)=($1,$2)
    AND ($3::varchar IS NULL OR principal_id=$3) AND event_json::json->>'type'='anomaly'`,
  query => [query.projectId, query.workspaceId, query.owner ?? null]);
const faultEvents = statement<'read', { projectId: string; workspaceId: string; owner?: string; taskIds: readonly string[] },
  { event_json: string }>('read', 'observation.browser.fault-events',
  `SELECT event_json FROM observation_ras_events WHERE (project_id,workspace_id)=($1,$2)
    AND ($3::varchar IS NULL OR principal_id=$3) AND task_id=ANY($4::varchar[])
    ORDER BY event_at DESC,task_id,delivery_id LIMIT 20001`, query => [query.projectId, query.workspaceId, query.owner ?? null, query.taskIds]);
const table = (structure: string, rows: readonly object[]): ClickHouseExternalTable => ({ structure, rows });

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

function queryParameters(context: WorkspaceContext, request: Omit<ObservedExecutionQuery,'limit'|'cursor'> & { taskIds?: readonly string[] }) {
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
    ['execution_key', q.executionId], ['trace_key', q.traceId], ['task_key', q.taskId], ['agent_name', q.agentName],
    ['source_kind', q.sourceKind], ['trace_user', q.traceUser], ['ownership', q.ownership], ['anomaly', q.anomaly], ['model_name', q.model],
  ] as const) if (value !== undefined) terms.push(`${field} = ${param(value)}`);
  if (q.taskIds) terms.push(`has(${param(q.taskIds)},task_key)`);
  if (q.timeFrom !== undefined) terms.push(`timestamp_ms >= ${param(q.timeFrom)}`);
  if (q.timeTo !== undefined) terms.push(`timestamp_ms < ${param(q.timeTo)}`);
  if (q.framework) { const framework = param(q.framework); terms.push(`(framework=${framework} OR platform=${framework})`); }
  if (q.status) { const status = param(q.status); terms.push(`(trace_status=${status} OR score_status=${status})`); }
  if (q.scope && q.scope !== 'all') terms.push(q.scope === 'main' ? 'NOT is_subagent' : 'is_subagent');
  if (q.view === 'experiment') terms.push('NOT is_subagent');
  if (q.skill) terms.push(`has(skills,${param(q.skill)})`);
  if (q.ok !== undefined) terms.push(q.ok ? "trace_status='success'" : "trace_status!='success'");
  if (q.tagIds?.length) terms.push('NOT is_subagent AND trace_key IN (SELECT trace_id FROM qualified_tags)');
  for (const clause of q.filters ?? []) terms.push('(' + clauseSql(clause,param) + ')');
  return { parameters, terms, param };
}

type Fact = {
  trace_key: string; execution_key: string; span_key: string | null; timestamp_ms: string | number; task_key: string;
  span_name: string; is_subagent: 0 | 1 | boolean; span_count: string | number; framework: string | null; platform: string | null;
  agent_name: string | null; subagent_name: string | null; subagent_type: string | null;
  input_text: string; output_text: string | null; trace_user: string | null; source_kind: string | null;
  ownership: ObservedExecution['ownership']; trace_status: ObservedExecution['traceStatus']; score_status: ObservedExecution['status'];
  anomaly: ObservedExecution['anomaly']; label: string | null; model_name: string | null; latency_ms: number | null;
  model_ms: number | null; tool_ms: number | null; input_tokens: number | null; output_tokens: number | null; tokens: number | null;
  total_cost: number | null; tool_count: number; tool_error_count: number; llm_count: number; skills: string[]; agents: string[];
  models?: [string, number|null, number|null, number|null, number|null][]; tools?: [string, number|null, 0|1|boolean][];
  answer_score: number|null; answer_correct: 0|1|boolean|null; skill_score: number|null; fault_type: string | null;
  fault_severity: string | null; fault_recovered: 0|1|boolean|null;
  page_value?: string | number;
};
function indexedRow(row: Fact, revision: string): ObservedExecution {
  return {
    executionId: row.execution_key, traceId: row.trace_key, spanId: row.span_key ?? undefined, traceRevision: revision,
    timestamp: iso(row.timestamp_ms), taskId: row.task_key || undefined, name: row.span_name, isSubagent: !!row.is_subagent,
    spanCount: Number(row.span_count), framework: row.framework ?? undefined, platform: row.platform ?? undefined,
    sourceKind: row.source_kind ?? undefined, agentName: row.agent_name ?? undefined, subagentName: row.subagent_name ?? undefined,
    subagentType: row.subagent_type ?? undefined, input: row.input_text, output: row.output_text ?? undefined,
    traceUser: row.trace_user ?? undefined, ownership: row.ownership, traceStatus: row.trace_status, status: row.score_status,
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

export function createClickHouseTraceBrowserIndex(runner: TransactionRunner<WorkspaceContext>, client: ClickHouseHttp,
  readPrincipal: (context: WorkspaceContext) => string | undefined): TraceBrowserIndex {
  const operations = registerTransactions(runner, 'workspace', 'observation.browser');
  const analytics = registerAnalyticalOperations('workspace', 'observation.browser');
  const runRequestScope = operations.snapshot('request-scope', (db, context, owner: string | undefined, traceId: string | undefined, query: Pick<ObservedExecutionQuery, 'executionId' | 'traceId' | 'tagIds' | 'anomaly'>) => Promise.all([
    db.query(ownership,{ projectId: context.projectId, owner, traceId }),
    db.query(deletion,{ projectId: context.projectId, traceId }),
    db.query(annotations,context),
    query.tagIds?.length ? db.query(tags,{ ...context, ids: [...new Set(query.tagIds)] }) : [],
    query.anomaly ? db.query(faults,{ ...context, owner }) : [],
  ]));
  const runAddFaultDetails = operations.snapshot('add-fault-details', (db, context, taskIds: string[]) => db.query(faultEvents, { ...context, owner: readPrincipal(context), taskIds }));

  async function requestScope(context: WorkspaceContext, query: Pick<ObservedExecutionQuery, 'traceId' | 'executionId' | 'tagIds' | 'anomaly'> = {}) {
    const traceId = query.traceId ?? (query.executionId ? splitIndexedExecution(query.executionId)?.traceId : undefined);
    const owner = readPrincipal(context);
    try {
      const [receipts, masks, overlay, marked, anomalous] = await runRequestScope(context, owner, traceId, query);
      const tables = {
        summary_versions: table('trace_id String, summary_revision String', summaryVersions(receipts, masks)),
        overlays: table('execution_id String, query_text Nullable(String), label Nullable(String), final_result Nullable(String), state Nullable(String), score Nullable(Float64)', overlay),
        qualified_tags: table('trace_id String', marked),
        ras_faults: table('task_id String', anomalous),
      };
      return { tables, receipts, masks };
    } catch (cause) {
      throw observationError('TRACE_STORAGE_UNAVAILABLE', 'unavailable', '观测存储暂时不可用。请稍后重试。', true, cause);
    }
  }
  async function addFaultDetails(context: WorkspaceContext, rows: ObservedExecution[]) {
    const taskIds = [...new Set(rows.flatMap(row => row.taskId ? [row.taskId] : []))];
    if (!taskIds.length) return rows;
    const result = await runAddFaultDetails(context, taskIds);
    if (result.length > 20_000) throw observationError('OBSERVATION_RAS_SCAN_LIMIT', 'unavailable', 'Reduce the number of requested reliability tasks.');
    const byTask = new Map<string, RasEventWithPayload[]>();
    for (const record of result) {
      const row = JSON.parse(record.event_json) as RasEvent;
      const group = byTask.get(row.taskId) ?? [];
      group.push({ row, payload: JSON.parse(row.payloadJson) });
      byTask.set(row.taskId, group);
    }
    return rows.map(row => {
      const reported = summarizeRasEvents(row.taskId ? byTask.get(row.taskId) ?? [] : []);
      if (!reported.hasFault) return row;
      return { ...row, anomaly: 'abnormal' as const, faultType: reported.kinds[0], faultSeverity: reported.maxSeverity ?? undefined,
        faultRecovered: reported.recoveryOutcome === 'success' ? true : reported.recoveryOutcome === 'failed' ? false : undefined };
    });
  }
  async function execute<T>(sql: string, params: Record<string,string>, tables: Record<string,ClickHouseExternalTable>) {
    try { return jsonRows<T>(await client.execute(storedExecutionFactsSql + '\n' + sql + ' FORMAT JSONEachRow',
      params, undefined, tables)); }
    catch (cause) {
      throw observationError('TRACE_ANALYTICAL_UNAVAILABLE','unavailable','Trace analytical storage is temporarily unavailable.',true,cause);
    }
  }
  const queryExecutions = analytics.query('executions', async (context, query: Omit<ObservedExecutionQuery,'limit'|'cursor'> & { taskIds?: readonly string[] },
    page?: { limit: number; offset?: number; cursorValue?: string | number; cursorId?: string }) => {
    const {parameters, terms, param} = queryParameters(context, query);
    const scope = await requestScope(context,query);
    if (!scope.receipts.length) return [];
    const sort = sorter[query.sort ?? 'timestamp'];
    const ascending = query.dir === 'asc';
    if (page?.cursorId !== undefined && page.cursorValue !== undefined) {
      const anchor = param(page.cursorValue);
      terms.push(`(${sort} ${ascending ? '>' : '<'} ${anchor} OR (${sort}=${anchor} AND execution_key > ${param(page.cursorId)}))`);
    }
    if (page?.offset) parameters.pageOffset = String(page.offset);
    const columns = query.fields === 'light' ? '* EXCEPT (models,tools,output_text)' : '*';
    const result = await execute<Fact>(`SELECT ${columns}, ${sort} AS page_value FROM facts
      WHERE ${terms.join(' AND ') || '1'} ORDER BY ${sort} ${ascending ? 'ASC' : 'DESC'}, execution_key ASC
      ${page ? 'LIMIT ' + (page.limit + 1) : ''}${page?.offset ? ' OFFSET {pageOffset:UInt64}' : ''}`,parameters,scope.tables);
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
    const scope = await requestScope(context, query);
    const emptyOptions = { frameworks: [], sources: [], agents: [], users: [] };
    const empty = { total: 0, failedCount: 0, avgLatencyMs: 0, toolErrorRate: 0,
      ...(includeFilterOptions ? { filterOptions: emptyOptions } : {}) };
    if (!scope.receipts.length) return empty;
    const choices = (expression: string) =>
      `arraySort(groupUniqArrayIf(200)(ifNull(${expression},''), notEmpty(ifNull(${expression},''))))`;
    const [row] = await execute<{ total: string; failed: string; avg_ms: number | null; tools: number; tool_errors: number } & Partial<TraceFilterOptions>>(
      `SELECT count() AS total, countIf(trace_status='failed') AS failed, avg(ifNull(CAST(latency_ms AS Nullable(Float64)),0.0)) AS avg_ms,
        sum(toFloat64(tool_count)) AS tools, sum(toFloat64(tool_error_count)) AS tool_errors
        ${includeFilterOptions ? `, ${choices('coalesce(framework, platform)')} AS frameworks, ${choices('source_kind')} AS sources,
          ${choices('agent_name')} AS agents, ${choices('trace_user')} AS users` : ''}
        FROM facts WHERE ${terms.join(' AND ') || '1'}`,
      parameters, scope.tables,
    );
    if (!row || !Number(row.total)) return empty;
    return {
      total: Number(row.total), failedCount: Number(row.failed), avgLatencyMs: row.avg_ms ?? 0,
      ...(includeFilterOptions ? { filterOptions: { frameworks: row.frameworks ?? [], sources: row.sources ?? [],
        agents: row.agents ?? [], users: row.users ?? [] } } : {}),
      toolErrorRate: row.tools ? Math.round(row.tool_errors * 1000 / row.tools) / 10 : 0,
    };
  });

  const queryFacetValues = analytics.query('facet-values', async (context, query: ObservedExecutionQuery, column: TraceFacetColumn) => {
    const { parameters, terms } = queryParameters(context, query);
    const scope = await requestScope(context, query);
    if (!scope.receipts.length) return [];
    const [field] = clauseColumns[column];
    const values = column === 'skill' ? 'arrayDistinct(skills)' : `[ifNull(${field},'')]`;
    if (column !== 'skill') terms.push(column === 'subagentType' ? 'is_subagent' : 'NOT is_subagent');
    const rows = await execute<{ value: string; count: string }>(
      `SELECT value, count() AS count FROM (
        SELECT arrayJoin(${values}) AS value FROM facts WHERE ${terms.join(' AND ') || '1'}
      ) WHERE notEmpty(value) GROUP BY value ORDER BY count DESC, value ASC LIMIT ${traceFacetLimit}`,
      parameters, scope.tables,
    );
    return rows.map(row => ({ value: row.value, count: Number(row.count) }));
  });

  const queryDashboard = analytics.query('dashboard', async (context, query: Parameters<TraceBrowserIndex['dashboard']>[1], now: number): Promise<ObservationDashboard> => {
    const scope = await requestScope(context);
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
    const result = await execute<Aggregate>(`SELECT GROUPING(agent_name) AS summary, ifNull(agent_name,'') AS agent,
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
      FROM facts WHERE NOT is_subagent GROUP BY GROUPING SETS ((agent_name),())`,parameters,scope.tables);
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

  return {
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
      return { items: query.anomaly ? await addFaultDetails(context, items) : items, ...(end && result.length > query.limit && {
        nextCursor: signature + '.' + Buffer.from(JSON.stringify([numericSort ? Number(end.value) : end.value,end.row.executionId])).toString('base64url'),
      }) };
    },
    async find(context, query) { return (await queryExecutions(context,query)).map(item=>item.row); },
    dashboard: queryDashboard,
    statistics: queryStatistics,
    facetValues: queryFacetValues,
  };
}
