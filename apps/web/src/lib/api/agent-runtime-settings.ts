import { clientMessage, createUiError } from '../../i18n/client-message';
import { ApiRequestError, type ApiError } from './observation';

export interface RuntimeSummary {
  id: string;
  label: string;
  version?: string;
  minimumVersion?: string;
  enabled: boolean;
  status: string;
  capabilities: string[];
  reasonCode?: string;
}

export interface RuntimeSettings {
  items: RuntimeSummary[];
  checkedAt: string;
  selectedId: string | null;
  effectiveId: string | null;
  preferenceErrorCode?: string;
}

function responseError() {
  return createUiError("web.errors.agentRuntimeSettings.apiResponseError", "WEB_API_RESPONSE_ERROR");
}

function parseRuntime(runtime: Partial<RuntimeSummary> | null): RuntimeSummary {
  if (typeof runtime?.id !== 'string' || typeof runtime.label !== 'string' ||
      typeof runtime.enabled !== 'boolean' || typeof runtime.status !== 'string' || !Array.isArray(runtime.capabilities) ||
      !runtime.capabilities.every(item => typeof item === 'string')) throw responseError();
  const { id, label, enabled, status, capabilities, version, minimumVersion, reasonCode } = runtime;
  return {
    id, label, enabled, status, capabilities,
    ...(typeof version === 'string' && { version }),
    ...(typeof minimumVersion === 'string' && { minimumVersion }),
    ...(typeof reasonCode === 'string' && { reasonCode }),
  };
}

export function createAgentRuntimeSettingsClient(transport: typeof fetch = fetch) {
  const pathFor = (projectId: string) => `/v1/projects/${encodeURIComponent(projectId)}/platform/agent-runtimes`;

  async function request(path: string, init: RequestInit): Promise<RuntimeSettings> {
    let response: Response;
    try {
      response = await transport(path, { ...init, credentials: 'same-origin', cache: 'no-store', redirect: 'error' });
    } catch (error) {
      if (init.signal?.aborted) throw error;
      throw createUiError("web.errors.agentRuntimeSettings.networkUnavailable", "WEB_NETWORK_UNAVAILABLE");
    }
    const body: unknown = await response.json().catch(() => undefined);
    if (!response.ok) {
      const error = body as Partial<ApiError> | undefined;
      if (typeof error?.code === 'string' && typeof error.error_id === 'string' && typeof error.request_id === 'string' &&
          typeof error.retryable === 'boolean') {
        const message = error.code === 'RUNTIME_SELECTION_UNAVAILABLE' ? clientMessage('web.errors.agent-runtime-settings.selectionUnavailable') : clientMessage('web.errors.agent-runtime-settings.requestFailed');
        throw new ApiRequestError(response.status, { code: error.code, error_id: error.error_id,
          request_id: error.request_id, retryable: error.retryable, message });
      }
      throw createUiError("web.errors.agentRuntimeSettings.apiResponseError.3", "WEB_API_RESPONSE_ERROR", { status: response.status });
    }
    if (!body || typeof body !== 'object') throw responseError();
    const { items, checkedAt, selectedId, effectiveId, preferenceErrorCode } = body as Partial<RuntimeSettings>;
    if (!Array.isArray(items) || typeof checkedAt !== 'string' || (selectedId !== null && typeof selectedId !== 'string') ||
        (effectiveId !== null && typeof effectiveId !== 'string')) throw responseError();
    return { items: items.map(parseRuntime), checkedAt, selectedId, effectiveId,
      ...(typeof preferenceErrorCode === 'string' && { preferenceErrorCode }) };
  }

  return {
    get(projectId: string, refresh = false, signal?: AbortSignal) {
      return request(pathFor(projectId) + (refresh ? '?refresh=true' : ''), { signal });
    },
    setPreference(projectId: string, runtimeId: string | null, signal?: AbortSignal) {
      return request(pathFor(projectId), {
        method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ runtimeId }), signal,
      });
    },
  };
}
