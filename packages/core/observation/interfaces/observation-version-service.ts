import type { TraceStatus } from './trace-service';

export interface VersionMetrics {
  traceCount: number;
  taskCompletionScoreAvg: number | null;
  taskCompletionScoreCoverage: number;
  runSuccessRate: number | null;
  avgTokens: number | null;
  p95LatencySec: number | null;
  avgCost: number | null;
}

export interface VersionTag {
  id: string;
  name: string;
  description?: string | null;
}

export interface VersionCompare {
  versions: (VersionMetrics & { tag: VersionTag })[];
  questions: { key: string; label: string; traceCount: number; versionCount: number; taskCompletionScoreAvg: number | null }[];
  summary: VersionMetrics & { versionTagCount: number };
}

export interface VersionTraces {
  tag: VersionTag;
  total: number;
  traces: {
    id: string;
    traceId?: string;
    query: string | null;
    timestamp: string;
    traceStatus: TraceStatus;
    taskCompletionScore: number | null;
    tokens: number | null;
    latencySec: number | null;
    cost: number | null;
    finalResult: string | null;
  }[];
}

export interface VersionAnalysisQuery {
  readonly scope?: 'main' | 'subagent';
  readonly agent?: string;
  readonly framework?: string;
  readonly from?: number;
  readonly to?: number;
  readonly questionKey?: string;
}
