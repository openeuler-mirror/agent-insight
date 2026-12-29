import { createUiError } from '../../../../i18n/client-message';
import { ApiRequestError, type ApiError } from '../../../shared/errors/api-request';
import type { VersionTraceStatus } from '../../../modules/observation/version-trace-status';

export type QualityWindow = '1d' | '1w' | '1m';
type QualityStatus = '达标' | '关注' | '异常';
interface QualityDimension {
  score: number;
  status: QualityStatus;
  coverage: number;
  n: number;
  signal?: string;
  metrics?: QualityMetric[];
}

export interface QualityMetric {
  key: string;
  label: string;
  priority: string;
  score: number | null;
  coverage: number;
  n: number;
  note?: string;
  naReason?: string;
}

export interface TimeRange { from: string; to: string }

export interface QualityTrendBucket {
  bucket_ts: string;
  n_traces: number;
  composite: number;
  errorCount: number;
  lowConfidence?: boolean;
  anomaly?: boolean;
  ratios?: { completion?: number; toolCorrect?: number | null; cost?: number | null };
  percentiles?: { latency?: { p50?: number; p90?: number; p95: number } };
}

export type QualityErrorNode = 'tool' | 'model' | 'skill' | 'planning' | 'retrieval' | 'system' | 'input' | 'other';

export interface QualityProblem {
  key: string;
  desc: string;
  source: '错误' | '评测';
  frequency: number;
  severity: 'high' | 'medium' | 'low';
  attribution: string;
  suggestedFix?: string;
  exampleExecutionId?: string;
  relatedTraceCount?: number;
  node?: QualityErrorNode;
  impact?: number;
  cumulativePct?: number;
  affectedDimensions?: ('process' | 'cost' | 'error')[];
}

export interface QualityReport {
  composite: { score: number; status: QualityStatus; capped: boolean; cappedReason?: string; p0?: number | null; p1?: number | null; p2?: number | null };
  dimensions: { process: QualityDimension; cost: QualityDimension; error: QualityDimension };
  problems: QualityProblem[];
  errorNodeDistribution?: { node: QualityErrorNode; count: number; pct: number }[];
  problemCounts: { total: number; error: number; eval: number; errorEvents?: number };
  trend: {
    granularity: 'hour' | 'day' | 'week';
    buckets: QualityTrendBucket[];
  };
  meta: TimeRange & { n: number; empty: boolean; lowSample: boolean; truncated?: boolean };
}

export interface QualityExecution {
  id: string;
  traceId?: string;
  timestamp: string;
  query?: string | null;
  tool_call_count: number;
  llm_call_count: number;
  tool_call_error_count: number;
  securityHit?: boolean;
  quality_score: number | null;
  tokens: number | null;
  latency: number | null;
  cost: number | null;
}

export interface VersionFilters {
  scope?: 'main' | 'subagent';
  agent?: string;
  framework?: string;
  from?: string;
  to?: string;
  questionKey?: string;
}

interface VersionMetrics {
  traceCount: number;
  taskCompletionScoreAvg: number | null;
  taskCompletionScoreCoverage: number;
  runSuccessRate: number | null;
  avgTokens: number | null;
  p95LatencySec: number | null;
  avgCost: number | null;
}

interface VersionTag {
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
    traceStatus: VersionTraceStatus;
    taskCompletionScore: number | null;
    tokens: number | null;
    latencySec: number | null;
    cost: number | null;
    finalResult: string | null;
  }[];
}

export interface InsightOptions {
  agents: { name: string; traceCount?: number; platform?: string | null }[];
  skills: string[];
}

export function createEvaluationInsightsApi(transport: typeof fetch = fetch) {
  async function get<T>(projectId: string, resource: string, query: Record<string, string | number | undefined>, signal?: AbortSignal): Promise<T> {
    const params = new URLSearchParams();
    for (const [key, value] of Object.entries(query)) if (value !== undefined && value !== '') params.set(key, String(value));
    let response: Response;
    try {
      response = await transport('/v1/projects/' + encodeURIComponent(projectId) + '/' + resource + (params.size ? '?' + params : ''), {
        cache: 'no-store', credentials: 'same-origin', signal,
      });
    } catch (error) {
      if (signal?.aborted) throw error;
      throw createUiError("web.errors.evaluationInsights.networkUnavailable", "WEB_NETWORK_UNAVAILABLE");
    }

    const body = await response.json().catch(() => undefined);
    if (!response.ok) {
      const error: Partial<ApiError> | undefined = body;
      if (typeof error?.code === 'string' && typeof error.error_id === 'string' &&
          typeof error.request_id === 'string' && typeof error.message === 'string') {
        throw ApiRequestError.fromResponse(response.status, error as ApiError, signal);
      }
      throw createUiError('web.errors.evaluation-insights.httpFailure', 'WEB_API_RESPONSE_ERROR', { status: response.status });
    }
    if (!body || typeof body !== 'object') throw createUiError("web.errors.evaluationInsights.apiResponseError", "WEB_API_RESPONSE_ERROR");
    return body as T;
  }

  return {
    qualityOptions(projectId: string, signal?: AbortSignal) {
      return get<InsightOptions>(projectId, 'evaluation/quality/agents', {}, signal);
    },
    qualityReport(projectId: string, query: { agent: string; window: QualityWindow; skill?: string }, signal?: AbortSignal) {
      return get<QualityReport>(projectId, 'evaluation/quality/report', query, signal);
    },
    qualityExecutions(projectId: string, query: TimeRange & { agent: string; skill?: string; page: number }, signal?: AbortSignal) {
      return get<{ records: QualityExecution[]; total: number }>(projectId, 'evaluation/quality/executions',
        { ...query, pageSize: 20 }, signal);
    },
    compareVersions(projectId: string, query: VersionFilters, signal?: AbortSignal) {
      return get<VersionCompare>(projectId, 'observation/version-analysis/compare', { ...query }, signal);
    },
    versionTraces(projectId: string, tagId: string, query: VersionFilters, signal?: AbortSignal) {
      return get<VersionTraces>(projectId, 'observation/version-analysis/tags/' + encodeURIComponent(tagId) + '/traces',
        { ...query, limit: 100 }, signal);
    },
  };
}
