export interface ApiError {
  code: string;
  error_id: string;
  request_id: string;
  message: string;
  retryable: boolean;
}

export class ApiRequestError extends Error {
  constructor(readonly status: number, readonly details: ApiError) {
    super(details.message);
    this.name = 'ApiRequestError';
  }
}

export interface TraceSummary {
  traceId: string;
  revision: string;
  startedAt: string;
  spanCount: number;
  name: string;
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
  revision: string;
  spans: ObservationSpan[];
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
      throw new Error('连接服务失败，请检查网络后重试。 · WEB_NETWORK_UNAVAILABLE');
    }
    if (!response.ok) {
      const body = await response.json().catch(() => undefined);
      if (body && typeof body.code === 'string' && typeof body.error_id === 'string' && typeof body.request_id === 'string' && typeof body.message === 'string') {
        throw new ApiRequestError(response.status, body as ApiError);
      }
      throw new Error(`服务请求失败（HTTP ${response.status}）。 · WEB_API_RESPONSE_ERROR`);
    }
    return response;
  }

  async function request<T>(path: string, init: RequestInit): Promise<T> {
    const response = await responseFor(path, init);
    return response.json().catch(() => {
      throw new Error('服务返回的数据无法读取。 · WEB_API_RESPONSE_ERROR');
    }) as Promise<T>;
  }
  const base = (projectId: string) => `/v1/projects/${encodeURIComponent(projectId)}/observation/traces`;
  return {
    list(projectId: string, signal?: AbortSignal, cursor?: string) {
      return request<{ items: TraceSummary[]; nextCursor?: string }>(base(projectId) + (cursor ? `?cursor=${encodeURIComponent(cursor)}` : ''), { signal });
    },
    detail(projectId: string, traceId: string, signal?: AbortSignal) {
      return request<TraceDetail>(`${base(projectId)}/${encodeURIComponent(traceId)}`, { signal });
    },
    importTrace(projectId: string, content: string | ArrayBuffer, signal?: AbortSignal) {
      return request<TraceImportResult>(`${base(projectId)}/imports`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: content, signal });
    },
    async exportTrace(projectId: string, traceId: string, signal?: AbortSignal) {
      const response = await responseFor(`${base(projectId)}/${encodeURIComponent(traceId)}/export`, { signal });
      if (!/^application\/json(?:\s*;|$)/i.test(response.headers.get('content-type') ?? '')) {
        throw new Error('服务返回了无效的 Trace 下载格式。 · WEB_API_RESPONSE_ERROR');
      }
      try {
        return await response.blob();
      } catch (error) {
        if (signal?.aborted) throw error;
        throw new Error('Trace 下载未完成，请重试。 · WEB_API_RESPONSE_ERROR');
      }
    },
  };
}

export function errorMessage(error: unknown): string {
  if (error instanceof ApiRequestError) return `${error.message} · ${error.details.code} · 错误编号 ${error.details.error_id} · 请求编号 ${error.details.request_id}`;
  return error instanceof Error ? error.message : '请求未完成，请重试。 · WEB_REQUEST_FAILED';
}
