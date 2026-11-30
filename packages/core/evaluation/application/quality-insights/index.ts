import type { WorkspaceContext } from '../../../foundation/common/context/call-context';
import type { ObservedExecution } from '../../../observation/observation-browser-service';
import type { ObservationTraceDetail } from '../../../observation/trace-service';
import type { QualityDimension, QualityInsightService, QualityReport, QualitySelection } from '../../quality-insight-service';
import type { TrajectoryResult } from '../../trajectory-evaluation-service';
import { requestError } from '../../evaluation-request-input';
import { DEFAULT_POLICY, MAX_TRACES, MAX_PROBLEM_ITEMS } from './config';
import { scoreDimensions } from './dimension-scorer';
import { bucketTrends } from './trend-bucketer';
import type { TraceLite, TrajectoryLite } from './types';

interface Reader {
  listTraceDetails(context: WorkspaceContext, page: { cursor: string; limit: number; ownReceiptsOnly: boolean }):
    Promise<{ items: readonly ObservationTraceDetail[]; nextCursor?: string }>;
  projectExecution(trace: ObservationTraceDetail): ObservedExecution | undefined;
  readTrajectory(context: WorkspaceContext, traceIds: readonly string[]): Promise<ReadonlyMap<string, TrajectoryResult>>;
  now?: () => number;
}

type Execution = { row: ObservedExecution; trace: TraceLite; measuredScore: number | null };
type Filter = QualitySelection & { from: string; to: string };
type Problem = QualityReport['problems'][number];
type Failure = NonNullable<TraceLite['failures']>[number];
const DAY = 86_400_000;
const empty: QualityDimension = { score: 0, status: '异常', coverage: 0, n: 0 };
const number = (input: unknown) => typeof input === 'number' && Number.isFinite(input) ? input : undefined;
const text = (input: unknown) => typeof input === 'string' && input.trim() ? input : undefined;
const isFailure = (status: string) => ['failed', 'interrupted', 'timed_out'].includes(status);

function project(trace: ObservationTraceDetail, row: ObservedExecution | undefined): Execution | undefined {
  if (!row || !row.agentName) return;
  const root = trace.spans.find(span => span.spanId === row.spanId);
  const attrs = root?.attributes;
  const explicit = number(attrs?.['quality.score'] ?? attrs?.['evaluation.score']);
  const safety = attrs?.safety === 0 ? 0 : attrs?.safety === 1 ? 1 : undefined;
  const failures: Failure[] = trace.spans.flatMap(span => {
    const a = span.attributes;
    if (a['otel.status_code'] !== 'ERROR' && a.error !== true && a.status !== 'error' && !text(a['exception.type'])) return [];
    return [{ failure_type: text(a['exception.type']) ?? text(a['error.type']),
      description: text(a['exception.message']) ?? text(a['error.message']) }];
  });
  if (isFailure(row.traceStatus) && !failures.length) failures.push({ failure_type: row.traceStatus });
  const toolCallCount = row.toolCallCount;
  const llmCallCount = row.llmCalls;
  const stepCount = (toolCallCount ?? 0) + (llmCallCount ?? 0);
  return {
    row, measuredScore: explicit !== undefined && explicit >= 0 && explicit <= 100 ? explicit : null,
    trace: {
      executionId: row.executionId, taskId: row.taskId, ts: row.timestamp, agentName: row.agentName, framework: row.framework,
      query: row.input, toolCallCount, llmCallCount, toolCallErrorCount: row.toolCallErrorCount, failures,
      stepCount: stepCount || undefined, tokens: row.tokens, latency: row.latencyMs, cost: row.cost, safety,
      skillTriggerRate: number(attrs?.skillTriggerRate), invokedSkills: row.skills?.map(name => ({ name, version: null })),
    },
  };
}

function getTrajectory(result?: TrajectoryResult): TrajectoryLite | undefined {
  const dims = result?.dimensionScores;
  const score = number(result?.trajectoryScore);
  if (score === undefined || !dims || number(dims.toolChoice) === undefined || number(dims.redundancy) === undefined) return;
  return { score, dims: { toolChoice: dims.toolChoice, redundancy: dims.redundancy,
    completeness: number(dims.completeness), attribution: number(dims.attribution) } };
}

export function createNativeQualityInsights({ listTraceDetails, projectExecution, readTrajectory, now = Date.now }: Reader): QualityInsightService {
  async function scan(context: WorkspaceContext, filter?: Filter) {
    let cursor = '';
    let scanned = 0;
    let truncated = false;
    const items: Execution[] = [];
    while (scanned < MAX_TRACES) {
      const page = await listTraceDetails(context, { limit: Math.min(MAX_TRACES - scanned, 25), cursor, ownReceiptsOnly: true });
      scanned += page.items.length;
      for (const trace of page.items) {
        if (filter && (trace.startedAt < filter.from || trace.startedAt > filter.to)) continue;
        const execution = project(trace, projectExecution(trace));
        if (!execution || (filter && execution.row.agentName !== filter.agent)) continue;
        if (filter?.skill && !execution.row.skills?.includes(filter.skill)) continue;
        items.push(execution);
      }
      if (!page.nextCursor) break;
      if (page.nextCursor === cursor) throw new Error('Trace pagination did not advance');
      cursor = page.nextCursor;
      truncated = scanned >= MAX_TRACES;
    }
    return { items, truncated };
  }

  return {
    async options(context) {
      const { items, truncated } = await scan(context);
      if (truncated) throw requestError('QUALITY_TRACE_LIMIT', 'payload-too-large', '项目归档 Trace 超出当前质量分析扫描上限。');
      const agents = new Map<string, { name: string; platform: string; traceCount: number }>();
      const skills = new Set<string>();
      for (const { row } of items) {
        const name = row.agentName!;
        const agent = agents.get(name) ?? { name, platform: row.platform ?? 'otlp', traceCount: 0 };
        if (agent.platform !== (row.platform ?? 'otlp')) agent.platform = 'multiple';
        agent.traceCount++;
        agents.set(name, agent);
        row.skills?.forEach(skill => skills.add(skill));
      }
      return { agents: [...agents.values()].sort((a, b) => b.traceCount - a.traceCount || a.name.localeCompare(b.name)),
        skills: [...skills].sort() };
    },
    async executions(context, filter) {
      const { items, truncated } = await scan(context, filter);
      if (truncated) throw requestError('QUALITY_TRACE_LIMIT', 'payload-too-large', '项目归档 Trace 超出当前质量分析扫描上限。');
      items.sort((a, b) => b.row.timestamp.localeCompare(a.row.timestamp) || a.row.executionId.localeCompare(b.row.executionId));
      const start = (filter.page - 1) * filter.pageSize;
      return { total: items.length, records: items.slice(start, start + filter.pageSize).map(({ row, measuredScore, trace }) => {
        const scored = scoreDimensions([trace], DEFAULT_POLICY, {
          errorTraceCount: trace.failures?.length ? 1 : 0, errorEventCount: trace.failures?.length ?? 0, clusterCount: 0,
        });
        return {
          id: row.executionId, traceId: row.traceId!, timestamp: row.timestamp, query: row.input ?? null,
          tool_call_count: row.toolCallCount ?? 0, llm_call_count: row.llmCalls ?? 0,
          tool_call_error_count: row.toolCallErrorCount ?? 0,
          quality_score: measuredScore ?? (scored.composite.p0 === null ? null : scored.composite.score),
          tokens: row.tokens ?? null, latency: row.latencyMs ?? null, cost: row.cost ?? null,
        };
      }) };
    },
    async report(context, filter) {
      const to = new Date(now());
      const days = filter.window === '1d' ? 1 : filter.window === '1w' ? 7 : 30;
      const from = new Date(to.getTime() - DAY * days);
      const range = { from: from.toISOString(), to: to.toISOString() };
      const { items, truncated } = await scan(context, { ...filter, ...range });
      const count = items.length;
      const meta = { ...range, n: count, empty: count === 0, lowSample: count < DEFAULT_POLICY.thetaSample, truncated };
      if (!count) return { composite: { ...empty, capped: false }, dimensions: { process: empty, cost: empty, error: empty },
        problems: [], problemCounts: { total: 0, error: 0, eval: 0 },
        trend: { granularity: filter.window === '1d' ? 'hour' : 'day', buckets: [] }, meta };
      const evaluations = await readTrajectory(context, items.map(({ row }) => row.traceId!));
      const groups = new Map<string, Problem>();
      const add = (problem: Problem) => {
        const prior = groups.get(problem.key);
        groups.set(problem.key, { ...problem, frequency: 1 + (prior?.frequency ?? 0) });
      };
      let errorTraceCount = 0;
      let errorEventCount = 0;
      for (const item of items) {
        const failures = item.trace.failures ?? [];
        if (failures.length) errorTraceCount++;
        errorEventCount += failures.length;
        const types = new Set(failures.map(failure => failure.failure_type ?? 'execution_error'));
        for (const type of types) add({ key: 'TRACE_ERROR:' + type.slice(0, 80), desc: type.slice(0, 80),
          source: '错误', frequency: 1, severity: 'medium', attribution: 'Trace' });
        const evaluation = evaluations.get(item.row.traceId!);
        item.trace.trajectory = getTrajectory(evaluation);
        if (typeof evaluation?.resultEvaluationScore === 'number' && evaluation.resultEvaluationScore < 0.6) {
          add({ key: 'LOW_RESULT_EVALUATION', desc: '任务完成度低于 60%', source: '评测', frequency: 1, severity: 'medium', attribution: '结果评测' });
        }
        if (item.trace.trajectory && item.trace.trajectory.score < 0.6) {
          add({ key: 'LOW_TRAJECTORY_EVALUATION', desc: '轨迹评分低于 60%', source: '评测', frequency: 1, severity: 'medium', attribution: '轨迹评测' });
        }
      }
      const problemCounts = { total: groups.size, error: [...groups.values()].filter(p => p.source === '错误').length, eval: 0 };
      problemCounts.eval = problemCounts.total - problemCounts.error;
      const traces = items.map(item => item.trace);
      const scores = scoreDimensions(traces, DEFAULT_POLICY, { errorTraceCount, errorEventCount, clusterCount: problemCounts.error });
      const trend = bucketTrends({ traces, window: filter.window, from, to, policy: DEFAULT_POLICY });
      return { ...scores, problems: [...groups.values()].sort((a, b) => b.frequency - a.frequency || a.key.localeCompare(b.key))
        .slice(0, MAX_PROBLEM_ITEMS), problemCounts,
        trend: { ...trend, buckets: trend.buckets.map(bucket => ({ ...bucket, lowConfidence: bucket.lowConfidence ?? false })) }, meta };
    },
  };
}
