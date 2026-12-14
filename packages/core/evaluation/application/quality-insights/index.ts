import type { WorkspaceContext } from '../../../foundation/common/context/call-context';
import type { ObservedExecution } from '../../../observation/interfaces/observation-browser-service';
import type { ObservationSpan, ObservationTraceDetail } from '../../../observation/interfaces/trace-service';
import type { QualityDimension, QualityErrorNode, QualityInsightService, QualitySelection } from '../../interfaces/quality-insight-service';
import type { TrajectoryResult } from '../../interfaces/trajectory-evaluation-service';
import { requestError } from '../../validation/evaluation-request-input';
import { DEFAULT_POLICY, MAX_TRACES } from './config';
import { detectSecurityHit, scoreDimensions } from './dimension-scorer';
import { summarizeQualityProblems } from './problem-summary';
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
type Failure = NonNullable<TraceLite['failures']>[number];
const DAY = 86_400_000;
const empty: QualityDimension = { score: 0, status: '异常', coverage: 0, n: 0 };
const number = (input: unknown) => typeof input === 'number' && Number.isFinite(input) ? input : undefined;
const text = (input: unknown) => typeof input === 'string' && input.trim() ? input : undefined;
const isFailure = (status: string) => ['failed', 'interrupted', 'timed_out'].includes(status);

const errorNodes = new Map<string, QualityErrorNode>([
  ['tool', 'tool'], ['tool_call', 'tool'], ['execute_tool', 'tool'],
  ['model', 'model'], ['llm', 'model'], ['chat', 'model'], ['completion', 'model'], ['generate_content', 'model'],
  ['skill', 'skill'], ['execute_skill', 'skill'], ['plan', 'planning'], ['planning', 'planning'],
  ['agent', 'planning'], ['invoke_agent', 'planning'], ['execute_agent', 'planning'], ['retrieval', 'retrieval'],
  ['system', 'system'], ['user', 'input'],
]);

function projectFailure(span: ObservationSpan): Failure[] {
  const a = span.attributes;
  if (a['otel.status_code'] !== 'ERROR' && a.error !== true && a.status !== 'error' && !text(a['exception.type'])) return [];
  const node = errorNodes.get(text(a['gen_ai.operation.name']) ?? '') ?? errorNodes.get(text(a.kind) ?? '') ?? 'other';
  const named = node === 'tool' ? text(a['gen_ai.tool.name']) ?? text(a.toolName) :
    node === 'model' ? text(a['gen_ai.request.model']) ?? text(a.model) :
    node === 'skill' ? text(a['skill.name']) ?? text(a.skillName) : undefined;
  const object = (named ?? span.name).trim().replace(/\s+/g, ' ').slice(0, 48);
  return [{ node, object: object || undefined, failure_type: text(a['exception.type']) ?? text(a['error.type']),
    description: text(a['exception.message']) ?? text(a['error.message']) }];
}

function project(trace: ObservationTraceDetail, row: ObservedExecution | undefined): Execution | undefined {
  if (!row || !row.agentName) return;
  const root = trace.spans.find(span => span.spanId === row.spanId);
  const attrs = root?.attributes;
  const explicit = number(attrs?.['quality.score'] ?? attrs?.['evaluation.score']);
  const safety = attrs?.safety === 0 ? 0 : attrs?.safety === 1 ? 1 : undefined;
  const failures = trace.spans.flatMap(projectFailure);
  if (isFailure(row.traceStatus) && !failures.length) failures.push({ failure_type: row.traceStatus, node: 'other' });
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
        if (filter && (trace.startedAt < filter.from || trace.startedAt >= filter.to)) continue;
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
          tool_call_error_count: row.toolCallErrorCount ?? 0, securityHit: detectSecurityHit(trace),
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
        problems: [], errorNodeDistribution: [], problemCounts: { total: 0, error: 0, eval: 0, errorEvents: 0 },
        trend: { granularity: filter.window === '1d' ? 'hour' : 'day', buckets: [] }, meta };
      const evaluations = await readTrajectory(context, items.map(({ row }) => row.traceId!));
      const inputs = items.map(item => {
        const evaluation = evaluations.get(item.row.traceId!);
        item.trace.trajectory = getTrajectory(evaluation);
        return { trace: item.trace, resultScore: evaluation?.resultEvaluationScore };
      });
      const { problemCounts, problems, errorNodeDistribution, errorTraceCount } = summarizeQualityProblems(inputs);
      const traces = items.map(item => item.trace);
      const scores = scoreDimensions(traces, DEFAULT_POLICY, {
        errorTraceCount, errorEventCount: problemCounts.errorEvents, clusterCount: problemCounts.error,
      });
      const trend = bucketTrends({ traces, window: filter.window, from, to, policy: DEFAULT_POLICY });
      return { ...scores, problems, errorNodeDistribution, problemCounts,
        trend: { ...trend, buckets: trend.buckets.map(bucket => ({ ...bucket, lowConfidence: bucket.lowConfidence ?? false })) }, meta };
    },
  };
}
