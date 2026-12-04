import type { WorkspaceContext } from '../../foundation/common/context/call-context';
import type { ObservationService, ObservationSpan, ObservationTraceDetail } from '../../observation/interfaces/trace-service';
import { detectSecurityHit } from '../application/quality-insights/dimension-scorer';
import { traceValues } from '../application/evaluation-requests';
import type { QualityExecution, QualityInsightService, QualitySelection } from '../interfaces/quality-insight-service';

const time = 86_400_000;
const status = (score: number) => score >= 90 ? '达标' as const : score >= 60 ? '关注' as const : '异常' as const;
const isError = (span: ObservationSpan) => span.attributes.error === true ||
  span.attributes['status.code'] === 'ERROR' || span.attributes['otel.status_code'] === 'ERROR';
const avg = (numbers: readonly number[]) => numbers.length ? numbers.reduce((total, row) => total + row, 0) / numbers.length : 0;
const evidenceText = (value: unknown) => typeof value === 'string' ? value : undefined;
const positiveNumber = (value: unknown) => typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null;
const agent = (trace: { readonly agentName?: string }) => trace.agentName || 'observed-agent';

function rootOf(trace: ObservationTraceDetail) {
  return trace.spans.find(span => span.spanId === trace.rootSpanId);
}

function skillOf(trace: ObservationTraceDetail) {
  const field = rootOf(trace)?.attributes['skill.name'];
  return typeof field === 'string' ? field : undefined;
}

function numberFrom(span: ObservationSpan | undefined, keys: readonly string[]) {
  for (const key of keys) {
    const result = positiveNumber(span?.attributes[key]);
    if (result !== null) return result;
  }
  return null;
}

function executionFor(trace: ObservationTraceDetail): QualityExecution {
  const root = rootOf(trace);
  const tools = trace.spans.filter(span => /tool/i.test(String(span.attributes.kind ?? span.attributes.role ?? span.attributes['gen_ai.operation.name'] ?? '')));
  const models = trace.spans.filter(span => /(?:llm|chat|completion)/i.test(String(span.attributes.kind ?? span.attributes['gen_ai.operation.name'] ?? '')));
  const errors = tools.filter(isError).length;
  const quality_score = numberFrom(root, ['evaluation.score', 'quality.score']) ??
    (trace.status === 'success' && !errors && !trace.spans.some(isError) ? 100 : 0);
  const { input } = traceValues(trace);
  const errorsWithEvidence = trace.spans.filter(isError).map(({ attributes }) => ({
    failure_type: evidenceText(attributes['exception.type'] ?? attributes['error.type']),
    description: evidenceText(attributes['exception.message'] ?? attributes['error.message']),
  }));
  const securityHit = detectSecurityHit({ safety: root?.attributes.safety === 0 ? 0 : undefined, failures: errorsWithEvidence });
  const duration = root?.endTimeUnixNano === undefined ? null : Number(BigInt(root.endTimeUnixNano) - BigInt(root.startTimeUnixNano)) / 1_000_000;
  return {
    id: trace.traceId, traceId: trace.traceId, timestamp: trace.startedAt,
    query: typeof input === 'string' ? input : JSON.stringify(input), tool_call_count: tools.length, llm_call_count: models.length,
    tool_call_error_count: errors, securityHit, quality_score: Math.min(100, quality_score),
    tokens: numberFrom(root, ['gen_ai.usage.total_tokens', 'tokens']), latency: positiveNumber(duration),
    cost: numberFrom(root, ['gen_ai.usage.cost_usd', 'cost.usd']),
  };
}

export function createQualityInsightMock({
  listTraces, readTrace, now = Date.now,
}: {
  listTraces: ObservationService['listTraces'];
  readTrace: ObservationService['getTraceDetail'];
  now?: () => number;
}): QualityInsightService {
  async function scan(context: WorkspaceContext, search?: QualitySelection & { from: string; to: string }) {
    const page = await listTraces(context, { limit: 100, cursor: '' });
    const summaries = search ? page.items.filter(trace => agent(trace) === search.agent &&
      trace.startedAt >= search.from && trace.startedAt < search.to) : page.items;
    const details: ObservationTraceDetail[] = [];
    for (const summary of summaries) {
      const detail = await readTrace(context, summary.traceId);
      if (!search?.skill || skillOf(detail) === search.skill) details.push(detail);
    }
    return { details, truncated: Boolean(page.nextCursor) };
  }

  return {
    async options(context) {
      const { details } = await scan(context);
      const byAgent = new Map<string, number>();
      for (const item of details) byAgent.set(agent(item), (byAgent.get(agent(item)) ?? 0) + 1);
      return { agents: [...byAgent].map(([name, traceCount]) => ({ name, traceCount, platform: 'otlp' })),
        skills: [...new Set(details.flatMap(item => skillOf(item) ?? []))] };
    },
    async executions(context, query) {
      const { details } = await scan(context, query);
      const rows = details.map(executionFor).sort((a, b) => b.timestamp.localeCompare(a.timestamp) || a.id.localeCompare(b.id));
      const start = (query.page - 1) * query.pageSize;
      return { records: rows.slice(start, start + query.pageSize), total: rows.length };
    },
    async report(context, query) {
      const to = new Date(now()).toISOString();
      const days = query.window === '1d' ? 1 : query.window === '1w' ? 7 : 30;
      const from = new Date(now() - days * time).toISOString();
      const { details, truncated } = await scan(context, { ...query, from, to });
      const rows = details.map(executionFor);
      const score = avg(rows.flatMap(row => row.quality_score ?? []));
      const bad = rows.filter(row => row.quality_score !== 100 || row.tool_call_error_count > 0);
      const errorScore = rows.length ? 100 * (rows.length - bad.length) / rows.length : 0;
      const costCount = rows.filter(row => row.cost !== null).length;
      const granularity = query.window === '1d' ? 'hour' : 'day';
      const step = granularity === 'hour' ? time / 24 : time;
      const buckets = new Map<string, QualityExecution[]>();
      for (const row of rows) {
        const key = new Date(Math.floor(Date.parse(row.timestamp) / step) * step).toISOString();
        const list = buckets.get(key) ?? [];
        list.push(row);
        buckets.set(key, list);
      }
      const n = rows.length;
      return {
        composite: { score, status: status(score), capped: false }, dimensions: {
          process: { score, status: status(score), coverage: n ? 1 : 0, n },
          cost: { score: 0, status: '关注', coverage: n ? costCount / n : 0, n: costCount, signal: '缺少成本达标阈值' },
          error: { score: errorScore, status: status(errorScore), coverage: n ? 1 : 0, n },
        },
        problems: bad.length ? [{ key: 'TRACE_EXECUTION_ERRORS', desc: '执行存在错误或未获得满分', source: '错误',
          frequency: bad.length, severity: 'medium', attribution: 'Trace', exampleExecutionId: bad[0].id }] : [],
        problemCounts: { total: bad.length, error: bad.length, eval: 0, errorEvents: details.reduce((count, detail) => count + detail.spans.filter(isError).length, 0) }, trend: { granularity,
          buckets: [...buckets].sort(([left], [right]) => left.localeCompare(right)).map(([key, items]) => ({
            bucket_ts: key, n_traces: items.length, composite: avg(items.flatMap(item => item.quality_score ?? [])),
            errorCount: items.filter(item => item.quality_score !== 100 || item.tool_call_error_count > 0).length,
            lowConfidence: items.length < 5,
          })) },
        meta: { from, to, n, empty: n === 0, lowSample: n < 5, truncated },
      };
    },
  };
}
