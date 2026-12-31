import { ApplicationError } from '../../foundation/common/errors/runtime';
import type { ObservationSpan, TraceStatus } from '../interfaces/trace-service';
import { clickhouseArray } from './clickhouse-parameters';
import type { AnalyticalQueryClient } from '../../foundation/storage';
import type { StorageOperationRegistry } from '../../foundation/storage';
import { createAnalyticalStore } from '../../foundation/storage/runtime/operation-host';
import type { JiuwenStructure, ObservationOperations as Catalog } from '../interfaces/internal/storage-operations';
import { isJiuwenSpan, jiuwenDelegatedTools, jiuwenDispatchTargetPaths, jiuwenStructureAttributes, jiuwenToolResult } from './jiuwen-otlp';
import { logTimingPolicy } from '../application/log-trace-timing';
import { deepSeekStructureAttributes, deepSeekStructureEvents, isDeepSeekLog } from '../application/deepseek-log-trace';
import { conversationStructureAttributes, conversationStructureEvents, isConversationLog } from '../application/conversation-log-trace';
import { benchmarkConversationFramework, benchmarkModelSpanSql, needsBenchmarkTraceCompatibility } from './harbor-benchmark-otlp';
import { harborModelPromptSql, latestSpanSql } from './clickhouse-browser-facts';

import { traceSummaryRevision } from './trace-summary-versions';
import { hasLangfuseRootUser, isLangfuseSpan, normalizeLangfuseSpan } from './langfuse-otlp';

const traceId = /^[0-9a-f]{32}$/;
const receiptId = /^[0-9a-f-]{36}$/;
const spanId = /^[0-9a-f]{16}$/;
const integerNs = /^\d{1,20}$/;
const summaryRevision = /^[0-9a-f]{64}$/;

function parseSpans(response: string): ObservationSpan[] {
  return response.trim().split('\n').filter(Boolean).map(line =>
    normalizeLangfuseSpan(JSON.parse(JSON.parse(line).span) as ObservationSpan));
}

function parseStructure(response: string): JiuwenStructure {
  const hints = new Map<string, string[]>();
  const spans = response.trim().split('\n').filter(Boolean).map(line => {
    const { dispatchTargets, iteration, isRoot, ...row } = JSON.parse(line) as ObservationSpan & {
      dispatchTargets: string[]; iteration?: string; isRoot?: number;
    };
    if (dispatchTargets.length) hints.set(row.spanId, dispatchTargets);
    return { ...row, parentSpanId: row.parentSpanId || undefined, endTimeUnixNano: row.endTimeUnixNano || undefined,
      // These typed fields distinguish internal iterations from actual Agent executions.
      // JSONExtractString alone drops numeric iterations and boolean root flags.
      attributes: { ...Object.fromEntries(Object.entries(row.attributes).filter(([, value]) => value !== '')),
        ...(iteration && { 'deepagent.task.iteration': JSON.parse(iteration) }),
        ...(isRoot && { 'openjiuwen.trace.root': true }) } };
  });
  return { spans, dispatchTargets: hints };
}

function parseLogStructure(response: string): ObservationSpan[] {
  return response.trim().split('\n').filter(Boolean).map(line => {
    const { attributes, parentSpanId, endTimeUnixNano, ...span } = JSON.parse(line) as
      Omit<ObservationSpan, 'attributes'> & { attributes: Record<string, string> };
    return { ...span, parentSpanId: parentSpanId || undefined, endTimeUnixNano: endTimeUnixNano || undefined,
      attributes: Object.fromEntries(Object.entries(attributes).flatMap(([key, value]) => value ? [[key, JSON.parse(value)]] : [])) };
  });
}

function compactLogField(key: string) {
  if (key !== 'agent_insight.claude.subagent_type') return `JSONExtractRaw(fields,'${key}')`;
  const alternatives = ['tool_parameters', 'tool_input'].flatMap(name => ['subagent_type', 'subagentType'].flatMap(kind =>
    [`JSONExtractString(fields,'${name}','${kind}')`, `JSONExtractString(JSONExtractString(fields,'${name}'),'${kind}')`]));
  return `toJSONString(coalesce(${[`JSONExtractString(fields,'${key}')`, ...alternatives].map(value => `nullIf(${value},'')`).join(',')},''))`;
}

function record(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null ? value as Record<string, unknown> : {};
}

function matches(value: unknown, format: RegExp): value is string {
  return typeof value === 'string' && format.test(value);
}

function invalidProjection(): never {
  throw new ApplicationError({ code: 'TRACE_PROJECTION_INPUT_INVALID', category: 'internal',
    safeMessage: 'Trace 索引操作的数据格式不正确。', retryable: false });
}

export function createObservationProjection(client: AnalyticalQueryClient, projectId: string) {
  const registry = {
    'observation.project-spans': {
      kind: 'analytical-append', scope: 'workspace',
      parseInput(value) {
        const input = record(value);
        if (!matches(input.receiptId, receiptId) || !matches(input.sequenceId, /^\d+$/) ||
            !matches(input.contentDigest, /^sha256:[0-9a-f]{64}$/) || !Array.isArray(input.spans) ||
            input.spans.some(value => !matches(record(value).traceId, traceId) || !matches(record(value).spanId, spanId))) {
          invalidProjection();
        }
        return { receiptId: input.receiptId, sequenceId: input.sequenceId,
          contentDigest: input.contentDigest, spans: input.spans as ObservationSpan[] };
      },
      handler: {
        contract: { publication: 'explicit', identifyReplay: input => ({
          key: input.receiptId, revision: input.sequenceId, digest: input.contentDigest,
        }) },
        async run(context, input) {
          for (let offset = 0; offset < input.spans.length; offset += 1000) {
            const rows = input.spans.slice(offset, offset + 1000).map(span => ({
              project_id: context.projectId, trace_id: span.traceId, span_id: span.spanId,
              receipt_id: input.receiptId, sequence_id: input.sequenceId, span_json: JSON.stringify(span),
            }));
            await client.execute('INSERT INTO observation_spans FORMAT JSONEachRow', {}, rows);
          }
        },
      },
    },
    'observation.read-spans': {
      kind: 'analytical-query', scope: 'workspace',
      parseInput(value) {
        const input = record(value);
        if (!Array.isArray(input.traceIds) || input.traceIds.some(value => !matches(value, traceId)) ||
            !Array.isArray(input.receiptIds) || input.receiptIds.some(value => !matches(value, receiptId))) invalidProjection();
        return { traceIds: input.traceIds as string[], receiptIds: input.receiptIds as string[],
          ...(input.boundedTeamView === true && { boundedTeamView: true }) };
      },
      handler: {
        contract: { consistency: 'stable', binding: 'revision' },
        async run(context, input) {
          if (!input.receiptIds.length) return [];
          // Receipt identifiers come from the transactional publication snapshot.
          const receipts = '[' + input.receiptIds.map(id => "'" + id + "'").join(',') + ']';
          // Read one extra row so a truncated display can never pass as a complete run.
          // A single trace can include large model messages in many parts.
          // Avoid parallel aggregation buffers when loading those payloads.
          const settings = ' SETTINGS max_threads=1, max_block_size=256';
          const bound = input.boundedTeamView
            ? ` LIMIT 1001${settings}, max_result_bytes=33554432, result_overflow_mode='throw'`
            : input.traceIds.length === 1 ? settings : '';
          const result = await client.execute(`SELECT ${latestSpanSql} AS span FROM observation_spans
            WHERE project_id={project:String} AND trace_id IN ({traces:Array(String)}) AND receipt_id IN ({receipts:Array(String)})
            GROUP BY trace_id,span_id ORDER BY trace_id,span_id${bound} FORMAT JSONEachRow`, {
            project: context.projectId, traces: '[' + input.traceIds.map(id => "'" + id + "'").join(',') + ']', receipts,
          });
          return parseSpans(result);
        },
      },
    },
    'observation.span-page': {
      kind: 'analytical-query', scope: 'workspace',
      parseInput(value: unknown) {
        const input = record(value);
        const after = record(input.after);
        if (!matches(input.traceId, traceId) || !matches(input.revision, summaryRevision) ||
            !Array.isArray(input.receiptIds) || !input.receiptIds.every(id => matches(id, receiptId)) ||
            !Array.isArray(input.masked) || !input.masked.every(id => matches(id, spanId)) ||
            typeof input.limit !== 'number' || !Number.isInteger(input.limit) || input.limit < 1 || input.limit > 100 ||
            (input.after !== undefined && (!matches(after.start, integerNs) || !matches(after.id, spanId))) ||
            (input.focus !== undefined && !matches(input.focus, spanId))) invalidProjection();
        return input as Catalog['observation.span-page']['input'];
      },
      handler: {
        contract: { consistency: 'stable', binding: 'revision' },
        async run(context, input) {
          const scope = { project: context.projectId, trace: input.traceId, revision: traceSummaryRevision(input.revision), focus: input.focus ?? '',
            receipts: clickhouseArray(input.receiptIds), masked: clickhouseArray(input.masked) };
          const visible = `FROM observation_spans WHERE project_id={project:String} AND trace_id={trace:String}
            AND receipt_id IN ({receipts:Array(String)}) AND NOT has({masked:Array(String)},toString(span_id))`;
          const resume = input.after ? 'WHERE (start_ns,span_key)>({start:UInt64},{after:String})' : '';
          const metaSql = `SELECT root_span_id AS root, span_count AS count, timestamp_ms, span_name AS name, agent_name, tokens, trace_status AS status,
            framework, source_kind, latency_ms, input_text, output_text, langfuse_has_query, langfuse_has_answer FROM
            observation_trace_summaries FINAL WHERE project_id={project:String} AND trace_key={trace:String}
              AND summary_revision={revision:String} AND NOT is_subagent LIMIT 1 FORMAT JSONEachRow`;
          const [rows, meta] = await Promise.all([
            client.execute(`SELECT span FROM (SELECT toString(span_id) AS span_key,${latestSpanSql} AS span,
              toUInt64OrZero(JSONExtractString(span,'startTimeUnixNano')) AS start_ns ${visible} GROUP BY span_id)
              ${resume} ORDER BY start_ns,span_key LIMIT {limit:UInt32} FORMAT JSONEachRow`,
              { ...scope, start: input.after?.start ?? '', after: input.after?.id ?? '', limit: String(input.limit + 1) }),
            client.execute(metaSql, scope),
          ]);
          const spans = parseSpans(rows);
          const summary = meta.trim() ? JSON.parse(meta.trim()) as {
            root: string; count: string | number; timestamp_ms: string | number; name: string; agent_name: string | null; tokens: number | null; status: TraceStatus;
            langfuse_has_query: number; langfuse_has_answer: number;
            framework: string | null; source_kind: string | null; latency_ms: number | null; input_text: string | null; output_text: string | null;
          } : undefined;
          const seen = new Map(spans.slice(0, input.limit).map(span => [span.spanId, span]));
          const anchors: ObservationSpan[] = [];
          async function load(ids: string[]) {
            const need = ids.filter(id => matches(id, spanId) && !seen.has(id));
            if (!need.length) return;
            const entries = parseSpans(await client.execute(`SELECT ${latestSpanSql} AS span ${visible}
              AND span_id IN ({ids:Array(String)}) GROUP BY span_id FORMAT JSONEachRow`, {...scope, ids: clickhouseArray(need)}));
            for (const entry of entries) {
              seen.set(entry.spanId, entry);
              anchors.push(entry);
            }
          }
          if (!input.after) {
            await load([...new Set([summary?.root, input.focus].filter((id): id is string => Boolean(id)))]);
            let span = input.focus ? seen.get(input.focus) : undefined;
            const linked = new Set<string>();
            while (span?.parentSpanId && linked.size < 16 && !linked.has(span.spanId)) {
              linked.add(span.spanId);
              await load([span.parentSpanId]);
              span = seen.get(span.parentSpanId);
            }
          }
          if ((input.after || !summary?.root) && spans.some(needsBenchmarkTraceCompatibility)) {
            if (summary?.root) await load([summary.root]);
            else {
              const [root] = parseSpans(await client.execute(`SELECT ${latestSpanSql} AS span ${visible}
                GROUP BY span_id HAVING empty(JSONExtractString(span,'parentSpanId'))
                ORDER BY toUInt64OrZero(JSONExtractString(span,'startTimeUnixNano')),span_id LIMIT 1 FORMAT JSONEachRow`, scope));
              if (root && !seen.has(root.spanId)) anchors.push(root);
            }
          }
          let sessionTurns: ObservationSpan[] | undefined;
          if (summary && (input.after || Number(summary.count) > input.limit) &&
              seen.get(summary.root)?.attributes['agent_insight.session_root'] === true) {
            const metadata = await client.execute(`SELECT toString(span_id) AS id,
              JSONExtractString(span,'startTimeUnixNano') AS start,JSONExtractString(span,'endTimeUnixNano') AS end
              FROM (SELECT span_id,${latestSpanSql} AS span ${visible} GROUP BY span_id)
              WHERE JSONExtractString(span,'parentSpanId')={root:String}
                AND JSONExtractBool(span,'attributes','agent_insight.session_turn')
              ORDER BY toUInt64(start),id FORMAT JSONEachRow`, { ...scope, root: summary.root });
            sessionTurns = metadata.trim().split('\n').filter(Boolean).map(line => {
              const { id, start, end } = JSON.parse(line) as { id: string; start: string; end: string };
              return { traceId: input.traceId, spanId: id, parentSpanId: summary.root, name: 'turn',
                startTimeUnixNano: start, endTimeUnixNano: end || undefined,
                attributes: { 'agent_insight.session_turn': true, input: summary.input_text, output: summary.output_text,
                  traceStatus: summary.status } };
            });
          }
          let benchmarkUserPrompt: string | null | undefined;
          const benchmarkRoot = !input.after
            ? (summary?.root ? seen.get(summary.root) : [...spans, ...anchors].find(span => !span.parentSpanId)) : undefined;
          const benchmarkFramework = benchmarkRoot && benchmarkConversationFramework(benchmarkRoot);
          if (benchmarkRoot && benchmarkFramework) {
            const nativePrompt = benchmarkRoot.attributes['input.value'];
            const rootPrompt = benchmarkFramework === 'opencode' && typeof nativePrompt === 'string' && nativePrompt.trim()
              ? nativePrompt : '';
            const candidate = rootPrompt ? 'CAST(NULL AS Nullable(String))' : harborModelPromptSql('fields', benchmarkFramework === 'xiaoo');
            const query = await client.execute(`WITH ${candidate} AS prompt,
              toUInt64OrZero(JSONExtractString(span,'startTimeUnixNano')) AS start_ns
              SELECT countIf(JSONExtractString(fields,'role')='user' OR
                       JSONExtractString(fields,'trace_kind')='user') AS reported,
                argMinIf(prompt, tuple(start_ns, span_id), notEmpty(JSONExtractString(span,'parentSpanId'))
                  AND JSONExtractString(fields,'service.name')='harbor' AND JSONExtractString(fields,'agent_insight.source')='otlp'
                  AND ${benchmarkModelSpanSql('fields')}) AS earliest
              FROM (SELECT span_id, ${latestSpanSql} AS span, JSONExtractRaw(span,'attributes') AS fields
                ${visible} GROUP BY span_id)
              FORMAT JSONEachRow`, scope);
            const { reported, earliest } = JSON.parse(query) as { reported: string | number; earliest: string | null };
            benchmarkUserPrompt = Number(reported) ? null : rootPrompt || earliest || null;
          }
          let jiuwenStructure: JiuwenStructure | undefined;
          if (summary?.framework === 'jiuwen' || summary?.framework === 'jiuwenswarm' ||
              spans.some(isJiuwenSpan) || anchors.some(isJiuwenSpan)) {
            const fields = jiuwenStructureAttributes.map(key => `'${key}',JSONExtractString(fields,'${key}')`).join(',');
            const tools = jiuwenDelegatedTools.map(tool => `'${tool}'`).join(',');
            const targets = jiuwenDispatchTargetPaths.map(keys => `JSONExtractString(result,${keys.map(key => `'${key}'`).join(',')})`).join(',');
            jiuwenStructure = parseStructure(await client.execute(`WITH
              if(JSONType(fields,'${jiuwenToolResult}')='String', JSONExtractString(fields,'${jiuwenToolResult}'),
                JSONExtractRaw(fields,'${jiuwenToolResult}')) AS result
              SELECT toString(trace_id) AS traceId, toString(span_id) AS spanId,
              JSONExtractString(span,'parentSpanId') AS parentSpanId, JSONExtractString(span,'startTimeUnixNano') AS startTimeUnixNano,
              JSONExtractString(span,'endTimeUnixNano') AS endTimeUnixNano, JSONExtractString(span,'name') AS name,
              if(JSONExtractString(fields,'gen_ai.tool.name') IN (${tools}) OR JSONExtractString(fields,'kind')='task',
                arrayFilter(target -> notEmpty(target), [${targets}]), []) AS dispatchTargets,
              JSONExtractRaw(fields,'deepagent.task.iteration') AS iteration,
              JSONExtractBool(fields,'openjiuwen.trace.root') AS isRoot,
              map(${fields}) AS attributes
              FROM (SELECT trace_id, span_id, ${latestSpanSql} AS span, JSONExtractRaw(span,'attributes') AS fields
                ${visible} GROUP BY trace_id,span_id)
              QUALIFY (countIf(JSONExtractString(fields,'openjiuwen.execution.subject.kind')='team_leader') OVER () > 0
                AND countIf(JSONExtractString(fields,'openjiuwen.execution.subject.kind')='team_member') OVER () > 0)
                OR (countIf(JSONExtractString(fields,'openjiuwen.execution.subject.kind')='main_agent') OVER () > 0
                AND countIf(JSONExtractString(fields,'openjiuwen.execution.subject.kind')='subagent') OVER () > 0)
              FORMAT JSONEachRow`, scope));
          }
          let logStructure: ObservationSpan[] | undefined;
          const sample = [...spans, ...anchors].find(span => isDeepSeekLog(span) || isConversationLog(span));
          const logFramework = sample?.attributes['agent_insight.framework'] ??
            (summary?.source_kind === 'otlp-log' ? summary.framework : undefined);
          const logFields = logFramework === 'deepseek-harness' ? deepSeekStructureAttributes :
            logFramework === 'codeagent' || logFramework === 'claudecode' ? conversationStructureAttributes : undefined;
          if (logFields && (input.after || spans.length > input.limit || Number(summary?.count) > spans.length)) {
            const fields = logFields.map(key => `'${key}',${compactLogField(key)}`).join(',');
            const eventNames = (logFramework === 'deepseek-harness' ? deepSeekStructureEvents : conversationStructureEvents)
              .map(name => `'${name}'`).join(',');
            logStructure = parseLogStructure(await client.execute(`WITH toUInt64OrZero(JSONExtractString(span,'startTimeUnixNano')) AS start_ns
              SELECT toString(trace_id) AS traceId, toString(span_id) AS spanId,
              JSONExtractString(span,'parentSpanId') AS parentSpanId,
              JSONExtractString(span,'name') AS name, JSONExtractString(span,'startTimeUnixNano') AS startTimeUnixNano,
              JSONExtractString(span,'endTimeUnixNano') AS endTimeUnixNano,
              map(${fields}) AS attributes
              FROM (SELECT trace_id, span_id, ${latestSpanSql} AS span, JSONExtractRaw(span,'attributes') AS fields
                ${visible} GROUP BY trace_id,span_id)
              WHERE JSONExtractString(fields,'agent_insight.framework')={logFramework:String}
                AND JSONExtractString(fields,'agent_insight.source')='otlp-log'
              QUALIFY name IN (${eventNames}) OR start_ns=min(start_ns) OVER () OR start_ns=max(start_ns) OVER ()
              FORMAT JSONEachRow`, {...scope, logFramework: String(logFramework)}));
          }
          let langfuseSummary;
          if (summary && benchmarkRoot && isLangfuseSpan(benchmarkRoot)) {
            // Read only visible parent links and ownership markers, never off-page message bodies.
            let hasUserSpan = false;
            if (summary.langfuse_has_query && spans.length > input.limit) {
              const links = await client.execute(`SELECT toString(span_id) AS spanId,
                  JSONExtractString(span,'parentSpanId') AS parentSpanId,
                  map('kind',if(JSONType(fields,'executionId')='String','agent',JSONExtractString(fields,'kind')),
                    'gen_ai.operation.name',JSONExtractString(fields,'gen_ai.operation.name'),
                    'langfuse.observation.type',JSONExtractString(fields,'langfuse.observation.type'),
                    'role',JSONExtractString(fields,'role'),'trace_kind',JSONExtractString(fields,'trace_kind')) AS attributes
                FROM (SELECT span_id,${latestSpanSql} AS span, JSONExtractRaw(span,'attributes') AS fields
                  ${visible} GROUP BY span_id)
                QUALIFY countIf(attributes['role']='user' OR attributes['trace_kind']='user') OVER () > 0
                FORMAT JSONEachRow`, scope);
              if (links.trim()) hasUserSpan = hasLangfuseRootUser(links.trim().split('\n').map(line => JSON.parse(line)), summary.root);
            }
            langfuseSummary = { input: summary.langfuse_has_query ? summary.input_text : null,
              output: summary.langfuse_has_answer ? summary.output_text : null, hasUserSpan };
          }
          return { spans, anchors, sessionTurns, jiuwenStructure, logStructure, benchmarkUserPrompt, langfuseSummary, count: Number(summary?.count ?? spans.length), root: summary?.root,
            agentName: summary?.agent_name, tokens: summary?.tokens ?? undefined, status: summary?.status, name: summary?.name,
            latencyMs: summary?.latency_ms ?? (summary && logTimingPolicy(summary.framework, summary.source_kind) ? null : undefined),
            timestamp: summary ? new Date(Number(summary.timestamp_ms)).toISOString() : undefined };
        },
      },
    },
    'observation.related-log-traces': {
      kind: 'analytical-query', scope: 'workspace',
      parseInput(value) {
        const { parentSessionId, excludeTraceId } = record(value);
        if (typeof parentSessionId !== 'string' || !parentSessionId || !matches(excludeTraceId, traceId)) invalidProjection();
        return { parentSessionId, excludeTraceId };
      },
      handler: {
        contract: { consistency: 'stable', binding: 'revision' },
        async run(context, input) {
          const result = await client.execute(`SELECT DISTINCT trace_id FROM observation_spans
            WHERE project_id={project:String} AND trace_id != {exclude:String}
              AND JSONExtractString(span_json,'attributes','agent_insight.framework')='deepseek-harness'
              AND JSONExtractString(span_json,'attributes','agent_insight.source')='otlp-log'
              AND JSONExtractString(span_json,'attributes','session.parent_id')={parent:String}
            ORDER BY trace_id FORMAT JSONEachRow`,
          { project: context.projectId, exclude: input.excludeTraceId, parent: input.parentSessionId });
          return result.trim().split('\n').filter(Boolean).map(line => JSON.parse(line).trace_id as string);
        },
      },
    },
  } satisfies Pick<StorageOperationRegistry<Catalog>, 'observation.project-spans' | 'observation.read-spans' | 'observation.span-page' | 'observation.related-log-traces'>;
  return createAnalyticalStore<Catalog>(registry, context => {
    if (!('projectId' in context) || context.projectId !== projectId ||
        !('workspaceId' in context) || context.workspaceId !== projectId) {
      throw new ApplicationError({ code: 'PROJECT_FORBIDDEN', category: 'forbidden',
        safeMessage: '没有该项目的访问权限。', retryable: false });
    }
  });
}
