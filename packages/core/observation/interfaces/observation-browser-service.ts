import type { WorkspaceContext } from '../../foundation/common/context/call-context';
import type { ApiError } from '../../foundation/common/errors/safe-error';
import type { Page } from '../../foundation/common/shared-interfaces/pagination';
import type { ExecutionArchiveEntry } from './execution-archive-service';
import type { ExecutionTag, ObservationTraceDetail, ObservationValue, TraceStatus } from './trace-service';
import type { VersionAnalysisQuery, VersionCompare, VersionTraces } from './observation-version-service';

export type ExecutionRejudgeState = 'queued' | 'running' | 'succeeded' | 'failed' | 'cancelled';

export interface ObservedExecution extends ExecutionArchiveEntry {
  readonly agentLabel?: string;
  readonly spanId?: string;
  readonly framework?: string;
  readonly sourceKind?: string;
  readonly traceUser?: string;
  readonly traceHost?: string;
  readonly observedIp?: string;
  readonly ownership: 'user' | 'system';
  readonly isSubagent: boolean;
  readonly traceStatus: TraceStatus | 'interrupted';
  readonly anomaly: 'normal' | 'detecting' | 'abnormal';
  readonly traceRevision?: string;
  readonly spanCount?: number;
  readonly name?: string;
  readonly tags?: readonly ExecutionTag[];
  readonly skills?: readonly string[];
  readonly agents?: readonly string[];
  readonly subagentType?: string;
  readonly subagentName?: string;
  readonly label?: string;
  readonly rejudgeJobId?: string;
  readonly rejudgeState?: ExecutionRejudgeState;
  readonly rejudgeError?: ApiError;
  readonly model?: string;
  readonly latencyMs?: number;
  readonly modelTimeMs?: number;
  readonly toolTimeMs?: number;
  readonly tokens?: number;
  readonly inputTokens?: number;
  readonly outputTokens?: number;
  readonly cost?: number;
  readonly toolCallCount?: number;
  readonly llmCalls?: number;
  readonly answerScore?: number;
  readonly skillScore?: number;
  readonly skillTriggerRate?: number;
  readonly isAnswerCorrect?: boolean;
  readonly userFeedback?: ObservationValue;
  readonly modelCalls?: readonly { name: string; durationMs?: number; inputTokens?: number; outputTokens?: number; cost?: number }[];
  readonly toolCalls?: readonly { name: string; durationMs?: number; failed: boolean }[];
  readonly faultType?: string;
  readonly faultSeverity?: string;
  readonly faultRecovered?: boolean;
}

export type ReadTraceExecutionIdentity = (context: WorkspaceContext, traceIds?: readonly string[]) => Promise<readonly {
  readonly traceId: string;
  readonly agentId: string;
  readonly agentLabel?: string;
  readonly input: string;
}[]>;

export interface TraceSearchClause {
  readonly column: string;
  readonly operator: string;
  readonly value?: string | number | boolean | string[];
}

/** Trusted server-side sets; no HTTP parameter can select or mutate them. */
export interface ObservationExecutionSetSelection { readonly keys: readonly string[]; readonly revision: string }
export interface ObservationExecutionSetIndex {
  append(context: WorkspaceContext, entries: readonly { key: string; id: string; revision: string; present: boolean }[]): Promise<void>;
}

export interface ObservedExecutionQuery {
  /** Trusted server-side selection; applied before LIMIT and aggregate counts. Not a public REST parameter. */
  readonly excludeExecutionIds?: readonly string[];
  readonly excludeExecutionSets?: ObservationExecutionSetSelection;
  readonly executionId?: string;
  readonly taskId?: string;
  readonly traceId?: string;
  readonly query?: string;
  readonly timeFrom?: number;
  readonly timeTo?: number;
  readonly tagIds?: readonly string[];
  readonly framework?: string;
  readonly agentName?: string;
  readonly agentNames?: readonly string[];
  readonly agentHarnesses?: readonly string[];
  readonly sourceKind?: string;
  readonly traceUser?: string;
  readonly traceHost?: string;
  readonly ownership?: ObservedExecution['ownership'];
  readonly scope?: 'main' | 'subagent' | 'all';
  readonly status?: ObservedExecution['traceStatus'] | ObservedExecution['status'];
  readonly anomaly?: ObservedExecution['anomaly'];
  readonly sort?: 'agent' | 'status' | 'tokens' | 'timestamp';
  readonly dir?: 'asc' | 'desc';
  readonly filters?: readonly TraceSearchClause[];
  readonly view?: 'experiment';
  readonly fields?: 'light';
  readonly model?: string;
  readonly skill?: string;
  readonly ok?: boolean;
  readonly cursor?: string;
  readonly page?: number;
  readonly limit: number;
}

export interface TraceFilterOptions {
  readonly frameworks: readonly string[];
  readonly sources: readonly string[];
  readonly agents: readonly string[];
  readonly users?: readonly string[];
  readonly hosts?: readonly string[];
}

export const traceFacetColumns = ['skill', 'subagentType', 'framework', 'sourceKind', 'agentName', 'model'] as const;
export type TraceFacetColumn = typeof traceFacetColumns[number];
export interface TraceFacetValue {
  readonly value: string;
  readonly count: number;
}

export interface TraceListStatistics {
  readonly filterOptions?: TraceFilterOptions;
  readonly total: number;
  readonly failedCount: number;
  readonly avgLatencyMs: number;
  readonly toolErrorRate: number;
}

export type ExecutionSelector =
  | { readonly executionId: string }
  | { readonly taskId: string }
  | { readonly timestamp: string; readonly framework: string; readonly query: string };

export type ExecutionPatch =
  | { readonly query: string }
  | { readonly label: string }
  | { readonly userFeedback: ObservationValue }
  | { readonly finalResult: string };

export interface ObservationDashboard {
  readonly health: {
    totalAgents: number; onlineAgents: number; todayCalls: number; yesterdayCalls: number;
    successRate1h: number | null; p95Latency: number; avgLatency?: number; todayCost: number;
  };
  readonly trend: { day: string; calls: number; success: number }[];
  readonly agents: { name: string; platform: string; status: 'running' | 'idle' | 'error'; calls: number; successRate: number; p95ms: number }[];
  readonly alerts: { id: number; level: 'error' | 'warn'; agent: string; desc: string; href: string; cta: string }[];
  readonly recent: { icon: string; text: string; time: string; href: string }[];
  readonly availablePlatforms: string[];
}

export interface ObservationTaskStatistics {
  readonly found: boolean;
  readonly task_id: string;
  readonly upload_id: string;
  readonly framework?: string;
  readonly timestamp?: string;
  readonly model?: string;
  readonly tokens?: number;
  readonly input_tokens?: number;
  readonly output_tokens?: number;
  readonly latency?: number;
  readonly tool_call_count?: number;
  readonly llm_call_count?: number;
  readonly tool_call_error_count?: number;
  readonly cost?: number;
}

export interface AgentSummary {
  id: string;
  name: string;
  platform: string;
  description?: string;
  agentType: 'main' | 'subagent';
  agentOwnership: 'system' | 'user';
  traceCount?: number;
  todayCalls: number;
  lastExecutedAt: string | null;
}

export function overviewPlatform(value: string) {
  const key = value.toLowerCase();
  if (key === 'jiuwen' || key === 'jiuwenswarm') return 'openjiuwen';
  return key === 'claudecode' ? 'claude' : key;
}

export interface AgentQuery {
  platform?: string;
  agentType?: AgentSummary['agentType'];
  agentOwnership?: AgentSummary['agentOwnership'];
  from?: string;
  to?: string;
  sort?: 'lastExecutedDesc' | 'lastExecutedAsc' | 'platformAsc' | 'nameAsc';
  cursor?: string;
}

export type FleetWindow = '1d' | '1w' | '1m';

export interface FleetMetrics {
  traces: number;
  successRate: number;
  p95Latency: number;
  activeAgents: number;
  activeModels: number;
  toolCalls: number;
  toolErrorRate: number;
  llmCalls: number;
  totalTokens: number;
  inputTokens: number;
  outputTokens: number;
  totalCost: number;
  cacheHitRate: number;
  cacheSavedUsd: number;
}

export interface FleetTrends {
  window: FleetWindow;
  granularity: 'hour' | 'day';
  currency: string;
  pricingMissingModels: string[];
  errorThreshold?: number;
  kpi: { current: FleetMetrics; previous: FleetMetrics };
  buckets: {
    ts: string;
    label: string;
    traces: number;
    success: number;
    fail: number;
    errorRate: number;
    latencyP50: number;
    latencyP95: number;
    latencyP99: number;
    totalTokens: number;
    cost: number;
    inputTokens?: number;
    outputTokens?: number;
    avgTokens?: number;
    avgCost?: number;
    modelTimeP50?: number | null;
    modelTimeP95?: number | null;
    modelTimeP99?: number | null;
    overheadP50?: number | null;
    overheadP95?: number | null;
    overheadP99?: number | null;
    concurrencyPeak?: number | null;
    concurrencyAvg?: number | null;
  }[];
}

interface CountBucket { label: string; count: number }
interface SlowRun {
  taskId: string; traceId?: string; executionId?: string; query: string; latency: number;
  avgLlmMs: number | null; ok: boolean;
}
export interface FleetBreakdowns {
  performance: { latHist: CountBucket[]; latP50: number; latP95: number; ctxHist: CountBucket[]; slowTraces: SlowRun[] };
  model: {
    callRank: { model: string; calls: number }[];
    tokenComp: { model: string; input: number; output: number }[];
    costRank: { model: string; cost: number }[];
    latRank: { model: string; calls: number; coveredN: number; avgMs: number | null; p50Ms: number | null; p95Ms: number | null; p99Ms: number | null }[];
    box: { model: string; p10: number | null; p25: number | null; p50: number | null; p75: number | null; p90: number | null }[];
    trend: { label: string; avgMs: number | null; tokPerSec: number | null }[];
    pricingMissingModels: string[];
  };
  tool: {
    trend: { label: string; calls: number; successRate: number; avgMs: number | null }[];
    rank: { tool: string; calls: number; coveredN: number; successRate: number; avgMs: number | null; p50Ms: number | null; p95Ms: number | null; p99Ms: number | null }[];
  };
  agent: {
    trend: { label: string; avgTools: number; avgModels: number; avgSteps: number | null }[];
    tokenRank: { name: string; tokens: number }[];
    callRank: { name: string; traces: number }[];
    unitTokenRank: { name: string; traces: number; avgTokens: number }[];
    skillRank: { skill: string; calls: number }[];
  };
  orchestration: {
    complexityHist: CountBucket[];
    collab: { nodes: { id: string; degree: number }[]; edges: { from: string; to: string; weight: number }[]; traceCount: number; truncated: boolean };
  };
}

export interface FleetReliability {
  filters: { platforms: string[]; agents: string[] };
  kpi: { totalTraces: number; faultTraces: number; faultRate: number; recoveredTraces: number; recoveryRate: number; unrecoveredTraces: number };
  trend: { label: string; faults: number; recovered: number }[];
  severity: CountBucket[];
  modes: { kind: string; total: number; recovered: number; unrecovered: number }[];
  agents: { name: string; platform: string; traces: number; faults: number; faultRate: number; recoveryRate: number }[];
  failureSupplement: {
    failAgents: { name: string; total: number; fail: number; errorRate: number }[];
    errTypes: { tool: CountBucket[]; judge: CountBucket[] };
  };
  recentFaultTraces: {
    taskId: string; executionId: string; traceId?: string; agent: string; platform: string;
    faultMode: string; recoveryStatus: 'recovered' | 'unrecovered'; ts: string;
  }[];
}

export interface FleetAgent {
  name: string;
  found: boolean;
  currency: string;
  stats: { traces: number; successRate: number; totalTokens: number; p95Latency: number; cost: number; toolCalls: number; toolErrorRate: number; llmCalls: number };
  trend: { label: string; calls: number; tokens: number; latencyP95: number; cost: number; avgTools: number | null; avgModels: number | null; avgSteps: number | null }[];
  topModels: { model: string; calls: number; tokens: number }[];
  toolMix: { tool: string; calls: number; errN: number }[];
  errTypes: { tool: CountBucket[]; judge: CountBucket[] };
  slowTraces: SlowRun[];
}

export interface ObservationBrowserService {
  readonly executionSets?: ObservationExecutionSetIndex;
  compareVersions(context: WorkspaceContext, query: VersionAnalysisQuery): Promise<VersionCompare>;
  listVersionTraces(context: WorkspaceContext, tagId: string, query: VersionAnalysisQuery, limit: number): Promise<VersionTraces>;
  getTraceListStatistics(context: WorkspaceContext, query: ObservedExecutionQuery, includeFilterOptions?: boolean): Promise<TraceListStatistics>;
  listTraceFacetValues(context: WorkspaceContext, query: ObservedExecutionQuery, column: TraceFacetColumn): Promise<readonly TraceFacetValue[]>;
  listExecutions(context: WorkspaceContext, query: ObservedExecutionQuery): Promise<Page<ObservedExecution>>;
  updateExecution(context: WorkspaceContext, selector: ExecutionSelector, patch: ExecutionPatch): Promise<ObservedExecution>;
  deleteExecutions(context: WorkspaceContext, selector: ExecutionSelector): Promise<number>;
  listAgents(context: WorkspaceContext, query: AgentQuery): Promise<Page<AgentSummary>>;
  deleteAgent(context: WorkspaceContext, id: string): Promise<number>;
  getDashboard(context: WorkspaceContext, input: { readonly platform?: string; readonly agentOwnership?: 'all' | 'system' | 'user' }): Promise<ObservationDashboard>;
  getFleetTrends(context: WorkspaceContext, window: FleetWindow): Promise<FleetTrends>;
  getFleetBreakdowns(context: WorkspaceContext, window: FleetWindow): Promise<FleetBreakdowns>;
  getFleetReliability(context: WorkspaceContext, window: FleetWindow, filter: { readonly platform?: string; readonly agent?: string }): Promise<FleetReliability>;
  getFleetAgent(context: WorkspaceContext, window: FleetWindow, name: string): Promise<FleetAgent>;
  getTaskStats(context: WorkspaceContext, taskId: string, framework?: string): Promise<ObservationTaskStatistics>;
}


export interface ObservationExecutionProjection {
  identify(executionId: string): { readonly traceId: string; readonly spanId?: string } | undefined;
  summarize(trace: ObservationTraceDetail): readonly ObservedExecution[];
}
