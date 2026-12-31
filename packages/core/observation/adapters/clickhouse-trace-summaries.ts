import type { WorkspaceContext } from '../../foundation/common/context/call-context';
import { clickhouseArray } from './clickhouse-parameters';
import type { AnalyticalQueryClient } from '../../foundation/storage';
import { registerAnalyticalOperations, registerTransactions } from '../../foundation/storage/runtime/operation-host';
import { defineStatement as sql } from '../../foundation/storage/runtime/statements';
import type { TransactionRunner } from '../../foundation/storage/interfaces/transactional/session';
import { executionFactsSql, summarySpansSql } from './clickhouse-browser-facts';
import { isLangfuseSpan, normalizeLangfuseSpan, projectLangfuseTrace } from './langfuse-otlp';
import type { ObservationSpan } from '../interfaces/trace-service';
import type { SummaryBasis, TraceSummaryMask, TraceSummaryProjection } from '../interfaces/internal/trace-summary-projection';
import { groupedSummaryViews, readSummaryInputs, summaryVersions, traceSummaryProjectionPrefix } from './trace-summary-versions';

function table(structure: string, rows: readonly object[] = []) {
  return { structure, rows };
}

const traceIdsPage = sql<'read', { projectId: string; after: string }, { trace_id: string }>('read', 'observation.summary-traces-page',
  `SELECT DISTINCT trace_id FROM observation_trace_batches WHERE project_id=$1 AND trace_id>$2
   ORDER BY trace_id LIMIT 64`, input => [input.projectId, input.after]);

const baseTables = {
  overlays: table('execution_id String, query_text Nullable(String), label Nullable(String), final_result Nullable(String), state Nullable(String), score Nullable(Float64)'),
  ras_faults: table('task_id String'),
};

function summaryTables(view: readonly { trace_id: string; receipt_id: string }[], masks: readonly TraceSummaryMask[]) {
  const versions = summaryVersions(view, masks);
  return {
    ...baseTables,
    published: table('trace_id String, receipt_id String', view.map(({ trace_id, receipt_id }) => ({ trace_id, receipt_id }))),
    deletions: table('trace_id String, span_id String', masks),
    summary_versions: table('trace_id String, summary_revision String', versions),
    langfuse_summary_attributes: table('trace_key String, span_key String, attributes_json String'),
  };
}

function langfuseSummaryAttributes(span: ObservationSpan) {
  const attributes = { ...span.attributes };
  for (const key of ['input', 'output', 'query', 'finalResult']) {
    const value = attributes[key];
    if (value != null && typeof value !== 'string') attributes[key] = JSON.stringify(value);
  }
  return [{ trace_key: span.traceId, span_key: span.spanId, attributes_json: JSON.stringify(attributes) }];
}

export function createTraceSummaryProjection(runner: TransactionRunner<WorkspaceContext>, client: AnalyticalQueryClient): TraceSummaryProjection {
  const records = registerTransactions(runner, 'workspace', 'observation.trace-summary');
  const analytics = registerAnalyticalOperations('workspace', 'observation.trace-summary');
  let projection: { facts: string; settings: string } | undefined;
  async function summarySql() {
    if (projection) return projection;
    const [major, minor] = (await client.execute('SELECT version()')).trim().split('.').map(Number);
    const sortedLookup = major > 24 || (major === 24 && minor >= 12);
    projection = {
      facts: executionFactsSql(true, sortedLookup ? 'indexOfAssumeSorted' : 'indexOf'),
      // The 24.8 analyzer can exceed the request timeout expanding the nested summary expressions.
      settings: major === 24 && minor === 8 ? ' SETTINGS enable_analyzer=0' : '',
    };
    return projection;
  }
  const read = records.snapshot('prepare', (session, context, ids: readonly string[], pendingReceipt?: string) =>
    readSummaryInputs(session, { projectId: context.projectId, traceIds: ids, pendingReceipt }));
  const page = records.snapshot('backfill-page', (session, context, after: string) =>
    session.query(traceIdsPage, { projectId: context.projectId, after }));
  async function projectionTables(context: WorkspaceContext, view: readonly { trace_id: string; receipt_id: string }[], masks: readonly TraceSummaryMask[]) {
    const tables = summaryTables(view, masks);
    // Apply visibility and deletion masks before finding mixed traces. Ordinary OTLP nodes
    // connect model calls to their owning Agent but must never replace the stored attributes.
    const raw = await client.execute(`SELECT trace_key, span_key, if(marked, latest, '') AS span,
        JSONExtractString(latest,'parentSpanId') AS parent,
        JSONExtractString(latest,'attributes','kind') AS kind,
        JSONExtractString(latest,'attributes','gen_ai.operation.name') AS operation,
        JSONType(latest,'attributes','executionId')='String' AS execution
      FROM (SELECT *, JSONHas(latest,'attributes','langfuse.observation.type')
        OR JSONHas(latest,'attributes','langfuse.internal.is_app_root') AS marked FROM (${summarySpansSql}))
      QUALIFY max(marked) OVER (PARTITION BY trace_key) = 1
      FORMAT JSONEachRow`, { project: context.projectId }, undefined, tables);
    const byTrace = new Map<string, ObservationSpan[]>();
    for (const line of raw.trim().split('\n').filter(Boolean)) {
      const row = JSON.parse(line);
      const span: ObservationSpan = row.span ? normalizeLangfuseSpan(JSON.parse(row.span)) : {
        traceId: row.trace_key, spanId: row.span_key, parentSpanId: row.parent, name: '', startTimeUnixNano: '0',
        attributes: { kind: row.execution ? 'agent' : row.kind, 'gen_ai.operation.name': row.operation },
      };
      const group = byTrace.get(span.traceId) ?? [];
      group.push(span);
      byTrace.set(span.traceId, group);
    }
    tables.langfuse_summary_attributes = table('trace_key String, span_key String, attributes_json String',
      [...byTrace.values()].flatMap(spans => projectLangfuseTrace(spans).filter(isLangfuseSpan).flatMap(langfuseSummaryAttributes)));
    return tables;
  }
  const append = analytics.append('publish', async (context, input: Awaited<ReturnType<typeof read>>,
    masks: typeof input.masks) => {
    for (const view of groupedSummaryViews(input.receipts)) {
      if (!view.length) continue;
      const scope = { project: context.projectId };
      const tables = await projectionTables(context, view, masks);
      const { facts, settings } = await summarySql();
      await client.execute(`INSERT INTO observation_trace_summaries
        ${facts}
        SELECT {project:String},v.summary_revision,f.root_span_id,f.* EXCEPT(root_span_id)
        FROM facts f ALL INNER JOIN summary_versions v ON v.trace_id=f.trace_key${settings}`, scope, undefined, tables);
    }
  });
  const candidates = analytics.query('jiuwen-cleanup-page', async (context, after: string) => {
    const rows = await client.execute(`SELECT DISTINCT trace_key FROM observation_trace_summaries
      WHERE project_id={project:String} AND trace_key>{after:String}
        AND (is_subagent OR empty(task_key)) AND framework='jiuwen' AND source_kind='otlp'
      ORDER BY trace_key LIMIT 64 FORMAT JSONEachRow`, { project: context.projectId, after });
    return rows.trim().split('\n').filter(Boolean).map(line => (JSON.parse(line) as { trace_key: string }).trace_key);
  });
  const clean = analytics.remove('obsolete-jiuwen-executions', async (context, input: Awaited<ReturnType<typeof read>>) => {
    for (const view of groupedSummaryViews(input.receipts)) {
      if (!view.length) continue;
      const scope = { project: context.projectId };
      const tables = await projectionTables(context, view, input.masks);
      // ReplacingMergeTree replaces existing keys but retains executions removed by a new projection.
      const { facts, settings } = await summarySql();
      const obsolete = await client.execute(`${facts}
        SELECT concat(trace_key,'/',toString(summary_revision),'/',execution_key) AS summary_key
        FROM observation_trace_summaries FINAL WHERE project_id={project:String} AND (is_subagent OR empty(task_key))
          AND framework='jiuwen' AND source_kind='otlp'
          AND (trace_key,toString(summary_revision)) IN (SELECT trace_id,summary_revision FROM summary_versions)
          AND (trace_key,execution_key) NOT IN (SELECT trace_key,execution_key FROM facts)${settings}
        FORMAT JSONEachRow`, scope, undefined, tables);
      const keys = obsolete.trim().split('\n').filter(Boolean).map(line => (JSON.parse(line) as { summary_key: string }).summary_key);
      for (let offset = 0; offset < keys.length; offset += 100) {
        await client.execute(`DELETE FROM observation_trace_summaries WHERE project_id={project:String}
          AND has({keys:Array(String)},concat(trace_key,'/',toString(summary_revision),'/',execution_key))
          SETTINGS lightweight_deletes_sync=1`, { ...scope, keys: clickhouseArray(keys.slice(offset, offset + 100)) });
      }
    }
  });

  async function prepare(context: WorkspaceContext, traceIds: readonly string[], pendingReceipt?: string,
    addedMasks: readonly TraceSummaryMask[] = []): Promise<SummaryBasis | undefined> {
    if (!traceIds.length) return;
    const inputs = await read(context, traceIds, pendingReceipt);
    const masks = [...new Map([...inputs.masks, ...addedMasks].map(mask => [
      mask.trace_id + ':' + mask.span_id, mask,
    ])).values()];
    await append(context, inputs, masks);
    return { traceIds, signature: inputs.signature };
  }

  return {
    prepare,
    async backfill(context: WorkspaceContext) {
      let after = '';
      for (;;) {
        const rows = await page(context, after);
        if (!rows.length) break;
        const ids = rows.map(row => row.trace_id);
        const inputs = await read(context, ids);
        await append(context, inputs, inputs.masks);
        after = ids[ids.length - 1];
      }
      after = '';
      for (;;) {
        const ids = await candidates(context, after);
        if (!ids.length) return;
        await clean(context, await read(context, ids));
        if (ids.length < 64) return;
        after = ids[ids.length - 1];
      }
    },
    async purgeSuperseded(context: WorkspaceContext, traceId: string) {
      const input = await read(context, [traceId]);
      const current = input.masks.some(mask => mask.span_id === '') ? [] :
        groupedSummaryViews(input.receipts).flatMap(receipts => summaryVersions(receipts, input.masks).map(item => item.summary_revision));
      await client.execute(`DELETE FROM observation_trace_summaries
        WHERE project_id={project:String} AND trace_key={trace:String}
          AND NOT has({current:Array(String)},toString(summary_revision)) SETTINGS lightweight_deletes_sync=1`,
      { project: context.projectId, trace: traceId, current: clickhouseArray(current) });
    },
  };
}

export function storedExecutionFacts(visibleRevisions?: string) {
  return `WITH facts AS (
  SELECT s.* REPLACE (
    coalesce(overlay.query_text,identity.input_text,s.input_text) AS input_text,
    coalesce(identity.agent_id,s.agent_name) AS agent_name,
    if(isNotNull(identity.agent_id),'openjiuwen',s.framework) AS framework,
    if(isNotNull(identity.agent_id),'openjiuwen',s.platform) AS platform,
    if(isNull(identity.agent_id),s.agents,arrayDistinct(arrayConcat([assumeNotNull(identity.agent_id)],
      arrayFilter(name -> name != ifNull(s.agent_name,''),s.agents)))) AS agents,
    coalesce(overlay.final_result,s.output_text) AS output_text,
    coalesce(overlay.label,s.label) AS label,
    multiIf(overlay.score >= 0.8,'passed',overlay.score < 0.8,'failed',overlay.state IN ('queued','running'),'evaluating','unscored') AS score_status,
    overlay.score AS answer_score, if(overlay.score IS NULL,NULL,overlay.score>=0.8) AS answer_correct,
    if(ras.task_id != '', 'abnormal', s.anomaly) AS anomaly
  ), identity.agent_label AS agent_label${visibleRevisions ? ', visibility.observed_ip AS visibility_observed_ip, visibility.revision AS visibility_trace_revision' : ''}
  FROM (
    SELECT * FROM observation_trace_summaries FINAL WHERE project_id={project:String}
      ${visibleRevisions ? '' : 'AND (trace_key,toString(summary_revision)) IN (SELECT trace_id,summary_revision FROM summary_versions)'}
  ) AS s
  ${visibleRevisions ? `ALL INNER JOIN (${visibleRevisions}) AS visibility
    ON s.trace_key=visibility.trace_id AND toString(s.summary_revision)=lower(hex(SHA256(concat('${traceSummaryProjectionPrefix}', visibility.revision))))` : ''}
  LEFT ANY JOIN overlays AS overlay ON s.execution_key=overlay.execution_id
  LEFT ANY JOIN trace_execution_identity AS identity ON s.execution_key=identity.trace_id
  LEFT ANY JOIN ras_faults AS ras ON s.task_key=ras.task_id
)`;
}

export const storedExecutionFactsSql = storedExecutionFacts();
