import { createHash, timingSafeEqual } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { observationError } from '../../../../packages/core/observation/application/observation';
import type { ObservationService } from '../../../../packages/core/observation/trace-service';

type Options = { projectId: string; token: string; principalId: string; maxBodyBytes: number };

export function json(res: ServerResponse, status: number, body: unknown) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(body));
}

function secretDigest(token: string) {
  return createHash('sha256').update(token).digest();
}

function tokenOf(req: IncomingMessage) {
  if (req.headers.authorization !== undefined) return /^Bearer ([^\s]+)$/i.exec(req.headers.authorization)?.[1];
  const session = req.headers.cookie?.split(';').map(cookie => cookie.trim()).find(cookie => cookie.startsWith('obs_session='))?.slice(12);
  try {
    return session ? decodeURIComponent(session) : undefined;
  } catch {
    return undefined;
  }
}

async function payload(req: IncomingMessage, maxBytes: number): Promise<Buffer> {
  if (!/^application\/json(?:\s*;|$)/i.test(req.headers['content-type'] ?? '') ||
    (req.headers['content-encoding'] && req.headers['content-encoding'] !== 'identity')) {
    throw observationError('TRACE_UNSUPPORTED_MEDIA', 'unsupported-media', '请提交未压缩的 JSON 数据。');
  }
  const tooLarge = () => observationError('TRACE_PAYLOAD_TOO_LARGE', 'payload-too-large', '上传数据超过大小限制。');
  if (Number(req.headers['content-length']) > maxBytes) throw tooLarge();
  const chunks = [];
  let bytes = 0;
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    bytes += chunk.length;
    if (bytes > maxBytes) throw tooLarge();
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const hexTrace = /^[0-9a-f]{32}$/;

export function createObservationController(app: ObservationService, config: Options) {
  const expected = secretDigest(config.token);
  return async (req: IncomingMessage, res: ServerResponse, url: URL, requestId: string) => {
    const match = /^\/v1\/projects\/([a-zA-Z0-9_-]+)\/observation\/(.+)$/.exec(url.pathname);
    if (!match) throw observationError('ROUTE_NOT_FOUND', 'not-found', '请求的接口不存在。');
    const [, projectId, route] = match;
    const token = tokenOf(req);
    if (!token || !timingSafeEqual(secretDigest(token), expected)) {
      throw observationError('AUTH_REQUIRED', 'unauthenticated', '访问凭据无效，请重新连接项目。');
    }
    if (projectId !== config.projectId) throw observationError('PROJECT_FORBIDDEN', 'forbidden', '没有该项目的访问权限。');
    // Cross-site writes must use an explicit Bearer header. Cookies are SameSite=Strict.
    if (!req.headers.authorization && req.headers['sec-fetch-site'] === 'cross-site') {
      throw observationError('PROJECT_FORBIDDEN', 'forbidden', '禁止跨站访问。');
    }
    const context = { projectId, workspaceId: projectId, principalId: config.principalId, requestId };
    if (req.method === 'POST' && route === 'traces') {
      const key = req.headers['idempotency-key'];
      if (key !== undefined && (typeof key !== 'string' || !/^[!-~]{1,512}$/.test(key))) {
        throw observationError('TRACE_INVALID_RECEIPT_KEY', 'invalid-input', '上报编号格式错误。');
      }
      return json(res, 202, await app.acceptOtlp(context, await payload(req, config.maxBodyBytes), key));
    }
    if (req.method === 'POST' && route === 'traces/imports') {
      return json(res, 201, await app.importTrace(context, await payload(req, config.maxBodyBytes)));
    }
    if (req.method === 'GET' && route === 'traces') {
      const cursor = url.searchParams.get('cursor') ?? '';
      const limit = Number(url.searchParams.get('limit') ?? '50');
      if ((cursor && !hexTrace.test(cursor)) || !Number.isInteger(limit) || limit < 1 || limit > 200) {
        throw observationError('TRACE_INVALID_PAGE', 'invalid-input', '分页参数格式错误。');
      }
      return json(res, 200, await app.listTraces(context, { cursor, limit }));
    }
    if (req.method === 'GET') {
      const [type, id, suffix, extra] = route.split('/');
      if (type === 'traces' && id && hexTrace.test(id) && !suffix && !extra) {
        return json(res, 200, await app.getTraceDetail(context, id));
      }
      if (type === 'trace-batches' && id && uuid.test(id) && !extra) {
        if (suffix === 'raw') {
          const raw = await app.getRaw(context, id);
          res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Cache-Control': 'no-store' });
          res.end(raw);
          return;
        }
        if (!suffix) return json(res, 200, await app.getReceipt(context, id));
      }
    }
    throw observationError('ROUTE_NOT_FOUND', 'not-found', '请求的接口不存在。');
  };
}
