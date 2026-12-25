import { createUiError } from '../../../../i18n/client-message';
import { ApiRequestError, type ApiError } from '../../../shared/errors/api-request';

export { ApiRequestError, errorMessage, localizedServiceError, type ApiError } from '../../../shared/errors/api-request';

export interface TraceSummary {
  traceId: string;
  revision: string;
  startedAt: string;
  spanCount: number;
  name: string;
  latencyMs?: number | null;
}

export interface ObservationSpan {
  traceId: string;
  spanId: string;
  parentSpanId?: string;
  name: string;
  startTimeUnixNano: string;
  endTimeUnixNano?: string;
  attributes: Readonly<Record<string, unknown>>;
}

export interface TraceDetail {
  traceId: string;
  rootSpanId?: string;
  revision: string;
  status: 'running' | 'success' | 'failed' | 'interrupted' | 'timed_out';
  displayUserSpan?: ObservationSpan;
  indexing?: boolean;
  spans: ObservationSpan[];
  spanCount?: number;
  latencyMs?: number | null;
  nextSpanCursor?: string;
  summaryTokens?: number;
}

export type TraceImportResult =
  | { rootExecutionId: string; executionCount: number; subagentCount: number; spanCount?: never }
  | { rootExecutionId: string; spanCount: number; executionCount?: never; subagentCount?: never };

export function createObservationClient(transport: typeof fetch = fetch) {
  async function responseFor(path: string, init: RequestInit): Promise<Response> {
    let response: Response;
    try {
      response = await transport(path, { ...init, credentials: 'same-origin', cache: 'no-store' });
    } catch (error) {
      if (init.signal?.aborted) throw error;
      throw createUiError("web.errors.observation.networkUnavailable", "WEB_NETWORK_UNAVAILABLE");
    }
    if (!response.ok) {
      const body = await response.json().catch(() => undefined);
      if (body && typeof body.code === 'string' && typeof body.error_id === 'string' && typeof body.request_id === 'string' && typeof body.message === 'string') {
        throw ApiRequestError.fromResponse(response.status, body as ApiError, init.signal);
      }
      throw createUiError("web.errors.observation.apiResponseError", "WEB_API_RESPONSE_ERROR", { status: response.status });
    }
    return response;
  }

  async function request<T>(path: string, init: RequestInit): Promise<T> {
    const response = await responseFor(path, init);
    return response.json().catch(() => {
      throw createUiError("web.errors.observation.apiResponseError.3", "WEB_API_RESPONSE_ERROR");
    }) as Promise<T>;
  }
  const base = (projectId: string) => `/v1/projects/${encodeURIComponent(projectId)}/observation/traces`;
  return {
    list(projectId: string, signal?: AbortSignal, cursor?: string) {
      return request<{ items: TraceSummary[]; nextCursor?: string }>(base(projectId) + (cursor ? `?cursor=${encodeURIComponent(cursor)}` : ''), { signal });
    },
    detail(projectId: string, traceId: string, signal?: AbortSignal, executionSpanId?: string) {
      const query = executionSpanId ? '?executionSpanId=' + encodeURIComponent(executionSpanId) : '';
      return request<TraceDetail>(`${base(projectId)}/${encodeURIComponent(traceId)}` + query, { signal });
    },
    spanPage(projectId: string, traceId: string, page: { cursor?: string; focus?: string }, signal?: AbortSignal) {
      const params = new URLSearchParams({ spanLimit: '100' });
      if (page.cursor) params.set('spanCursor', page.cursor);
      if (page.focus) params.set('spanId', page.focus);
      return request<TraceDetail>(`${base(projectId)}/${encodeURIComponent(traceId)}?${params}`, { signal });
    },
    importTrace(projectId: string, content: string | ArrayBuffer, signal?: AbortSignal) {
      return request<TraceImportResult>(`${base(projectId)}/imports`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: content, signal });
    },
    async exportTrace(projectId: string, traceId: string, signal?: AbortSignal) {
      const response = await responseFor(`${base(projectId)}/${encodeURIComponent(traceId)}/export`, { signal });
      if (!/^application\/json(?:\s*;|$)/i.test(response.headers.get('content-type') ?? '')) {
        throw createUiError("web.errors.observation.apiResponseError.4", "WEB_API_RESPONSE_ERROR");
      }
      try {
        return await response.blob();
      } catch (error) {
        if (signal?.aborted) throw error;
        throw createUiError("web.errors.observation.apiResponseError.5", "WEB_API_RESPONSE_ERROR");
      }
    },
  };
}
