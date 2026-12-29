import { experimentAgentName, experimentHarness } from '../../../../../../../packages/core/evaluation/interfaces/experiment-agent-identity';
import { createUiError } from '../../../../i18n/client-message';
import type { Translate } from '../../../../i18n/messages';
import { parseTraceClauses } from './trace-clauses';
import { requestJson, requestResponse } from '../../shared/json-request';
import type { TraceTag } from './version-management';

export const traceFilterKeys = [
  'query', 'timeFrom', 'timeTo', 'tagIds', 'framework', 'agentName', 'skill',
  'sourceKind', 'traceUser', 'traceHost', 'ownership', 'scope', 'status', 'anomaly', 'sort', 'dir', 'filters',
] as const;

export type TraceFilters = Partial<Record<typeof traceFilterKeys[number], string>>;
export type TraceExecutionFilters = TraceFilters & {
  view?: 'experiment';
  agentNames?: readonly string[]; agentHarnesses?: readonly string[];
};
const presetMinutes: Record<string, number> = { '30m': 30, '1h': 60, '24h': 1440, '7d': 10080 };
export const tracePageSizes = [20, 50, 100] as const;
export type TracePageFilters = TraceFilters & { time?: string; page?: string; size?: string };

const ingestionSources = new Set(['otlp', 'otlp-log']);
const isProductSource = (value: string) => !ingestionSources.has(value.trim().toLowerCase());
const productSourceLabels = new Map([['cli', 'CLI'], ['ide', 'IDE'], ['desktop', 'Desktop'], ['app_server', 'App Server']]);

export function traceProductSourceLabel(sourceKind?: string): string | undefined {
  const key = sourceKind?.trim().toLowerCase();
  return key && isProductSource(key) ? productSourceLabels.get(key) ?? key : undefined;
}

export function readTracePageFilters(params: URLSearchParams): TracePageFilters {
  const legacy = { query: 'q', filters: 'f', agentName: 'agent', sourceKind: 'source', tagIds: 'bizTag' } as const;
  const result: TracePageFilters = {};
  const legacyDefaults = ['status', 'anomaly', 'framework', 'agentName', 'sourceKind', 'skill'];
  for (const key of traceFilterKeys) {
    const alias = key in legacy ? legacy[key as keyof typeof legacy] : undefined;
    const value = params.get(key) || (alias ? params.get(alias) : null);
    if (value && !(value === 'all' && legacyDefaults.includes(key)) && (key !== 'sourceKind' || isProductSource(value))) {
      result[key] = value;
    }
  }
  const time = params.get('time');
  if (time && (Object.hasOwn(presetMinutes, time) || time === 'custom' && (result.timeFrom || result.timeTo))) result.time = time;
  const page = params.get('page');
  if (page && /^[1-9]\d*$/.test(page) && Number(page) > 1 && Number.isSafeInteger(Number(page) * 100)) result.page = page;
  const size = params.get('size');
  if (size === '50' || size === '100') result.size = size;
  return result;
}

export function hasTracePageFilters(filters: TracePageFilters): boolean {
  return (filters.ownership ?? 'user') !== 'all' ||
    Object.entries(filters).some(([key, value]) => !['ownership', 'page', 'size'].includes(key) && !!value);
}

export function resolveTracePageFilters({ time, page: _page, size: _size, ...filters }: TracePageFilters, now: number): TraceFilters {
  const { scope, ownership } = filters;
  const end = time === 'custom' && filters.timeTo ? Date.parse(filters.timeTo) : NaN;
  const exclusiveEnd = new Date(end + 1);
  return {
    ...filters, scope: !scope || scope === 'root' ? 'main' : scope,
    ownership: ownership === 'all' ? undefined : ownership ?? 'user',
    ...(Number.isFinite(exclusiveEnd.valueOf()) ? { timeTo: exclusiveEnd.toISOString() } : {}),
    ...(time && !filters.timeFrom && !filters.timeTo && Object.hasOwn(presetMinutes, time)
      ? { timeFrom: new Date(now - presetMinutes[time] * 60_000).toISOString() } : {}),
  };
}

export type ExecutionTag = Pick<TraceTag, 'id' | 'name' | 'kind' | 'color'>;

export interface TraceRun {
  executionId: string;
  taskId?: string;
  traceId?: string;
  spanId?: string;
  isSubagent?: boolean;
  subagentName?: string;
  subagentType?: string;
  timestamp: string;
  platform?: string;
  agentName?: string;
  agentLabel?: string;
  input?: string;
  output?: string;
  status: string;
  traceStatus?: string;
  anomaly?: 'normal' | 'detecting' | 'abnormal';
  observedIp?: string;
  traceUser?: string;
  traceHost?: string;
  framework?: string;
  sourceKind?: string;
  agents?: readonly string[];
  skills?: readonly string[];
  latencyMs?: number;
  tokens?: number;
  tags?: ExecutionTag[];
}

export function traceAgentLabel(item: TraceRun, t: Translate): string {
  const name = item.agentLabel || item.agentName || item.agents?.[0];
  const harness = experimentHarness(item.framework) || experimentHarness(item.platform);
  if (name && harness === 'xiaoo' && experimentAgentName(harness, name.trim()) === 'xiaoo') {
    return t('tracePage.xiaooDefaultAgent');
  }
  return name || item.framework || item.platform || '—';
}

export function traceListSelectionId(item: TraceRun): string | undefined {
  if (!item.traceId) return undefined;
  return item.isSubagent && item.spanId ? item.traceId + ':' + item.spanId : item.traceId;
}

export interface TraceFilterOptions {
  frameworks: string[];
  sources: string[];
  agents: string[];
  users?: string[];
  hosts?: string[];
}

const traceFacetColumns = ['skill', 'subagentType', 'framework', 'sourceKind', 'agentName', 'model'] as const;
export type TraceFacetColumn = typeof traceFacetColumns[number];
export interface TraceFacetValue { value: string; count: number }

export function isTraceFacetColumn(column: string): column is TraceFacetColumn {
  return traceFacetColumns.some(value => value === column);
}

export interface TraceListStatistics {
  total: number;
  failedCount: number;
  avgLatencyMs: number;
  toolErrorRate: number;
}

function filterParams(filters: TraceExecutionFilters, inclusiveEnd: boolean) {
  const params = new URLSearchParams();
  const { timeFrom, timeTo } = filters;
  if ((timeFrom && !Number.isFinite(Date.parse(timeFrom))) || (timeTo && !Number.isFinite(Date.parse(timeTo))) ||
      (timeFrom && timeTo && (Date.parse(timeFrom) > Date.parse(timeTo) ||
        (!inclusiveEnd && Date.parse(timeFrom) === Date.parse(timeTo))))) {
    throw createUiError("web.errors.traceOperations.traceTimeRange", "WEB_TRACE_TIME_RANGE");
  }
  for (const key of traceFilterKeys) {
    const value = filters[key]?.trim();
    if (!value) continue;
    if (key === 'filters') params.set(key, JSON.stringify(parseTraceClauses(value)));
    else params.set(key, key === 'timeFrom' || key === 'timeTo' ? new Date(value).toISOString() : value);
  }
  if (filters.view) params.set('view', filters.view);
  for (const name of filters.agentNames ?? []) params.append('agentNames', name);
  for (const harness of filters.agentHarnesses ?? []) params.append('agentHarnesses', harness);
  return params;
}

export function traceFilterParams(filters: TraceExecutionFilters) {
  return filterParams(filters, false);
}

export function tracePageFilterParams({ time, ...filters }: TracePageFilters) {
  const params = filterParams(filters, time === 'custom');
  if (time) params.set('time', time);
  return params;
}

export function createTraceOperations(transport: typeof fetch = fetch) {
  const observation = (projectId: string) => `/v1/projects/${encodeURIComponent(projectId)}/observation`;
  const tagPath = (projectId: string, executionId: string) =>
    `${observation(projectId)}/executions/${encodeURIComponent(executionId)}/tags`;

  async function executions(projectId: string, params: URLSearchParams, signal?: AbortSignal) {
    const data = await requestJson(transport, `${observation(projectId)}/observation-data?${params}`, signal) as
      { items?: TraceRun[]; nextCursor?: string } | undefined;
    if (!Array.isArray(data?.items)) throw createUiError("web.errors.traceOperations.apiResponseError", "WEB_API_RESPONSE_ERROR");
    return { items: data.items, nextCursor: data.nextCursor };
  }

  async function tags(path: string, signal?: AbortSignal, init?: RequestInit) {
    const response = await requestResponse(transport, path, signal, init);
    const data = await response.json().catch(() => undefined);
    if (!Array.isArray(data?.tags)) throw createUiError("web.errors.traceOperations.apiResponseError.3", "WEB_API_RESPONSE_ERROR");
    return data.tags as ExecutionTag[];
  }
  return {
    async list(projectId: string, filters: TraceFilters, cursor?: string, signal?: AbortSignal) {
      const params = traceFilterParams(filters);
      params.set('fields', 'light');
      if (cursor) params.set('cursor', cursor);
      return executions(projectId, params, signal);
    },
    async page(projectId: string, filters: TraceExecutionFilters, page: number, limit: number, signal?: AbortSignal, includeOutput = false) {
      const params = traceFilterParams(filters);
      if (!includeOutput) params.set('fields', 'light');
      params.set('page', String(page));
      params.set('limit', String(limit));
      return executions(projectId, params, signal);
    },
    async statistics(projectId: string, filters: TraceExecutionFilters, signal?: AbortSignal): Promise<TraceListStatistics> {
      const query = traceFilterParams(filters);
      query.set('summary', 'statistics');
      const data = await requestJson(transport, `${observation(projectId)}/observation-data?${query}`, signal) as
        Partial<TraceListStatistics> | undefined;
      if (typeof data?.total !== 'number' || typeof data.failedCount !== 'number' ||
          typeof data.avgLatencyMs !== 'number' || typeof data.toolErrorRate !== 'number') {
        throw createUiError('web.errors.traceOperations.apiResponseError', 'WEB_API_RESPONSE_ERROR');
      }
      return { total: data.total, failedCount: data.failedCount, avgLatencyMs: data.avgLatencyMs, toolErrorRate: data.toolErrorRate };
    },
    async filterOptions(projectId: string, signal?: AbortSignal): Promise<TraceFilterOptions> {
      const query = new URLSearchParams({ scope: 'all', summary: 'statistics', includeFilterOptions: 'true' });
      const data = await requestJson(transport, `${observation(projectId)}/observation-data?${query}`, signal) as
        { filterOptions?: TraceFilterOptions } | undefined;
      const options = data?.filterOptions;
      if (!options || ![options.frameworks, options.sources, options.agents, options.users ?? [], options.hosts ?? []]
          .every(items => Array.isArray(items) && items.every(value => typeof value === 'string'))) {
        throw createUiError('web.errors.traceOperations.apiResponseError', 'WEB_API_RESPONSE_ERROR');
      }
      return { ...options, sources: options.sources.filter(isProductSource) };
    },
    async facetValues(projectId: string, column: TraceFacetColumn, signal?: AbortSignal): Promise<TraceFacetValue[]> {
      const query = new URLSearchParams({ scope: 'all', facet: 'values', column });
      const data = await requestJson(transport, `${observation(projectId)}/observation-data?${query}`, signal) as
        { values?: TraceFacetValue[] } | undefined;
      if (!Array.isArray(data?.values) || data.values.some(item => typeof item?.value !== 'string' || !item.value ||
          !Number.isSafeInteger(item.count) || item.count < 1)) {
        throw createUiError('web.errors.traceOperations.apiResponseError', 'WEB_API_RESPONSE_ERROR');
      }
      return column === 'sourceKind' ? data.values.filter(item => isProductSource(item.value)) : data.values;
    },
    async findExecution(projectId: string, traceId: string, signal?: AbortSignal) {
      const { items } = await executions(projectId, new URLSearchParams({ traceId, fields: 'light' }), signal);
      const executionId = items.find(item => item.traceId === traceId)?.executionId;
      if (!executionId) throw createUiError("web.errors.traceOperations.traceExecutionNotFound", "WEB_TRACE_EXECUTION_NOT_FOUND");
      return executionId;
    },
    async resolveLegacyTraceHref(projectId: string, query: URLSearchParams, signal?: AbortSignal) {
      const executionId = query.get('executionId')?.trim();
      const taskId = query.get('taskId')?.trim();
      const id = executionId || taskId;
      if (!id) return undefined;
      const key = executionId ? 'executionId' : 'taskId';
      const { items } = await executions(projectId, new URLSearchParams({ [key]: id, fields: 'light' }), signal);
      let item = items.find(row => row[key] === id);
      if (!item && key === 'taskId') {
        const fallback = await executions(projectId, new URLSearchParams({ executionId: id, fields: 'light' }), signal);
        item = fallback.items.find(row => row.executionId === id);
      }
      if (!item) throw createUiError('tracePage.legacyTraceNotFound', 'WEB_TRACE_LEGACY_NOT_FOUND');
      if (!item.traceId) return '/diagnosis?' + new URLSearchParams({ executionId: item.executionId });

      const detail = new URLSearchParams();
      const spanId = (item.isSubagent && item.spanId) || query.get('spanId') || query.get('step');
      if (spanId && /^[0-9a-f]{16}$/.test(spanId)) detail.set('spanId', spanId);
      const workflowTaskId = query.get('workflowTaskId');
      if (item.framework === 'dify' && workflowTaskId?.startsWith('dify:') && workflowTaskId !== id && workflowTaskId !== item.taskId) {
        detail.set('workflowTaskId', workflowTaskId);
      }
      const filters = new URLSearchParams(Object.entries(readTracePageFilters(query)));
      if (filters.size) detail.set('returnFilters', filters.toString());
      return '/trace/' + encodeURIComponent(item.traceId) + (detail.size ? '?' + detail : '');
    },
    tags(projectId: string, executionId: string, signal?: AbortSignal) {
      return tags(tagPath(projectId, executionId), signal);
    },
    addTags(projectId: string, executionId: string, tagIds: string[], signal?: AbortSignal) {
      return tags(tagPath(projectId, executionId), signal,
        { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ tagIds }) });
    },
    replaceTags(projectId: string, executionId: string, tagIds: string[], signal?: AbortSignal) {
      return tags(tagPath(projectId, executionId), signal,
        { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ tagIds }) });
    },
    removeTag(projectId: string, executionId: string, tagId: string, signal?: AbortSignal) {
      return tags(`${tagPath(projectId, executionId)}?${new URLSearchParams({ tagId })}`, signal, { method: 'DELETE' });
    },
  };
}
