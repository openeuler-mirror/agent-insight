import { createTranslator, LOCALE_PREFERENCE, parseLocale } from '../../i18n/messages';
import type { Logger } from '../../../../../packages/core/foundation/common/logging/logger';
import { randomUUID } from 'node:crypto';

interface SessionOptions { apiUrl: string; projectId: string; transport?: typeof fetch; logger?: Logger }

function failure(code: string, message: string, status: number, logger?: Logger): Response {
  const details = { code, message, error_id: randomUUID(), request_id: randomUUID(), retryable: status >= 500 };
  logger?.log(status >= 500 ? 'error' : 'warn', 'Session request failed',
    { module: 'web.session', errorId: details.error_id, requestId: details.request_id, code }, { httpStatus: status });
  return Response.json(details, { status, headers: { 'cache-control': 'no-store' } });
}

export async function exchangeSession(request: Request, options: SessionOptions): Promise<Response> {
  const reject = (code: string, message: string, status: number) => failure(code, message, status, options.logger);
  const cookieLocale = request.headers.get('cookie')?.split(';').map(cookie => cookie.trim())
    .find(cookie => cookie.startsWith(LOCALE_PREFERENCE + '='))?.slice(LOCALE_PREFERENCE.length + 1);
  const t = createTranslator(parseLocale(cookieLocale) ?? 'zh');
  const incoming = new URL(request.url);
  // Next can normalize its internal URL to localhost; CSRF must use the actual incoming host.
  const host = request.headers.get('host') ?? incoming.host;
  let sameOrigin = false;
  try {
    const origin = new URL(request.headers.get('origin') ?? '');
    sameOrigin = origin.host === host && origin.protocol === incoming.protocol;
  } catch {}
  if (!sameOrigin) return reject('FORBIDDEN', t("web.errors.session.message"), 403);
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
  if (typeof token !== 'string' || !token.length || token.length > 4096 || !/^[\x21-\x7e]+$/.test(token) || /[;,]/.test(token)) return reject('INVALID_INPUT', t("web.errors.session.message.6"), 422);
  try {
    const response = await (options.transport ?? fetch)(`${options.apiUrl.replace(/\/$/, '')}/v1/projects/${encodeURIComponent(options.projectId)}/access/identity`, {
      headers: { authorization: `Bearer ${token}` }, cache: 'no-store', signal: AbortSignal.timeout(10000), redirect: 'error',
    });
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
