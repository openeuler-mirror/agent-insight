/**
 * Defines the contracts of the observation browser: execution lists, agents, dashboard, fleet analytics, and execution edits.
 *
 * @packageDocumentation
 */
import type { WorkspaceContext } from '../../foundation/common/context/call-context';
import type { ApiError } from '../../foundation/common/errors/safe-error';
import type { Page } from '../../foundation/common/shared-interfaces/pagination';
import type { ExecutionArchiveEntry } from './execution-archive-service';
import type { ExecutionTag, ObservationTraceDetail, ObservationValue, TraceStatus } from './trace-service';
import type { VersionAnalysisQuery, VersionCompare, VersionTraces } from './observation-version-service';

/**
 * State of a re-judge job that re-scores an execution.
 *
 * @remarks
 * `queued` and `running` are transient; `succeeded` turns the scoring status into `passed` or `failed`, while `failed` and `cancelled` leave it `unscored`.
 */
export type ExecutionRejudgeState = 'queued' | 'running' | 'succeeded' | 'failed' | 'cancelled';

/**
 * One recorded execution as the observation browser shows it.
 *
 * @remarks
 * With `fields` set to `light`, `output` and `userFeedback` are left out; `modelCalls` and `toolCalls` are never part of a listed row.
 */
export interface ObservedExecution extends ExecutionArchiveEntry {
  /** Label of the agent that an evaluation experiment selected; present only for its Traces. */
  readonly agentLabel?: string;
  /** Span id of the sub-agent execution; absent for a main execution. */
  readonly spanId?: string;
  /** Framework that reported the execution. */
  readonly framework?: string;
  /** Intake source of the execution, such as `otlp`, `import`, or `framework_upload`. */
  readonly sourceKind?: string;
  /** User that the Trace belongs to. */
  readonly traceUser?: string;
  /** Host that reported the Trace. */
  readonly traceHost?: string;
  /** Public IP from which the Trace was received. */
  readonly observedIp?: string;
  /** `system` for platform-owned executions; `user` otherwise. */
  readonly ownership: 'user' | 'system';
  /** `true` for the execution of a sub-agent. */
  readonly isSubagent: boolean;
  /** Lifecycle state of the Trace. */
  readonly traceStatus: TraceStatus | 'interrupted';
  /** `abnormal` once a fault was detected, `detecting` while detection is running, and `normal` otherwise. */
  readonly anomaly: 'normal' | 'detecting' | 'abnormal';
  /** Revision of the Trace as 64 hexadecimal characters. */
  readonly traceRevision?: string;
  /** Number of spans that belong to the execution. */
  readonly spanCount?: number;
  /** Name of the root span of the execution. */
  readonly name?: string;
  /** Tags bound to the execution; empty when none is bound. */
  readonly tags?: readonly ExecutionTag[];
  /** Distinct Skills that the execution loaded. */
  readonly skills?: readonly string[];
  /** Names of the root agent and of its sub-agents. */
  readonly agents?: readonly string[];
  /** Type of the sub-agent. */
  readonly subagentType?: string;
  /** Name of the sub-agent. */
  readonly subagentName?: string;
  /** Label of the execution. */
  readonly label?: string;
  /** Id of the re-judge job; present when a final result was saved. */
  readonly rejudgeJobId?: string;
  /** State of the re-judge job. */
  readonly rejudgeState?: ExecutionRejudgeState;
  /** Error of a failed re-judge job. */
  readonly rejudgeError?: ApiError;
  /** Model that answered the execution; absent when several models were called. */
  readonly model?: string;
  /** Duration in milliseconds. */
  readonly latencyMs?: number;
  /** Time spent in model calls in milliseconds. */
  readonly modelTimeMs?: number;
  /** Time spent in tool calls in milliseconds. */
  readonly toolTimeMs?: number;
  /** Total number of tokens. */
  readonly tokens?: number;
  /** Tokens of the model input. */
  readonly inputTokens?: number;
  /** Tokens of the model output. */
  readonly outputTokens?: number;
  /** Reported cost of the execution. */
  readonly cost?: number;
  /** Number of tool calls. */
  readonly toolCallCount?: number;
  /** Number of model calls. */
  readonly llmCalls?: number;
  /** Answer score between 0 and 1; absent when not scored. */
  readonly answerScore?: number;
  /** Reported Skill score. */
  readonly skillScore?: number;
  /** Not produced at present. */
  readonly skillTriggerRate?: number;
  /** `true` when the answer score is at least 0.8; absent when not scored. */
  readonly isAnswerCorrect?: boolean;
  /** Feedback stored for the execution; any JSON value. */
  readonly userFeedback?: ObservationValue;
  /** Model calls of the execution. */
  readonly modelCalls?: readonly {
    /** Model name. */
    name: string;
    /** Duration in milliseconds; absent while the call is still running. */
    durationMs?: number;
    /** Tokens of the model input. */
    inputTokens?: number;
    /** Tokens of the model output. */
    outputTokens?: number;
    /** Reported cost of the call. */
    cost?: number;
  }[];
  /** Tool calls of the execution. */
  readonly toolCalls?: readonly {
    /** Tool name. */
    name: string;
    /** Duration in milliseconds; absent while the call is still running. */
    durationMs?: number;
    /** `true` when the call ended with an error. */
    failed: boolean;
  }[];
  /** Type of the fault found in the RAS events of the task. */
  readonly faultType?: string;
  /** Highest severity among the RAS anomalies of the task. */
  readonly faultSeverity?: string;
  /** `true` or `false` as reported by the RAS events; absent while recovery is undecided. */
  readonly faultRecovered?: boolean;
}

/**
 * Reads the agent identity that an evaluation experiment gave to its Traces.
 *
 * @param context - call context; carries the caller identity, the project scope, and an optional abort signal
 * @param traceIds - Trace ids to resolve; every known Trace when absent
 * @returns one entry per Trace with a unique agent id and input; Traces with conflicting identities are left out
 */
export type ReadTraceExecutionIdentity = (context: WorkspaceContext, traceIds?: readonly string[]) => Promise<readonly {
  /** Trace that the identity belongs to. */
  readonly traceId: string;
  /** Agent that the experiment selected. */
  readonly agentId: string;
  /** Display label of the agent. */
  readonly agentLabel?: string;
  /** Input of the test case that the Trace belongs to. */
  readonly input: string;
}[]>;

/**
 * One filter clause of an execution search.
 */
export interface TraceSearchClause {
  /** Column to filter, such as `agentName`, `tokens`, or `timestamp`. */
  readonly column: string;
  /** Operator that fits the column type, such as `=`, `contains`, `>`, `any of`, or `is null`. */
  readonly operator: string;
  /** Value to compare with; absent for the `is null` and `is not null` operators. */
  readonly value?: string | number | boolean | string[];
}

/** Trusted server-side sets; no HTTP parameter can select or mutate them. */
export interface ObservationExecutionSetSelection {
  /** Keys of the execution sets to exclude. */
  readonly keys: readonly string[];
  /** Revision up to which the set entries are read; digits only. */
  readonly revision: string;
}

/**
 * Index of caller-managed execution sets.
 */
export interface ObservationExecutionSetIndex {
  /**
   * Appends entries to the indexed execution sets.
   *
   * @param context - call context; carries the caller identity, the project and workspace scope, and an optional abort signal
   * @param entries - set key, execution id, revision, and whether the execution is still present; at most 256 entries
   * @returns a promise that resolves once the entries are indexed
   * @throws {ApplicationError} OBSERVATION_FILTER_INVALID - more than 256 entries are given, or a revision is not a number
   * @throws {ApplicationError} TRACE_ANALYTICAL_UNAVAILABLE - the entries could not be written; retryable
   */
  append(context: WorkspaceContext, entries: readonly { key: string; id: string; revision: string; present: boolean }[]): Promise<void>;
}

/**
 * Filters, ordering, and paging of an execution list.
 */
export interface ObservedExecutionQuery {
  /** Trusted server-side selection; applied before LIMIT and aggregate counts. Not a public REST parameter. */
  readonly excludeExecutionIds?: readonly string[];
  /** Trusted server-side execution sets to exclude; applied before LIMIT and aggregate counts. */
  readonly excludeExecutionSets?: ObservationExecutionSetSelection;
  /** Exact match on the execution id. */
  readonly executionId?: string;
  /** Exact match on the task id. */
  readonly taskId?: string;
  /** Exact match on the Trace id. */
  readonly traceId?: string;
  /** Case-insensitive substring matched against input, output, task id, execution id, and Trace id. */
  readonly query?: string;
  /** Start of the time range in Unix milliseconds; inclusive. */
  readonly timeFrom?: number;
  /** End of the time range in Unix milliseconds; exclusive. */
  readonly timeTo?: number;
  /** Tags that the execution must be bound to. */
  readonly tagIds?: readonly string[];
  /** Exact match on the framework or platform name. */
  readonly framework?: string;
  /** Exact match on the agent name. */
  readonly agentName?: string;
  /** Agent names that match. */
  readonly agentNames?: readonly string[];
  /** Harness names that match; the framework name, or the platform when there is none. */
  readonly agentHarnesses?: readonly string[];
  /** Exact match on the intake source kind. */
  readonly sourceKind?: string;
  /** Exact match on the Trace user. */
  readonly traceUser?: string;
  /** Exact match on the Trace host. */
  readonly traceHost?: string;
  /** Exact match on the ownership. */
  readonly ownership?: ObservedExecution['ownership'];
  /** `main` for main executions, `subagent` for sub-agent executions, and `all` for both. */
  readonly scope?: 'main' | 'subagent' | 'all';
  /** Matches the Trace status or the scoring status of an execution. */
  readonly status?: ObservedExecution['traceStatus'] | ObservedExecution['status'];
  /** Exact match on the anomaly state. */
  readonly anomaly?: ObservedExecution['anomaly'];
  /** Sort key; the start time is used when absent. */
  readonly sort?: 'agent' | 'status' | 'tokens' | 'timestamp';
  /** `asc` for ascending order; descending otherwise. */
  readonly dir?: 'asc' | 'desc';
  /** Filter clauses that every execution must satisfy. */
  readonly filters?: readonly TraceSearchClause[];
  /** `experiment` leaves out sub-agent executions and evaluator runs. */
  readonly view?: 'experiment';
  /** `light` leaves out `output` and `userFeedback`. */
  readonly fields?: 'light';
  /** Exact match on the model name. */
  readonly model?: string;
  /** Skill that the execution must have loaded. */
  readonly skill?: string;
  /** `true` for executions whose Trace succeeded; `false` for the others. */
  readonly ok?: boolean;
  /** Cursor of the previous page; cannot be combined with `page`. */
  readonly cursor?: string;
  /** Number of the page, starting at 1; cannot be combined with `cursor`. */
  readonly page?: number;
  /** Maximum number of executions; the REST entry accepts an integer from 1 to 200 and defaults to 50. */
  readonly limit: number;
}

/**
 * Distinct values that a filter of the execution list can offer.
 */
export interface TraceFilterOptions {
  /** Distinct framework or platform names; at most 200. */
  readonly frameworks: readonly string[];
  /** Distinct intake source kinds. */
  readonly sources: readonly string[];
  /** Distinct agent names. */
  readonly agents: readonly string[];
  /** Distinct Trace users; removed from the response for callers without access to every Trace. */
  readonly users?: readonly string[];
  /** Distinct Trace hosts; present only when at least one execution reports a host. */
  readonly hosts?: readonly string[];
}

/** Columns that `listTraceFacetValues` accepts. */
export const traceFacetColumns = ['skill', 'subagentType', 'framework', 'sourceKind', 'agentName', 'model'] as const;
/** Column of a facet value listing. */
export type TraceFacetColumn = typeof traceFacetColumns[number];

/**
 * One distinct value of a facet column.
 */
export interface TraceFacetValue {
  /** Distinct value of the column. */
  readonly value: string;
  /** Number of executions with this value. */
  readonly count: number;
}

/**
 * Counts over the executions that match a query.
 */
export interface TraceListStatistics {
  /** Distinct filter values; present only when requested. */
  readonly filterOptions?: TraceFilterOptions;
  /** Number of matching executions. */
  readonly total: number;
  /** Number of matching executions whose Trace status is `failed`. */
  readonly failedCount: number;
  /** Mean latency of the matching executions in milliseconds. */
  readonly avgLatencyMs: number;
  /** Share of tool calls that failed, in percent and rounded to one decimal. */
  readonly toolErrorRate: number;
}

/**
 * Selects the executions that an update or a deletion applies to.
 *
 * @remarks
 * `executionId` selects one execution; `taskId` selects every execution of a task; `timestamp`, `framework`, and `query` select the executions with exactly these values.
 */
export type ExecutionSelector =
  | { readonly executionId: string }
  | { readonly taskId: string }
  | { readonly timestamp: string; readonly framework: string; readonly query: string };

/**
 * Fields of an execution that can be changed.
 *
 * @remarks
 * `query` replaces the input, `label` sets the label, `userFeedback` stores arbitrary feedback, and `finalResult` sets the final output and starts a re-judge.
 */
export type ExecutionPatch =
  | { readonly query: string }
  | { readonly label: string }
  | { readonly userFeedback: ObservationValue }
  | { readonly finalResult: string };

/**
 * Overview figures of the observed executions.
 */
export interface ObservationDashboard {
  /** Health figures of the observed executions. */
  readonly health: {
    /** Distinct agents with executions in the observed range. */
    totalAgents: number;
    /** Agents with an execution in the last hour. */
    onlineAgents: number;
    /** Executions since the start of the current UTC day. */
    todayCalls: number;
    /** Executions of the previous UTC day. */
    yesterdayCalls: number;
    /** Success rate of the last hour in percent; `null` when there was no execution. */
    successRate1h: number | null;
    /** 95th percentile of today's latency in milliseconds. */
    p95Latency: number;
    /** Mean of today's latency in milliseconds. */
    avgLatency?: number;
    /** Sum of today's reported cost. */
    todayCost: number;
  };
  /** Daily calls of the last seven days. */
  readonly trend: {
    /** Day as `YYYY-MM-DD` in UTC. */
    day: string;
    /** Executions of the day. */
    calls: number;
    /** Executions of the day whose Trace succeeded. */
    success: number;
  }[];
  /** Agents with executions in the observed range. */
  readonly agents: {
    /** Agent name. */
    name: string;
    /** Platform of the latest execution. */
    platform: string;
    /** `running`, `idle`, or `error`. */
    status: 'running' | 'idle' | 'error';
    /** Executions of the agent. */
    calls: number;
    /** Success rate of the agent in percent. */
    successRate: number;
    /** 95th percentile latency of the agent in milliseconds. */
    p95ms: number;
  }[];
  /** Latest failed executions. */
  readonly alerts: {
    /** Position of the alert in the list. */
    id: number;
    /** `error`; `warn` is not produced at present. */
    level: 'error' | 'warn';
    /** Agent that failed. */
    agent: string;
    /** Description of the alert. */
    desc: string;
    /** Path to the related page. */
    href: string;
    /** Label of the link. */
    cta: string;
  }[];
  /** Latest executions. */
  readonly recent: {
    /** Marker of the outcome. */
    icon: string;
    /** Input or execution id of the execution. */
    text: string;
    /** Start time of the execution as an ISO 8601 string. */
    time: string;
    /** Path to the related page. */
    href: string;
  }[];
  /** Distinct platforms seen in the observed range. */
  readonly availablePlatforms: string[];
}

/**
 * Statistics of one task.
 */
export interface ObservationTaskStatistics {
  /** `false` when no execution has this task id. */
  readonly found: boolean;
  /** Task id that was asked for. */
  readonly task_id: string;
  /** Execution id; equals `task_id` when nothing was found. */
  readonly upload_id: string;
  /** Framework that reported the execution. */
  readonly framework?: string;
  /** Start time of the execution as an ISO 8601 string. */
  readonly timestamp?: string;
  /** Model that answered the execution. */
  readonly model?: string;
  /** Total number of tokens. */
  readonly tokens?: number;
  /** Tokens of the model input. */
  readonly input_tokens?: number;
  /** Tokens of the model output. */
  readonly output_tokens?: number;
  /** Duration in milliseconds. */
  readonly latency?: number;
  /** Number of tool calls. */
  readonly tool_call_count?: number;
  /** Number of model calls. */
  readonly llm_call_count?: number;
  /** Number of tool calls that ended with an error. */
  readonly tool_call_error_count?: number;
  /** Reported cost of the execution. */
  readonly cost?: number;
}

/**
 * One agent as listed by the observation browser.
 */
export interface AgentSummary {
  /** Opaque id that encodes agent name, platform, ownership, and type. */
  id: string;
  /** Agent name. */
  name: string;
  /** Platform of the latest execution; `unknown` when none was reported. */
  platform: string;
  /** Not produced at present. */
  description?: string;
  /** `main` for a root agent, and `subagent` for a sub-agent. */
  agentType: 'main' | 'subagent';
  /** `user` or `system`. */
  agentOwnership: 'system' | 'user';
  /** Number of Traces of the agent. */
  traceCount?: number;
  /** Executions since the start of the current UTC day. */
  todayCalls: number;
  /** Start time of the latest execution as an ISO 8601 string. */
  lastExecutedAt: string | null;
}

/**
 * Normalizes a platform name for grouping.
 *
 * @param value - platform name as it was reported
 * @returns `openjiuwen` for the Jiuwen variants, `claude` for `claudecode`, and the lowercased name otherwise
 */
export function overviewPlatform(value: string) {
  const key = value.toLowerCase();
  if (key === 'jiuwen' || key === 'jiuwenswarm') return 'openjiuwen';
  return key === 'claudecode' ? 'claude' : key;
}

/**
 * Filters, ordering, and paging of the agent list.
 */
export interface AgentQuery {
  /** Platform name; compared after normalization by `overviewPlatform`. */
  platform?: string;
  /** Agent type to list. */
  agentType?: AgentSummary['agentType'];
  /** Ownership to list. */
  agentOwnership?: AgentSummary['agentOwnership'];
  /** Start of the time range as a parseable date string; inclusive. */
  from?: string;
  /** End of the time range as a parseable date string; exclusive. */
  to?: string;
  /** `lastExecutedDesc` is used when absent; the other values select the order by name, by platform, or by ascending last execution. */
  sort?: 'lastExecutedDesc' | 'lastExecutedAsc' | 'platformAsc' | 'nameAsc';
  /** Cursor of the previous page. */
  cursor?: string;
}

/**
 * Time window of the fleet analytics.
 *
 * @remarks
 * `1d` is 24 hours, `1w` is 7 days, and `1m` is 30 days.
 */
export type FleetWindow = '1d' | '1w' | '1m';

/**
 * Key figures of a set of executions.
 */
export interface FleetMetrics {
  /** Number of executions. */
  traces: number;
  /** Share of executions whose Trace succeeded, in percent. */
  successRate: number;
  /** 95th percentile of the latency in seconds. */
  p95Latency: number;
  /** Number of distinct agents. */
  activeAgents: number;
  /** Number of distinct models. */
  activeModels: number;
  /** Number of tool calls. */
  toolCalls: number;
  /** Share of tool calls that failed, in percent. */
  toolErrorRate: number;
  /** Number of model calls. */
  llmCalls: number;
  /** Total number of tokens. */
  totalTokens: number;
  /** Tokens of the model input. */
  inputTokens: number;
  /** Tokens of the model output. */
  outputTokens: number;
  /** Sum of the reported cost. */
  totalCost: number;
  /** Always `0` at present. */
  cacheHitRate: number;
  /** Always `0` at present. */
  cacheSavedUsd: number;
}

/**
 * Trend of the fleet over one time window.
 */
export interface FleetTrends {
  /** Window that was analyzed. */
  window: FleetWindow;
  /** `hour` for `1d`; `day` for `1w` and `1m`. */
  granularity: 'hour' | 'day';
  /** Currency code of the cost fields; `USD`. */
  currency: string;
  /** Models without pricing; empty at present. */
  pricingMissingModels: string[];
  /** Error rate threshold of the trend chart; `5` at present. */
  errorThreshold?: number;
  /** Key figures of the window and of the window before it. */
  kpi: {
    /** Metrics of the window. */
    current: FleetMetrics;
    /** Metrics of the window of the same length that precedes it. */
    previous: FleetMetrics;
  };
  /** One entry per hour or day of the window. */
  buckets: {
    /** Start of the bucket as an ISO 8601 UTC string. */
    ts: string;
    /** `HH:MM` for hour buckets and `YYYY-MM-DD` for day buckets. */
    label: string;
    /** Executions in the bucket. */
    traces: number;
    /** Executions in the bucket whose Trace succeeded. */
    success: number;
    /** Executions in the bucket whose Trace failed, was interrupted, or timed out. */
    fail: number;
    /** Share of failed executions in the bucket, in percent. */
    errorRate: number;
    /** 50th percentile of the latency in the bucket, in seconds. */
    latencyP50: number;
    /** 95th percentile of the latency in the bucket, in seconds. */
    latencyP95: number;
    /** 99th percentile of the latency in the bucket, in seconds. */
    latencyP99: number;
    /** Total number of tokens in the bucket. */
    totalTokens: number;
    /** Sum of the reported cost in the bucket. */
    cost: number;
    /** Input tokens in the bucket. */
    inputTokens?: number;
    /** Output tokens in the bucket. */
    outputTokens?: number;
    /** Mean number of tokens per execution in the bucket. */
    avgTokens?: number;
    /** Mean cost per execution in the bucket. */
    avgCost?: number;
    /** 50th percentile of the model time in the bucket, in seconds; `null` when no execution reports it. */
    modelTimeP50?: number | null;
    /** 95th percentile of the model time in the bucket, in seconds; `null` when no execution reports it. */
    modelTimeP95?: number | null;
    /** 99th percentile of the model time in the bucket, in seconds; `null` when no execution reports it. */
    modelTimeP99?: number | null;
    /** 50th percentile of the time outside model and tool calls, in seconds; `null` when it cannot be computed. */
    overheadP50?: number | null;
    /** 95th percentile of the time outside model and tool calls, in seconds; `null` when it cannot be computed. */
    overheadP95?: number | null;
    /** 99th percentile of the time outside model and tool calls, in seconds; `null` when it cannot be computed. */
    overheadP99?: number | null;
    /** Highest number of executions that ran at the same time in the bucket; `null` when the bucket is empty. */
    concurrencyPeak?: number | null;
    /** Mean number of executions that ran at the same time in the bucket; `null` when the bucket is empty. */
    concurrencyAvg?: number | null;
  }[];
}

interface CountBucket { label: string; count: number }
interface SlowRun {
  taskId: string; traceId?: string; executionId?: string; query: string; latency: number;
  avgLlmMs: number | null; ok: boolean;
}

/**
 * Detailed distributions of the fleet over one time window.
 */
export interface FleetBreakdowns {
  /** Latency and context size distributions of the window. */
  performance: {
    /** Latency histogram with the buckets `<1s` and `1s+`. */
    latHist: CountBucket[];
    /** 50th percentile of the latency in seconds. */
    latP50: number;
    /** 95th percentile of the latency in seconds. */
    latP95: number;
    /** Histogram of input tokens with the buckets `<1000` and `1000+`. */
    ctxHist: CountBucket[];
    /** The six slowest executions of the window. */
    slowTraces: SlowRun[];
  };
  /** Statistics of the model calls in the window. */
  model: {
    /** Models ordered by descending number of calls. */
    callRank: { model: string; calls: number }[];
    /** Input and output tokens per model. */
    tokenComp: { model: string; input: number; output: number }[];
    /** Models ordered by descending cost; models without a reported cost are left out. */
    costRank: { model: string; cost: number }[];
    /** Latency of the model calls per model; `coveredN` is the number of calls that report a duration, and the times are in milliseconds. */
    latRank: { model: string; calls: number; coveredN: number; avgMs: number | null; p50Ms: number | null; p95Ms: number | null; p99Ms: number | null }[];
    /** Latency percentiles of the model calls per model, in milliseconds. */
    box: { model: string; p10: number | null; p25: number | null; p50: number | null; p75: number | null; p90: number | null }[];
    /** Mean latency in milliseconds and tokens per second per bucket; `null` when the bucket has no sample. */
    trend: { label: string; avgMs: number | null; tokPerSec: number | null }[];
    /** Models with calls that report no cost. */
    pricingMissingModels: string[];
  };
  /** Statistics of the tool calls in the window. */
  tool: {
    /** Tool calls per bucket; `successRate` is in percent and `avgMs` in milliseconds. */
    trend: { label: string; calls: number; successRate: number; avgMs: number | null }[];
    /** Statistics per tool; `calls` counts the listed tool calls, `coveredN` the calls that report a duration, `successRate` is in percent, and the times are in milliseconds. */
    rank: { tool: string; calls: number; coveredN: number; successRate: number; avgMs: number | null; p50Ms: number | null; p95Ms: number | null; p99Ms: number | null }[];
  };
  /** Statistics per agent in the window. */
  agent: {
    /** Mean number of tools, models, and steps per execution in each bucket; `avgSteps` is always `null`. */
    trend: { label: string; avgTools: number; avgModels: number; avgSteps: number | null }[];
    /** Agents ordered by descending number of tokens. */
    tokenRank: { name: string; tokens: number }[];
    /** Agents ordered by descending number of executions. */
    callRank: { name: string; traces: number }[];
    /** Agents ordered by descending mean number of tokens per execution. */
    unitTokenRank: { name: string; traces: number; avgTokens: number }[];
    /** Skills ordered by descending number of executions that loaded them. */
    skillRank: { skill: string; calls: number }[];
  };
  /** Orchestration figures of the window. */
  orchestration: {
    /** Executions with the buckets `Single agent` and `Multiple agents`. */
    complexityHist: CountBucket[];
    /** Hand-overs between agents derived from the collaboration graphs of the window. */
    collab: {
      /** Agents ordered by descending number of hand-overs; `degree` counts the hand-overs of the agent. */
      nodes: { id: string; degree: number }[];
      /** Hand-overs from one agent to another; `weight` counts how often the hand-over took place. */
      edges: { from: string; to: string; weight: number }[];
      /** Number of Traces with at least one hand-over. */
      traceCount: number;
      /** `true` when the graph was cut short because the window holds more Traces than are read. */
      truncated: boolean;
    };
  };
}

/**
 * Fault and recovery figures of the fleet over one time window.
 */
export interface FleetReliability {
  /** Platforms and agents that occur in the window before any filter is applied. */
  filters: { platforms: string[]; agents: string[] };
  /** Fault and recovery counts of the window; `faultRate` and `recoveryRate` are in percent. */
  kpi: { totalTraces: number; faultTraces: number; faultRate: number; recoveredTraces: number; recoveryRate: number; unrecoveredTraces: number };
  /** Faults and recoveries per bucket of the window. */
  trend: { label: string; faults: number; recovered: number }[];
  /** Faults per reported severity. */
  severity: CountBucket[];
  /** Faults per fault type with their recovery counts. */
  modes: { kind: string; total: number; recovered: number; unrecovered: number }[];
  /** Fault and recovery figures per agent; `faultRate` and `recoveryRate` are in percent. */
  agents: { name: string; platform: string; traces: number; faults: number; faultRate: number; recoveryRate: number }[];
  /** Failures that are not RAS faults. */
  failureSupplement: {
    /** Agents with at least one failed execution; `errorRate` is in percent. */
    failAgents: { name: string; total: number; fail: number; errorRate: number }[];
    /** Failed tool calls per tool; `judge` is always empty. */
    errTypes: { tool: CountBucket[]; judge: CountBucket[] };
  };
  /** Latest executions with a fault. */
  recentFaultTraces: {
    /** Task of the execution; the execution id when none was reported. */
    taskId: string;
    /** Execution with the fault. */
    executionId: string;
    /** Trace that contains the execution. */
    traceId?: string;
    /** Agent that ran the execution. */
    agent: string;
    /** Platform that reported the execution. */
    platform: string;
    /** Type of the fault. */
    faultMode: string;
    /** `recovered` when recovery was reported; `unrecovered` otherwise. */
    recoveryStatus: 'recovered' | 'unrecovered';
    /** Start time of the execution as an ISO 8601 string. */
    ts: string;
  }[];
}

/**
 * Figures of one agent over one time window.
 */
export interface FleetAgent {
  /** Agent name that was asked for. */
  name: string;
  /** `false` when the agent has no execution in the window. */
  found: boolean;
  /** Currency code of the cost fields; `USD`. */
  currency: string;
  /** Key figures of the agent; `successRate` and `toolErrorRate` are in percent, and `p95Latency` is in seconds. */
  stats: { traces: number; successRate: number; totalTokens: number; p95Latency: number; cost: number; toolCalls: number; toolErrorRate: number; llmCalls: number };
  /** Figures per bucket of the window; `latencyP95` is in seconds, and `avgTools` and `avgModels` are `null` when the bucket is empty. */
  trend: { label: string; calls: number; tokens: number; latencyP95: number; cost: number; avgTools: number | null; avgModels: number | null; avgSteps: number | null }[];
  /** Models ordered by descending number of calls; `tokens` is the sum of input and output tokens. */
  topModels: { model: string; calls: number; tokens: number }[];
  /** Calls per tool; `errN` counts the calls that failed. */
  toolMix: { tool: string; calls: number; errN: number }[];
  /** Failed tool calls per tool; `judge` is always empty. */
  errTypes: { tool: CountBucket[]; judge: CountBucket[] };
  /** The six slowest executions of the agent in the window. */
  slowTraces: SlowRun[];
}

/**
 * Browses recorded executions and computes the dashboard and the fleet analytics.
 *
 * @remarks
 * Scope: reads return only the executions of the caller, except for project admins.
 * Caller: `apps/server/src/controllers/observation/observation-browser.ts`, `packages/core/diagnosis/application/diagnosis-execution-queries.ts`, `packages/core/coding-demo/application/coding-demo.ts`.
 */
export interface ObservationBrowserService {
  /** Index of caller-managed execution sets; absent when the browser runs without an analytical index. */
  readonly executionSets?: ObservationExecutionSetIndex;
  /**
   * Compares executions that are grouped by their version tags.
   *
   * @param context - call context; carries the caller identity, the project and workspace scope, and an optional abort signal
   * @param query - filters shared with the version trace listing
   * @returns the metrics of every version tag and of the questions that the executions asked
   * @throws {ApplicationError} TRACE_STORAGE_UNAVAILABLE - the transactional store did not commit; retryable
   * @throws {ApplicationError} TRACE_ANALYTICAL_UNAVAILABLE - the analytical index could not be read; retryable
   * @remarks
   * REST: `GET /v1/projects/{projectId}/observation/version-analysis/compare`.
   */
  compareVersions(context: WorkspaceContext, query: VersionAnalysisQuery): Promise<VersionCompare>;
  /**
   * Lists the executions of one version tag.
   *
   * @param context - call context; carries the caller identity, the project and workspace scope, and an optional abort signal
   * @param tagId - id of a `version` tag
   * @param query - filters shared with the version comparison
   * @param limit - maximum number of executions returned
   * @returns the executions of the version, newest first, with the total count before the limit
   * @throws {ApplicationError} OBSERVATION_VERSION_NOT_FOUND - no version tag with this id belongs to the caller
   * @throws {ApplicationError} TRACE_STORAGE_UNAVAILABLE - the transactional store did not commit; retryable
   * @throws {ApplicationError} TRACE_ANALYTICAL_UNAVAILABLE - the analytical index could not be read; retryable
   * @remarks
   * REST: `GET /v1/projects/{projectId}/observation/version-analysis/tags/{versionTag}/traces`.
   */
  listVersionTraces(context: WorkspaceContext, tagId: string, query: VersionAnalysisQuery, limit: number): Promise<VersionTraces>;
  /**
   * Returns counts over the executions that match a query.
   *
   * @param context - call context; carries the caller identity, the project and workspace scope, and an optional abort signal
   * @param query - filters of the execution list
   * @param includeFilterOptions - `true` to include the distinct filter values
   * @returns the counts over every matching execution, regardless of paging
   * @throws {ApplicationError} OBSERVATION_FILTER_INVALID - a filter in `query.filters` names an unknown column or operator
   * @throws {ApplicationError} TRACE_STORAGE_UNAVAILABLE - the transactional store did not commit; retryable
   * @throws {ApplicationError} TRACE_ANALYTICAL_UNAVAILABLE - the analytical index could not be read; retryable
   * @remarks
   * REST: `GET /v1/projects/{projectId}/observation/observation-data?summary=statistics`.
   */
  getTraceListStatistics(context: WorkspaceContext, query: ObservedExecutionQuery, includeFilterOptions?: boolean): Promise<TraceListStatistics>;
  /**
   * Counts the distinct values of one column over the executions that match a query.
   *
   * @param context - call context; carries the caller identity, the project and workspace scope, and an optional abort signal
   * @param query - filters of the execution list
   * @param column - column to count the values of; one of `traceFacetColumns`
   * @returns the values ordered by descending count; at most 200
   * @throws {ApplicationError} OBSERVATION_FILTER_INVALID - a filter in `query.filters` names an unknown column or operator
   * @throws {ApplicationError} TRACE_STORAGE_UNAVAILABLE - the transactional store did not commit; retryable
   * @throws {ApplicationError} TRACE_ANALYTICAL_UNAVAILABLE - the analytical index could not be read; retryable
   * @remarks
   * REST: `GET /v1/projects/{projectId}/observation/observation-data?facet=values&column={column}`.
   */
  listTraceFacetValues(context: WorkspaceContext, query: ObservedExecutionQuery, column: TraceFacetColumn): Promise<readonly TraceFacetValue[]>;
  /**
   * Lists the executions that match a query.
   *
   * @param context - call context; carries the caller identity, the project and workspace scope, and an optional abort signal
   * @param query - filters, ordering, and paging of the list
   * @returns one page of executions with their tags and annotations; `nextCursor` is present when more executions follow
   * @throws {ApplicationError} OBSERVATION_CURSOR_INVALID - `query.cursor` was not issued for this query or points to an execution that no longer exists
   * @throws {ApplicationError} OBSERVATION_FILTER_INVALID - a filter in `query.filters` names an unknown column or operator, or `query.excludeExecutionSets.revision` is not a number
   * @throws {ApplicationError} TRACE_STORAGE_UNAVAILABLE - the transactional store did not commit; retryable
   * @throws {ApplicationError} TRACE_ANALYTICAL_UNAVAILABLE - the analytical index could not be read; retryable
   * @remarks
   * REST: `GET /v1/projects/{projectId}/observation/observation-data`.
   * @example
   * ```ts
   * import type { ObservationBrowserService } from './observation-browser-service';
   * import type { WorkspaceContext } from '../../foundation/common/context/call-context';
   *
   * declare const service: ObservationBrowserService;
   * declare const context: WorkspaceContext;
   *
   * const page = await service.listExecutions(context, { limit: 50, sort: 'timestamp', dir: 'desc' });
   * console.log(page.items.length, page.nextCursor);
   * ```
   */
  listExecutions(context: WorkspaceContext, query: ObservedExecutionQuery): Promise<Page<ObservedExecution>>;
  /**
   * Changes the query, the label, the feedback, or the final result of executions.
   *
   * @param context - call context; carries the caller identity, the project and workspace scope, and an optional abort signal
   * @param selector - executions to change; exactly one must match
   * @param patch - the single field to change
   * @returns the changed execution with the patch applied
   * @throws {ApplicationError} OBSERVATION_INDEXED_TRACE_READ_ONLY - the service runs without an annotation store
   * @throws {ApplicationError} OBSERVATION_RECORD_NOT_FOUND - no execution matches the selector
   * @throws {ApplicationError} OBSERVATION_RECORD_AMBIGUOUS - more than one execution matches the selector
   * @throws {ApplicationError} OBSERVATION_REJUDGE_UNAVAILABLE - the patch sets `finalResult` but the service runs without a re-judge queue
   * @throws {ApplicationError} OBSERVATION_REJUDGE_TRACE_REQUIRED - the patch sets `finalResult` but the execution has no readable Trace
   * @remarks
   * REST: `PATCH /v1/projects/{projectId}/observation/data`.
   */
  updateExecution(context: WorkspaceContext, selector: ExecutionSelector, patch: ExecutionPatch): Promise<ObservedExecution>;
  /**
   * Deletes the executions that a selector matches.
   *
   * @param context - call context; carries the caller identity, the project and workspace scope, and an optional abort signal
   * @param selector - executions to delete; every match is deleted
   * @returns the number of execution records that were deleted
   * @throws {ApplicationError} OBSERVATION_INDEXED_TRACE_READ_ONLY - the service runs without a deletion store
   * @throws {ApplicationError} OBSERVATION_RECORD_NOT_FOUND - no execution matches the selector, or a matching execution has no Trace
   * @throws {ApplicationError} OBSERVATION_DELETE_LIMIT - the selector covers more than 2000 deletable items
   * @throws {ApplicationError} OBSERVATION_DELETE_FORBIDDEN - a matching Trace was reported by another caller
   * @throws {ApplicationError} OBSERVATION_DELETE_INDEXING - a matching Trace is still being indexed, or changed while it was being deleted; retryable
   * @remarks
   * Deletion: a main execution deletes its whole Trace; a sub-agent execution deletes only its own spans.
   * REST: `DELETE /v1/projects/{projectId}/observation/data`.
   */
  deleteExecutions(context: WorkspaceContext, selector: ExecutionSelector): Promise<number>;
  /**
   * Lists the agents that have executions.
   *
   * @param context - call context; carries the caller identity, the project and workspace scope, and an optional abort signal
   * @param query - filters, ordering, and the cursor of the agent list
   * @returns one page of at most 50 agents
   * @throws {ApplicationError} OBSERVATION_CURSOR_INVALID - `query.cursor` was not issued for this query or points to an agent that no longer exists
   * @throws {ApplicationError} TRACE_STORAGE_UNAVAILABLE - the transactional store did not commit; retryable
   * @throws {ApplicationError} TRACE_ANALYTICAL_UNAVAILABLE - the analytical index could not be read; retryable
   * @remarks
   * REST: `GET /v1/projects/{projectId}/observation/agents`.
   */
  listAgents(context: WorkspaceContext, query: AgentQuery): Promise<Page<AgentSummary>>;
  /**
   * Deletes every execution of an agent.
   *
   * @param context - call context; carries the caller identity, the project and workspace scope, and an optional abort signal
   * @param id - agent id as returned by `listAgents`
   * @returns the number of execution records that were deleted
   * @throws {ApplicationError} OBSERVATION_INDEXED_TRACE_READ_ONLY - the service runs without a deletion store
   * @throws {ApplicationError} OBSERVATION_RECORD_NOT_FOUND - no agent with this id exists
   * @throws {ApplicationError} OBSERVATION_AGENT_SYSTEM_PROTECTED - the agent has executions that are owned by the system
   * @throws {ApplicationError} OBSERVATION_DELETE_FORBIDDEN - an execution of the agent was reported by another caller
   * @throws {ApplicationError} OBSERVATION_DELETE_INDEXING - a Trace of the agent is still being indexed, or changed while it was being deleted; retryable
   * @remarks
   * REST: `DELETE /v1/projects/{projectId}/observation/agents/{id}`.
   */
  deleteAgent(context: WorkspaceContext, id: string): Promise<number>;
  /**
   * Returns the dashboard figures.
   *
   * @param context - call context; carries the caller identity, the project and workspace scope, and an optional abort signal
   * @param input - platform and ownership to restrict the figures to
   * @returns the dashboard, computed over main executions only
   * @throws {ApplicationError} TRACE_STORAGE_UNAVAILABLE - the transactional store did not commit; retryable
   * @throws {ApplicationError} TRACE_ANALYTICAL_UNAVAILABLE - the analytical index could not be read; retryable
   * @remarks
   * REST: `GET /v1/projects/{projectId}/observation/dashboard/stats`.
   */
  getDashboard(context: WorkspaceContext, input: { readonly platform?: string; readonly agentOwnership?: 'all' | 'system' | 'user' }): Promise<ObservationDashboard>;
  /**
   * Returns the trend of the fleet over one time window.
   *
   * @param context - call context; carries the caller identity, the project and workspace scope, and an optional abort signal
   * @param window - time window of the trend
   * @returns the trend with the key figures of the window and of the window before it, computed over main executions only
   * @throws {ApplicationError} TRACE_STORAGE_UNAVAILABLE - the transactional store did not commit; retryable
   * @throws {ApplicationError} TRACE_ANALYTICAL_UNAVAILABLE - the analytical index could not be read; retryable
   * @remarks
   * REST: `GET /v1/projects/{projectId}/observation/fleet/trends?window={window}`.
   */
  getFleetTrends(context: WorkspaceContext, window: FleetWindow): Promise<FleetTrends>;
  /**
   * Returns the detailed distributions of the fleet over one time window.
   *
   * @param context - call context; carries the caller identity, the project and workspace scope, and an optional abort signal
   * @param window - time window of the distributions
   * @returns the distributions; the collaboration graph covers at most 24 Traces of the window
   * @throws {ApplicationError} TRACE_STORAGE_UNAVAILABLE - the transactional store did not commit; retryable
   * @throws {ApplicationError} TRACE_ANALYTICAL_UNAVAILABLE - the analytical index could not be read; retryable
   * @remarks
   * Cancellation: stops reading the collaboration graph when `context.signal` aborts and returns the result collected so far.
   * REST: `GET /v1/projects/{projectId}/observation/fleet/breakdowns?window={window}`.
   */
  getFleetBreakdowns(context: WorkspaceContext, window: FleetWindow): Promise<FleetBreakdowns>;
  /**
   * Returns the fault and recovery figures of the fleet over one time window.
   *
   * @param context - call context; carries the caller identity, the project and workspace scope, and an optional abort signal
   * @param window - time window of the figures
   * @param filter - platform and agent name to restrict the figures to
   * @returns the figures; `filters` lists the platforms and agents of the window before the filter
   * @throws {ApplicationError} OBSERVATION_RAS_SCAN_LIMIT - the executions of the window hold more than 20000 fault events; retryable
   * @throws {ApplicationError} TRACE_STORAGE_UNAVAILABLE - the transactional store did not commit; retryable
   * @throws {ApplicationError} TRACE_ANALYTICAL_UNAVAILABLE - the analytical index could not be read; retryable
   * @remarks
   * REST: `GET /v1/projects/{projectId}/observation/fleet/reliability?window={window}`.
   */
  getFleetReliability(context: WorkspaceContext, window: FleetWindow, filter: { readonly platform?: string; readonly agent?: string }): Promise<FleetReliability>;
  /**
   * Returns the figures of one agent over one time window.
   *
   * @param context - call context; carries the caller identity, the project and workspace scope, and an optional abort signal
   * @param window - time window of the figures
   * @param name - agent name
   * @returns the figures of the agent, including its sub-agents; `found` is `false` when the agent has no execution in the window
   * @throws {ApplicationError} TRACE_STORAGE_UNAVAILABLE - the transactional store did not commit; retryable
   * @throws {ApplicationError} TRACE_ANALYTICAL_UNAVAILABLE - the analytical index could not be read; retryable
   * @remarks
   * REST: `GET /v1/projects/{projectId}/observation/fleet/agent?window={window}&name={name}`.
   */
  getFleetAgent(context: WorkspaceContext, window: FleetWindow, name: string): Promise<FleetAgent>;
  /**
   * Returns the statistics of one task.
   *
   * @param context - call context; carries the caller identity, the project and workspace scope, and an optional abort signal
   * @param taskId - task that the statistics are read for
   * @param framework - framework that must have reported the execution
   * @returns the statistics; `found` is `false` when no execution has this task id, or when `framework` is given and differs
   * @throws {ApplicationError} TRACE_STORAGE_UNAVAILABLE - the transactional store did not commit; retryable
   * @throws {ApplicationError} TRACE_ANALYTICAL_UNAVAILABLE - the analytical index could not be read; retryable
   * @remarks
   * REST: `GET /v1/projects/{projectId}/observation/task-stats?taskId={taskId}&framework={framework}`.
   */
  getTaskStats(context: WorkspaceContext, taskId: string, framework?: string): Promise<ObservationTaskStatistics>;
}


/**
 * Splits and summarizes executions by their Trace.
 */
export interface ObservationExecutionProjection {
  /**
   * Splits an execution id into its Trace id and span id.
   *
   * @param executionId - execution id as the browser uses it
   * @returns the Trace id and, for a sub-agent execution, its span id; `undefined` when the id is malformed
   */
  identify(executionId: string): { readonly traceId: string; readonly spanId?: string } | undefined;
  /**
   * Derives the executions of a Trace from its detail.
   *
   * @param trace - detail of an indexed Trace
   * @returns one execution for the root of the Trace and one for each sub-agent execution
   */
  summarize(trace: ObservationTraceDetail): readonly ObservedExecution[];
}
