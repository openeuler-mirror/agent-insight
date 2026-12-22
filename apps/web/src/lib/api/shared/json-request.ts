import { createUiError } from '../../../i18n/client-message';
import { ApiRequestError, type ApiError } from '../../shared/errors/api-request';

export async function requestResponse(
  transport: typeof fetch, path: string, signal?: AbortSignal, init?: RequestInit,
): Promise<Response> {
  let response: Response;
  try {
    response = await transport(path, { ...init, credentials: 'same-origin', cache: 'no-store', redirect: 'error', signal });
  } catch (error) {
    if (signal?.aborted) throw error;
    throw createUiError("web.errors.jsonRequest.networkUnavailable", "WEB_NETWORK_UNAVAILABLE");
  }

  if (!response.ok) {
    const details: Partial<ApiError> | undefined = await response.json().catch(() => undefined);
    if (typeof details?.code === 'string' && typeof details.error_id === 'string' &&
        typeof details.request_id === 'string' && typeof details.message === 'string') {
      throw ApiRequestError.fromResponse(response.status, details as ApiError, signal);
    }
    throw createUiError("web.errors.jsonRequest.apiResponseError", "WEB_API_RESPONSE_ERROR", { status: response.status });
  }
  return response;
}

export async function requestJson(transport: typeof fetch, path: string, signal?: AbortSignal): Promise<unknown> {
  return (await requestResponse(transport, path, signal)).json().catch(() => undefined);
}
