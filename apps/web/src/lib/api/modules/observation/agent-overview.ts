import { overviewPlatform } from '../../../../../../../packages/core/observation/interfaces/observation-browser-service';
import { createUiError } from '../../../../i18n/client-message';
import { ApiRequestError, type ApiError } from '../../../shared/errors/api-request';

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

export interface AgentQuery {
  platform?: string;
  agentType?: AgentSummary['agentType'];
  agentOwnership?: AgentSummary['agentOwnership'];
  from?: string;
  to?: string;
  sort?: 'lastExecutedDesc' | 'lastExecutedAsc' | 'platformAsc' | 'nameAsc';
  cursor?: string;
}

const timeRanges = ['all', '1h', '24h', '7d', 'exact'] as const;
export type AgentOverviewTimeRange = typeof timeRanges[number];

export type AgentOverviewFilters = {
  platform: string;
  time: AgentOverviewTimeRange;
  agentType: string;
  ownership: string;
  sort: NonNullable<AgentQuery['sort']>;
  from: string;
  to: string;
};
const defaultAgentOverview: AgentOverviewFilters = {
  platform: 'opencode', time: '1h', agentType: 'main', ownership: 'user', sort: 'lastExecutedDesc', from: '', to: '',
};

export const unfilteredAgentOverview: AgentOverviewFilters = {
  ...defaultAgentOverview, platform: 'all', time: 'all', agentType: 'all', ownership: 'all',
};

export function readAgentOverviewFilters(search: Record<string, string | string[] | undefined>): AgentOverviewFilters {
  const str = (key: string) => typeof search[key] === 'string' ? search[key] : undefined;
  const time = str('executionTime');
  const agentType = str('agentLayer');
  const owner = str('ownership');
  const sort = str('sortBy');
  return {
    ...defaultAgentOverview,
    platform: overviewPlatform(str('platform') ?? defaultAgentOverview.platform),
    time: timeRanges.find(option => option === time) ?? defaultAgentOverview.time,
    agentType: agentType === 'all' || agentType === 'subagent' ? agentType : defaultAgentOverview.agentType,
    ownership: owner === 'all' || owner === 'system' ? owner : defaultAgentOverview.ownership,
    sort: sort === 'nameAsc' || sort === 'platformAsc' || sort === 'lastExecutedAsc' ? sort : defaultAgentOverview.sort,
    from: Number.isFinite(Date.parse(str('exactStartAt') ?? '')) ? str('exactStartAt')! : '',
    to: Number.isFinite(Date.parse(str('exactEndAt') ?? '')) ? str('exactEndAt')! : '',
  };
}

export function agentOverviewPath(selected: AgentOverviewFilters) {
  const params = new URLSearchParams();
  if (selected.platform !== defaultAgentOverview.platform) params.set('platform', selected.platform);
  if (selected.time !== defaultAgentOverview.time) params.set('executionTime', selected.time);
  if (selected.agentType !== defaultAgentOverview.agentType) params.set('agentLayer', selected.agentType);
  if (selected.ownership !== defaultAgentOverview.ownership) params.set('ownership', selected.ownership);
  if (selected.sort !== defaultAgentOverview.sort) params.set('sortBy', selected.sort);
  if (selected.time === 'exact') {
    if (selected.from) params.set('exactStartAt', selected.from);
    if (selected.to) params.set('exactEndAt', selected.to);
  }
  return params.size ? '/agents?' + params : '/agents';
}

interface AgentPage {
  items: AgentSummary[];
  nextCursor?: string;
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

export function createAgentOverviewApi(transport: typeof fetch = fetch) {
  const base = (projectId: string) => '/v1/projects/' + encodeURIComponent(projectId) + '/observation';

  async function json<T>(path: string, init: RequestInit): Promise<T> {
    let response: Response;
    try {
      response = await transport(path, { ...init, cache: 'no-store', credentials: 'same-origin' });
    } catch (error) {
      if (init.signal?.aborted) throw error;
      throw createUiError("web.errors.agentOverview.networkUnavailable", "WEB_NETWORK_UNAVAILABLE");
    }

    const body = await response.json().catch(() => undefined);
    if (!response.ok) {
      const error = body as Partial<ApiError> | undefined;
      if (typeof error?.code === 'string' && typeof error.error_id === 'string' &&
          typeof error.request_id === 'string' && typeof error.message === 'string') {
        throw ApiRequestError.fromResponse(response.status, error as ApiError, init.signal);
      }
      throw createUiError('web.errors.agent-overview.httpFailure', 'WEB_API_RESPONSE_ERROR', { status: response.status });
    }
    if (!body || typeof body !== 'object') throw createUiError("web.errors.agentOverview.apiResponseError", "WEB_API_RESPONSE_ERROR");
    return body as T;
  }

  return {
    dashboard(projectId: string, signal?: AbortSignal) {
      return json<{ availablePlatforms: string[] }>(base(projectId) + '/dashboard/stats', { signal });
    },
    list(projectId: string, query: AgentQuery, signal?: AbortSignal) {
      const params = new URLSearchParams();
      for (const [key, value] of Object.entries(query)) if (value) params.set(key, value);
      return json<AgentPage>(base(projectId) + '/agents' + (params.size ? '?' + params : ''), { signal });
    },
    remove(projectId: string, id: string, signal?: AbortSignal) {
      return json<{ deletedTraces: number }>(base(projectId) + '/agents/' + encodeURIComponent(id), { method: 'DELETE', signal });
    },
    trends(projectId: string, window: FleetWindow, signal?: AbortSignal) {
      return json<FleetTrends>(base(projectId) + '/fleet/trends?' + new URLSearchParams({ window }), { signal });
    },
  };
}
