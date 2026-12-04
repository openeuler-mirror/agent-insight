import type { WorkspaceContext } from '../../foundation/common/context/call-context';

export type QualityWindow = '1d' | '1w' | '1m';
type QualityStatus = '达标' | '关注' | '异常';

export interface QualitySelection {
  readonly agent: string;
  readonly skill?: string;
}

export interface QualityExecution {
  readonly id: string;
  readonly traceId: string;
  readonly timestamp: string;
  readonly query: string | null;
  readonly tool_call_count: number;
  readonly llm_call_count: number;
  readonly tool_call_error_count: number;
  readonly securityHit?: boolean;
  readonly quality_score: number | null;
  readonly tokens: number | null;
  readonly latency: number | null;
  readonly cost: number | null;
}

export interface QualityDimension {
  readonly score: number;
  readonly status: QualityStatus;
  readonly coverage: number;
  readonly n: number;
  readonly signal?: string;
}

export type QualityErrorNode = 'tool' | 'model' | 'skill' | 'planning' | 'retrieval' | 'system' | 'input' | 'other';

export interface QualityProblem {
  readonly key: string;
  readonly desc: string;
  readonly source: '错误' | '评测';
  readonly frequency: number;
  readonly severity: 'high' | 'medium' | 'low';
  readonly attribution: string;
  readonly exampleExecutionId?: string;
  readonly relatedTraceCount?: number;
  readonly node?: QualityErrorNode;
  readonly object?: string;
  readonly impact?: number;
  readonly cumulativePct?: number;
  readonly affectedDimensions?: readonly ('process' | 'cost' | 'error')[];
}

export interface QualityReport {
  readonly composite: { readonly score: number; readonly status: QualityStatus; readonly capped: boolean;
    readonly cappedReason?: string; readonly p0?: number | null; readonly p1?: number | null; readonly p2?: number | null };
  readonly dimensions: { readonly process: QualityDimension; readonly cost: QualityDimension; readonly error: QualityDimension };
  readonly problems: readonly QualityProblem[];
  readonly errorNodeDistribution?: readonly { readonly node: QualityErrorNode; readonly count: number; readonly pct: number }[];
  readonly problemCounts: { readonly total: number; readonly error: number; readonly eval: number; readonly errorEvents?: number };
  readonly trend: { readonly granularity: 'hour' | 'day' | 'week'; readonly buckets: readonly {
    readonly bucket_ts: string; readonly n_traces: number; readonly composite: number; readonly errorCount: number; readonly lowConfidence: boolean;
    readonly ratios?: Readonly<Record<string, number | null>>;
    readonly percentiles?: Readonly<Record<string, { readonly p50: number; readonly p90: number; readonly p95: number }>>;
    readonly anomaly?: boolean;
  }[] };
  readonly meta: { readonly from: string; readonly to: string; readonly n: number; readonly empty: boolean; readonly lowSample: boolean; readonly truncated: boolean };
}

export interface QualityInsightService {
  options(context: WorkspaceContext): Promise<{
    readonly agents: readonly { readonly name: string; readonly traceCount: number; readonly platform: string }[];
    readonly skills: readonly string[];
  }>;
  report(context: WorkspaceContext, query: QualitySelection & { readonly window: QualityWindow }): Promise<QualityReport>;
  executions(context: WorkspaceContext, query: QualitySelection & {
    readonly from: string; readonly to: string; readonly page: number; readonly pageSize: number;
  }): Promise<{ readonly records: readonly QualityExecution[]; readonly total: number }>;
}
