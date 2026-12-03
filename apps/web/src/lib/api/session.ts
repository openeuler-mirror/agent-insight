import { createTranslator, LOCALE_PREFERENCE, parseLocale } from '../../i18n/messages';
import type { Logger } from '../../../../../packages/core/foundation/common/logging/logger';
import { randomUUID } from 'node:crypto';
import { isHttpLoopback } from './account-transport';

interface SessionOptions { apiUrl: string; projectId: string; transport?: typeof fetch; logger?: Logger }

function validSessionToken(token: unknown): token is string {
  return typeof token === 'string' && /^[\x21-\x7e]{1,4096}$/.test(token) && !/[;,]/.test(token);
}

function fetchSessionIdentity(token: string, options: SessionOptions) {
  return (options.transport ?? fetch)(`${options.apiUrl.replace(/\/$/, '')}/v1/projects/${encodeURIComponent(options.projectId)}/access/identity`, {
    headers: { authorization: `Bearer ${token}` }, cache: 'no-store', signal: AbortSignal.timeout(10000), redirect: 'error',
  });
}

export async function traceLoginRedirect(url: Pick<URL, 'pathname' | 'search'>, token: string | undefined, options: SessionOptions) {
  if (validSessionToken(token)) {
    const status = await fetchSessionIdentity(token, options).then(response => response.status, () => undefined);
    if (status !== 401) return;
  }
  return '/login?' + new URLSearchParams({ returnTo: url.pathname + url.search });
}

function failure(code: string, message: string, status: number, logger?: Logger): Response {
  const details = { code, message, error_id: randomUUID(), request_id: randomUUID(), retryable: status >= 500 };
  logger?.log(status >= 500 ? 'error' : 'warn', 'Session request failed',
    { module: 'web.session', errorId: details.error_id, requestId: details.request_id, code }, { httpStatus: status });
  return Response.json(details, { status, headers: { 'cache-control': 'no-store' } });
}

function requestTranslation(request: Request) {
  const cookieLocale = request.headers.get('cookie')?.split(';').map(cookie => cookie.trim())
    .find(cookie => cookie.startsWith(LOCALE_PREFERENCE + '='))?.slice(LOCALE_PREFERENCE.length + 1);
  return createTranslator(parseLocale(cookieLocale) ?? 'zh');
}

function sameOrigin(request: Request): URL | undefined {
  const incoming = new URL(request.url);
  // Next can normalize its internal URL to localhost; CSRF uses the actual incoming host.
  const host = request.headers.get('host') ?? incoming.host;
  try {
    const origin = new URL(request.headers.get('origin') ?? '');
    if (origin.host === host && origin.protocol === incoming.protocol) return origin;
  } catch {
    return undefined;
  }
}

export function clearSession(request: Request, logger?: Logger): Response {
  const origin = sameOrigin(request);
  if (!origin) return failure('FORBIDDEN', requestTranslation(request)('web.errors.session.message'), 403, logger);
  const secure = origin.protocol === 'https:' ? '; Secure' : '';
  const secureAccount = isHttpLoopback(origin.protocol, origin.hostname) ? '' : '; Secure';
  const headers = new Headers({ 'cache-control': 'no-store' });
  headers.append('set-cookie', `obs_session=; Path=/; Max-Age=0; HttpOnly; SameSite=Strict${secure}`);
  headers.append('set-cookie', `ai_account_session=; Path=/; Max-Age=0; HttpOnly; SameSite=Strict${secureAccount}`);
  headers.append('set-cookie', `ai_password_setup=; Path=/v1/auth/password; Max-Age=0; HttpOnly; SameSite=Strict${secureAccount}`);
  return new Response(null, { status: 204, headers });
}

export async function exchangeSession(request: Request, options: SessionOptions): Promise<Response> {
  const reject = (code: string, message: string, status: number) => failure(code, message, status, options.logger);
  const t = requestTranslation(request);
  if (!sameOrigin(request)) return reject('FORBIDDEN', t('web.errors.session.message'), 403);
  if (request.headers.get('content-type')?.split(';')[0].trim() !== 'application/json') return reject('INVALID_INPUT', t("web.errors.session.message.2"), 422);
  let token: unknown;
  try {
    const reader = request.body?.getReader();
    if (!reader) return reject('INVALID_INPUT', t("web.errors.session.message.3"), 422);
    const chunks: Uint8Array[] = [];
    let size = 0;
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > 8192) { await reader.cancel(); return reject('INVALID_INPUT', t("web.errors.session.message.4"), 422); }
      chunks.push(value);
    }
    token = JSON.parse(Buffer.concat(chunks).toString('utf8')).token;
  } catch { return reject('INVALID_INPUT', t("web.errors.session.message.5"), 422); }
  if (!validSessionToken(token)) return reject('INVALID_INPUT', t("web.errors.session.message.6"), 422);
  try {
    const response = await fetchSessionIdentity(token, options);
    if (!response.ok) {
      const body: unknown = await response.json().catch(() => undefined);
      if (body && typeof body === 'object' && 'code' in body && 'error_id' in body && 'request_id' in body && 'message' in body && 'retryable' in body) {
        return Response.json(body, { status: response.status, headers: { 'cache-control': 'no-store' } });
      }
      return reject('UPSTREAM_UNAVAILABLE', t("web.errors.session.message.7"), 503);
    }
    const secure = new URL(request.url).protocol === 'https:' ? '; Secure' : '';
    return Response.json({ connected: true }, { headers: {
      'cache-control': 'no-store',
      'set-cookie': `obs_session=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Strict${secure}`,
    } });
  } catch { return reject('UPSTREAM_UNAVAILABLE', t("web.errors.session.message.8"), 503); }
}
