import { createUiError } from '../../i18n/client-message';
import { parseTraceClauses } from './trace-clauses';
import { requestJson, requestResponse } from './json-request';
import type { TraceTag } from './version-management';

export const traceFilterKeys = [
  'query', 'timeFrom', 'timeTo', 'tagIds', 'framework', 'agentName', 'skill',
  'sourceKind', 'traceUser', 'ownership', 'scope', 'status', 'anomaly', 'sort', 'dir', 'filters',
] as const;

export type TraceFilters = Partial<Record<typeof traceFilterKeys[number], string>>;
export type ExecutionTag = Pick<TraceTag, 'id' | 'name' | 'kind' | 'color'>;

export interface TraceRun {
  executionId: string;
  traceId?: string;
  timestamp: string;
  platform?: string;
  agentName?: string;
  input?: string;
  status: string;
  traceStatus?: string;
  latencyMs?: number;
  tags?: ExecutionTag[];
}

export function traceFilterParams(filters: TraceFilters) {
  const params = new URLSearchParams();
  const { timeFrom, timeTo } = filters;
  if ((timeFrom && !Number.isFinite(Date.parse(timeFrom))) || (timeTo && !Number.isFinite(Date.parse(timeTo))) ||
      (timeFrom && timeTo && Date.parse(timeFrom) >= Date.parse(timeTo))) {
    throw createUiError("web.errors.traceOperations.traceTimeRange", "WEB_TRACE_TIME_RANGE");
  }
  for (const key of traceFilterKeys) {
    const value = filters[key]?.trim();
    if (!value) continue;
    if (key === 'filters') params.set(key, JSON.stringify(parseTraceClauses(value)));
    else params.set(key, key === 'timeFrom' || key === 'timeTo' ? new Date(value).toISOString() : value);
  }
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
    async findExecution(projectId: string, traceId: string, signal?: AbortSignal) {
      const { items } = await executions(projectId, new URLSearchParams({ traceId, fields: 'light' }), signal);
      const executionId = items.find(item => item.traceId === traceId)?.executionId;
      if (!executionId) throw createUiError("web.errors.traceOperations.traceExecutionNotFound", "WEB_TRACE_EXECUTION_NOT_FOUND");
      return executionId;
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
