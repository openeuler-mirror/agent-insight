import { randomUUID } from 'node:crypto';

interface SessionOptions { apiUrl: string; projectId: string; transport?: typeof fetch }

function failure(code: string, message: string, status: number): Response {
  const details = { code, message, error_id: randomUUID(), request_id: randomUUID(), retryable: status >= 500 };
  console.warn(JSON.stringify({ level: 'warn', module: 'web.session', ...details }));
  return Response.json(details, { status, headers: { 'cache-control': 'no-store' } });
}

export async function exchangeSession(request: Request, options: SessionOptions): Promise<Response> {
  const incoming = new URL(request.url);
  // Next can normalize its internal URL to localhost; CSRF must use the actual incoming host.
  const host = request.headers.get('host') ?? incoming.host;
  let sameOrigin = false;
  try {
    const origin = new URL(request.headers.get('origin') ?? '');
    sameOrigin = origin.host === host && origin.protocol === incoming.protocol;
  } catch {}
  if (!sameOrigin) return failure('FORBIDDEN', '会话请求来源无效', 403);
  if (request.headers.get('content-type')?.split(';')[0].trim() !== 'application/json') return failure('INVALID_INPUT', '请提供访问凭据', 422);
  let token: unknown;
  try {
    const reader = request.body?.getReader();
    if (!reader) return failure('INVALID_INPUT', '请提供访问凭据', 422);
    const chunks: Uint8Array[] = [];
    let size = 0;
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > 8192) { await reader.cancel(); return failure('INVALID_INPUT', '访问凭据过长', 422); }
      chunks.push(value);
    }
    token = JSON.parse(Buffer.concat(chunks).toString('utf8')).token;
  } catch { return failure('INVALID_INPUT', '请提供有效的访问凭据', 422); }
  if (typeof token !== 'string' || !token.length || token.length > 4096 || !/^[\x21-\x7e]+$/.test(token) || /[;,]/.test(token)) return failure('INVALID_INPUT', '访问凭据格式无效', 422);
  try {
    const response = await (options.transport ?? fetch)(`${options.apiUrl.replace(/\/$/, '')}/v1/projects/${encodeURIComponent(options.projectId)}/observation/traces`, {
      headers: { authorization: `Bearer ${token}` }, cache: 'no-store', signal: AbortSignal.timeout(10000), redirect: 'error',
    });
    if (!response.ok) {
      const body: unknown = await response.json().catch(() => undefined);
      if (body && typeof body === 'object' && 'code' in body && 'error_id' in body && 'request_id' in body && 'message' in body && 'retryable' in body) {
        return Response.json(body, { status: response.status, headers: { 'cache-control': 'no-store' } });
      }
      return failure('UPSTREAM_UNAVAILABLE', '暂时无法验证会话，请稍后重试', 503);
    }
    const secure = new URL(request.url).protocol === 'https:' ? '; Secure' : '';
    return Response.json({ connected: true }, { headers: {
      'cache-control': 'no-store',
      'set-cookie': `obs_session=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Strict${secure}`,
    } });
  } catch { return failure('UPSTREAM_UNAVAILABLE', '暂时无法连接服务，请稍后重试', 503); }
}
