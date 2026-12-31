/**
 * Defines the data types of the version comparison of the observation browser.
 *
 * @packageDocumentation
 */
import type { TraceStatus } from './trace-service';

/**
 * Aggregated metrics of one group of executions.
 */
export interface VersionMetrics {
  /** Number of executions. */
  traceCount: number;
  /** Mean answer score of the scored executions; `null` when none is scored. */
  taskCompletionScoreAvg: number | null;
  /** Share of executions that have a score; between 0 and 1. */
  taskCompletionScoreCoverage: number;
  /** Share of executions whose Trace succeeded; between 0 and 1, `null` when there is no execution. */
  runSuccessRate: number | null;
  /** Mean token count; `null` when no execution reports tokens. */
  avgTokens: number | null;
  /** 95th percentile of the latency in seconds; `null` when no execution reports latency. */
  p95LatencySec: number | null;
  /** Mean cost; `null` when no execution reports a cost. */
  avgCost: number | null;
}

/**
 * Version tag that a version comparison groups executions by.
 */
export interface VersionTag {
  /** Id of the underlying trace tag. */
  id: string;
  /** Tag name. */
  name: string;
  /** Free text; `null` when the tag has no description. */
  description?: string | null;
}

/**
 * Comparison of executions grouped by version tag.
 */
export interface VersionCompare {
  /** One entry per version tag. */
  versions: (VersionMetrics & { tag: VersionTag })[];
  /** Questions that the executions asked, ordered by descending execution count. */
  questions: {
    /** Normalized text of the question; `__untitled__` for an empty input. */
    key: string;
    /** Display text of the question. */
    label: string;
    /** Number of executions that asked the question. */
    traceCount: number;
    /** Number of versions that were asked the question. */
    versionCount: number;
    /** Mean answer score of the question; `null` when no execution is scored. */
    taskCompletionScoreAvg: number | null;
  }[];
  /** Metrics over the executions of every version; `versionTagCount` is the number of version tags. */
  summary: VersionMetrics & { versionTagCount: number };
}

/**
 * Executions of one version tag.
 */
export interface VersionTraces {
  /** Tag that the executions are grouped by. */
  tag: VersionTag;
  /** Number of executions of the version before `limit` is applied. */
  total: number;
  /** Executions of the version, newest first. */
  traces: {
    /** Execution id. */
    id: string;
    /** Trace that contains the execution. */
    traceId?: string;
    /** Input of the execution; `null` when none was recorded. */
    query: string | null;
    /** Start time as an ISO 8601 string. */
    timestamp: string;
    /** Lifecycle state of the Trace. */
    traceStatus: TraceStatus;
    /** Answer score between 0 and 1; `null` when not scored. */
    taskCompletionScore: number | null;
    /** Token count; `null` when not reported. */
    tokens: number | null;
    /** Duration in seconds; `null` when not reported. */
    latencySec: number | null;
    /** Cost; `null` when not reported. */
    cost: number | null;
    /** Final output; `null` when none was recorded. */
    finalResult: string | null;
  }[];
}

/**
 * Filters shared by the version comparison and the version trace listing.
 */
export interface VersionAnalysisQuery {
  /** `subagent` selects sub-agent executions; any other value selects main executions. */
  readonly scope?: 'main' | 'subagent';
  /** Exact agent name. */
  readonly agent?: string;
  /** Exact framework or platform name. */
  readonly framework?: string;
  /** Start of the time range in Unix milliseconds; inclusive. */
  readonly from?: number;
  /** End of the time range in Unix milliseconds; exclusive. */
  readonly to?: number;
  /** Normalized text of one question to analyze. */
  readonly questionKey?: string;
}
