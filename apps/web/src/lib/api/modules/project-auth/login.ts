import { clientMessage, createUiError } from '../../../../i18n/client-message';
import { readLoginMode } from './account-transport';
import { requestResponse } from '../../shared/json-request';
import type { Translate } from '../../../../i18n/messages';
import { ApiRequestError, errorMessage } from '../../../shared/errors/api-request';

export type LoginMode = 'project' | 'standalone' | 'organization' | 'idaas_oauth';
type LoginState = 'authenticated' | 'password_setup';
const returnDefault = '/trace';
const origin = 'https://agent-insight.invalid';
const passwordLoginPath = '/v1/auth/apikey';

function safeIdentifier(value: string | null): value is string {
  return !!value && /^[a-z0-9_-]{1,80}$/i.test(value);
}

export function getSafeLoginReturnTo(value?: string | null): string {
  if (!value || !value.startsWith('/') || value.startsWith('//') || /[\\\x00-\x1F\x7F]/.test(value)) return returnDefault;
  try {
    const url = new URL(value, origin);
    if (url.origin !== origin || /%(?:2f|5c|0[0-9a-f]|1[0-9a-f]|7f)/i.test(url.pathname)) return returnDefault;
    const route = decodeURIComponent(url.pathname);
    if (/^\/(?:login|session|v1|config\/password)(?:\/|$)/i.test(route)) return returnDefault;
    return url.pathname + url.search + url.hash;
  } catch {
    return returnDefault;
  }
}

export function expiredLoginPath(location: Pick<Location, 'pathname' | 'search' | 'hash'>) {
  if (location.pathname === '/login') return;
  const returnTo = getSafeLoginReturnTo(location.pathname === '/config/password'
    ? new URLSearchParams(location.search).get('returnTo')
    : location.pathname + location.search + location.hash);
  return '/login?' + new URLSearchParams({ expired: '1', returnTo });
}

export function loginContinuationHref(mode: 'idaas' | 'organization', returnTo?: string | null): string {
  const destination = getSafeLoginReturnTo(returnTo);
  return mode === 'idaas'
    ? '/v1/auth/idaas-oauth/authorize?' + new URLSearchParams({ returnTo: destination })
    : '/v1/auth/organization?' + new URLSearchParams({ continue: '1', returnTo: destination });
}

const callbackMessages: Record<string, [string, string]> = {
  invalid_callback: ['INVALID_CALLBACK', 'web.errors.login.invalidCallback'],
  invalid_state: ['INVALID_STATE', 'web.errors.login.invalidState'],
  authorization_denied: ['AUTHORIZATION_DENIED', 'web.errors.login.authorizationDenied'],
  region_restricted: ['REGION_RESTRICTED', 'web.errors.login.regionRestricted'],
  region_check_unavailable: ['REGION_CHECK_UNAVAILABLE', 'web.errors.login.regionCheckUnavailable'],
};

export function idaasCallbackError(params: URLSearchParams): Error | undefined {
  const reason = params.get('idaasError');
  if (!reason) return;
  const [defaultCode, messageKey] = (Object.hasOwn(callbackMessages, reason) ? callbackMessages[reason] : undefined)
    ?? ['IDAAS_LOGIN_FAILED', 'web.errors.login.idaasLoginFailed'];
  const message = clientMessage(messageKey);
  const reportedCode = params.get('errorCode');
  const code = reportedCode && ['EXTERNAL_LOGIN_STATE_INVALID', 'INVALID_CALLBACK', 'AUTHORIZATION_DENIED',
    'IDAAS_LOGIN_FAILED', 'EXTERNAL_IDENTITY_UNAVAILABLE'].includes(reportedCode) ? reportedCode : defaultCode;
  const errorId = params.get('errorId');
  const requestId = params.get('requestId');
  if (safeIdentifier(errorId) && safeIdentifier(requestId)) {
    return new ApiRequestError(400, { code, message, error_id: errorId, request_id: requestId, retryable: false });
  }
  return new Error(`${message} · ${code}`);
}

function loginFailure(error: ApiRequestError): Error {
  const message = error.status === 429 ? clientMessage('web.errors.login.rateLimited') :
    error.status === 401 ? clientMessage('web.errors.login.invalidCredential') :
    error.status === 403 ? clientMessage('web.errors.login.forbidden') : clientMessage('web.errors.login.failed');
  const { code, error_id, request_id, retryable } = error.details;
  const safeCode = safeIdentifier(code) ? code : 'WEB_LOGIN_FAILED';
  if (!safeIdentifier(error_id) || !safeIdentifier(request_id)) return new Error(`${message} · ${safeCode}`);
  return new ApiRequestError(error.status, { code: safeCode, message, error_id, request_id, retryable });
}

export function formatLoginError(failure: unknown, translate: Translate, mode?: LoginMode): string {
  if (!(failure instanceof ApiRequestError)) return errorMessage(failure);
  const { code, error_id, request_id } = failure.details;
  const accountMessage = mode === 'standalone' && (failure.status === 401 ? 'login.invalidCredentials'
    : failure.status === 429 ? 'login.tooManyAttempts' : undefined);
  const message = accountMessage ? translate(accountMessage)
    : code === 'AUTH_REQUIRED' ? translate('web.errors.login.invalidCredential')
      : code === 'PROJECT_FORBIDDEN' ? translate('web.errors.login.projectForbidden') : failure.message;
  return translate('web.errors.request.details', { message, code, errorId: error_id, requestId: request_id });
}

function unreadable() {
  return createUiError("web.errors.login.apiResponseError", "WEB_API_RESPONSE_ERROR");
}

export function createLoginClient(
  transport: typeof fetch = fetch, protocol = globalThis.location?.protocol,
) {
  async function login(path: string, signal?: AbortSignal, init?: RequestInit): Promise<LoginState> {
    if (path !== passwordLoginPath && protocol !== 'https:') {
      throw createUiError("web.errors.login.httpsRequired", "WEB_HTTPS_REQUIRED");
    }
    try {
      const response = await requestResponse(transport, path, signal, init);
      const data = await response.json().catch(() => undefined);
      if (data?.state !== 'authenticated' && data?.state !== 'password_setup') throw unreadable();
      return data.state;
    } catch (error) {
      throw error instanceof ApiRequestError ? loginFailure(error) : error;
    }
  }

  return {
    async mode(signal?: AbortSignal): Promise<LoginMode> {
      const data = await readLoginMode(transport, signal);
      if (data?.mode !== 'project' && data?.mode !== 'standalone' && data?.mode !== 'organization' && data?.mode !== 'idaas_oauth') throw unreadable();
      return data.mode;
    },
    projectToken(token: string, signal?: AbortSignal) {
      return requestResponse(transport, '/session', signal, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ token }),
      });
    },
    password(username: string, password: string, signal?: AbortSignal) {
      return login(passwordLoginPath, signal, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username, password }),
      });
    },
    organization(signal?: AbortSignal) {
      return login('/v1/auth/organization', signal);
    },
    async submitExternalFixture(state: string, username: string, password: string, signal?: AbortSignal) {
      if (protocol !== 'https:') throw createUiError("web.errors.login.httpsRequired", "WEB_HTTPS_REQUIRED");
      try {
        const response = await requestResponse(transport, '/v1/auth/external-login-fixture', signal, {
          method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ state, username, password }),
        });
        const data = await response.json().catch(() => undefined);
        if (typeof data?.callback !== 'string' ||
            !/^\/v1\/auth\/(?:organization|idaas-oauth\/callback)\?[a-z0-9_=&-]+$/i.test(data.callback)) throw unreadable();
        return data.callback as string;
      } catch (error) {
        throw error instanceof ApiRequestError ? loginFailure(error) : error;
      }
    },
    completeIdaas(signal?: AbortSignal) {
      return login('/v1/auth/idaas-oauth/complete', signal, { method: 'POST' });
    },
  };
}
