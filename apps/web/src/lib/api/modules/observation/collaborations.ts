import { createUiError } from '../../../../i18n/client-message';
import { ApiRequestError, type ApiError } from '../../../shared/errors/api-request';

export interface CollaborationSummary {
  collaborationId: string;
  eventCount: number;
  sourceType: string;
  sourceRef?: string | null;
  createdAt?: string;
  updatedAt?: string;
}

export interface CollaborationNode {
  sessionId: string;
  name: string;
  traceResolution: string;
  traceId?: string;
  spanId?: string;
  message?: string;
}

export interface CollaborationEvent {
  eventId: string;
  fromSessionId: string;
  toSessionId: string;
  description: string;
  content?: string;
  observedAt?: string;
  receivedAt?: string;
  sources: string[];
  fromLocator?: unknown;
  fromAnchor: {
    status: string;
    message?: string;
    spanId?: string;
    position?: { interactionIndex: number };
    candidates?: unknown[];
    orderIndex?: number;
  };
}

export interface CollaborationPage {
  collaborationId: string;
  nodes: CollaborationNode[];
  events: CollaborationEvent[];
  automaticEvents: CollaborationEvent[];
  total: number;
  nextOffset: number | null;
  resolutionComplete: boolean;
}

export function createCollaborationsClient(transport: typeof fetch = fetch) {
  const base = (projectId: string) => `/v1/projects/${encodeURIComponent(projectId)}/observation/collaborations`;

  async function request<Result>(path: string, signal?: AbortSignal): Promise<Result> {
    let response: Response;
    try {
      response = await transport(path, { credentials: 'same-origin', cache: 'no-store', signal });
    } catch (error) {
      if (signal?.aborted) throw error;
      throw createUiError("web.errors.collaborations.networkUnavailable", "WEB_NETWORK_UNAVAILABLE");
    }
    const body: unknown = await response.json().catch(() => undefined);
    if (!response.ok) {
      const detail = body as Partial<ApiError> | undefined;
      if (typeof detail?.code === 'string' && typeof detail.message === 'string' &&
          typeof detail.error_id === 'string' && typeof detail.request_id === 'string' && typeof detail.retryable === 'boolean') {
        throw ApiRequestError.fromResponse(response.status, detail as ApiError, signal);
      }
      throw createUiError("web.errors.collaborations.apiResponseError", "WEB_API_RESPONSE_ERROR", { status: response.status });
    }
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      throw createUiError("web.errors.collaborations.apiResponseError.3", "WEB_API_RESPONSE_ERROR");
    }
    return body as Result;
  }

  return {
    list(projectId: string, cursor?: string, signal?: AbortSignal) {
      const query = new URLSearchParams({ limit: '50' });
      if (cursor) query.set('cursor', cursor);
      return request<{ items: CollaborationSummary[]; nextCursor: string | null }>(`${base(projectId)}?${query}`, signal);
    },
    detail(projectId: string, collaborationId: string, offset = 0, signal?: AbortSignal) {
      const query = new URLSearchParams({ offset: String(offset), limit: '100' });
      return request<CollaborationPage>(`${base(projectId)}/${encodeURIComponent(collaborationId)}?${query}`, signal);
    },
    native(projectId: string, traceId: string, offset = 0, signal?: AbortSignal) {
      const query = new URLSearchParams({ offset: String(offset), limit: '100' });
      const path = `/v1/projects/${encodeURIComponent(projectId)}/observation/traces/${encodeURIComponent(traceId)}/collaboration`;
      return request<CollaborationPage>(`${path}?${query}`, signal);
    },
  };
}
