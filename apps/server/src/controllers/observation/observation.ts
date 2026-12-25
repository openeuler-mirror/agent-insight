import type { TeamEvidenceService } from '../../../../../packages/core/observation/interfaces/observation-relationships-service';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { observationError } from '../../../../../packages/core/observation/validation/observation-errors';
import type { ObservationService } from '../../../../../packages/core/observation/interfaces/trace-service';
import { json, readJsonPayload, type ProjectRequest } from '../../http/shared/project-request';
import { readOtlpPayload } from '../../http/modules/observation/otlp-json';
import type { ObservedIpResolver } from '../../http/modules/observation/observation-observed-ip';

type Options = { teamEvidence?: TeamEvidenceService; authorize: ProjectRequest; maxBodyBytes: number; observedIp?: ObservedIpResolver };

const payload = (req: IncomingMessage, maxBytes: number) => readJsonPayload(req, maxBytes, {
  unsupportedMedia: () => observationError('TRACE_UNSUPPORTED_MEDIA', 'unsupported-media', '请提交未压缩的 JSON 数据。'),
  tooLarge: () => observationError('TRACE_PAYLOAD_TOO_LARGE', 'payload-too-large', '上传数据超过大小限制。'),
});

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const hexTrace = /^[0-9a-f]{32}$/;

function nativeGraphPage(params: URLSearchParams) {
  const offset = Number(params.get('offset') ?? 0);
  const limit = Number(params.get('limit') ?? 100);
  if (!Number.isSafeInteger(offset) || offset < 0 || !Number.isSafeInteger(limit) || limit < 1 || limit > 100) {
    throw observationError('TRACE_INVALID_PAGE', 'invalid-input', '分页参数格式错误。');
  }
  return { offset, limit };
}

export function createObservationController(app: ObservationService, config: Options) {
  return async (req: IncomingMessage, res: ServerResponse, url: URL, requestId: string) => {
    const match = /^\/v1\/projects\/([a-zA-Z0-9_-]+)\/observation\/(.+)$/.exec(url.pathname);
    if (!match) throw observationError('ROUTE_NOT_FOUND', 'not-found', '请求的接口不存在。');
    const [, projectId, route] = match;
    const context = await config.authorize(req, projectId, requestId);
    const team = /^team-runs\/([a-f0-9]{32})(?:\/(executions|handoffs))?$/.exec(route);
    if (req.method === 'GET' && team && config.teamEvidence) {
      const q = url.searchParams;
      const view = team[2] as 'executions' | 'handoffs' | undefined;
      return json(res, 200, await config.teamEvidence.read(context, team[1], {
        view, subject: q.get('subject') ?? undefined, revision: q.get('revision') ?? undefined,
        limit: Number(q.get('limit') ?? 100), cursor: Number(q.get('cursor') ?? 0),
      }));
    }
    if (req.method === 'POST' && route === 'traces') {
      const key = req.headers['idempotency-key'];
      if (key !== undefined && (typeof key !== 'string' || !/^[!-~]{1,512}$/.test(key))) {
        throw observationError('TRACE_INVALID_RECEIPT_KEY', 'invalid-input', '上报编号格式错误。');
      }
      const { bytes, wire } = await readOtlpPayload(req, config.maxBodyBytes, 'TRACE', {
        protobuf: true, mediaCode: 'TRACE_UNSUPPORTED_MEDIA', sizeCode: 'TRACE_PAYLOAD_TOO_LARGE',
      });
      return json(res, 202, await app.acceptOtlp(context, bytes, key, wire, { observedIp: config.observedIp?.(req) }));
    }
    if (req.method === 'POST' && route === 'traces/imports') {
      return json(res, 201, await app.importTrace(context, await payload(req, config.maxBodyBytes)));
    }
    const snapshot = req.method === 'POST' && /^traces\/([0-9a-f]{32})\/snapshots$/.exec(route);
    if (snapshot) {
      const key = req.headers['idempotency-key'];
      const invalid = () => observationError('TRACE_INVALID_SNAPSHOT', 'invalid-input', '请提供有效的 Trace、版本和操作编号。');
      if (typeof key !== 'string') throw invalid();
      const body = await payload(req, 1024);
      let input: unknown;
      try {
        input = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(body));
      } catch {
        throw invalid();
      }
      if (!input || typeof input !== 'object' || !('revision' in input) || typeof input.revision !== 'string') throw invalid();
      return json(res, 201, await app.freeze(context, snapshot[1], { revision: input.revision }, key));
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
      const parts = route.split('/');
      const [type, id, suffix, extra] = parts;
      if (type === 'traces' && id && hexTrace.test(id)) {
        if (!suffix && !extra) {
          const query = url.searchParams;
          const executionSpanId = query.get('executionSpanId');
          if (executionSpanId !== null) {
            if (!/^[a-f0-9]{16}$/.test(executionSpanId) || [...query].length !== 1) {
              throw observationError('TRACE_INVALID_PAGE', 'invalid-input', 'Invalid Agent execution selection.');
            }
            return json(res, 200, await app.getTraceDetail(context, id, executionSpanId));
          }
          if (['spanLimit', 'spanCursor', 'spanId'].some(key => query.has(key))) {
            const value = query.get('spanLimit') ?? '100';
            const limit = Number(value);
            const cursor = query.get('spanCursor') ?? undefined;
            const focus = query.get('spanId') ?? undefined;
            if (!/^[1-9]\d*$/.test(value) || limit > 100 || (cursor !== undefined && !/^[A-Za-z0-9_-]{1,256}$/.test(cursor)) ||
                (focus !== undefined && !/^[a-f0-9]{16}$/.test(focus))) {
              throw observationError('TRACE_INVALID_PAGE', 'invalid-input', '分页参数格式错误。');
            }
            return json(res, 200, await app.getTraceSpanPage(context, id, { limit, ...(cursor && { cursor }), ...(focus && { focus }) }));
          }
          return json(res, 200, await app.getTraceDetail(context, id));
        }
        if (parts.length === 3 && suffix === 'team-view') {
          return json(res, 200, await app.getTeamTraceView(context, id));
        }
        if (parts.length === 3 && suffix === 'collaboration') {
          return json(res, 200, await app.getNativeCollaboration(context, id, nativeGraphPage(url.searchParams)));
        }
        if (parts.length === 3 && suffix === 'export') {
          const bundle = await app.exportTrace(context, id);
          if (bundle.byteLength > config.maxBodyBytes) {
            throw observationError('TRACE_EXPORT_TOO_LARGE', 'payload-too-large', 'Trace 文件超过导入大小限制，无法打包导出。');
          }
          res.writeHead(200, {
            'Content-Type': 'application/json; charset=utf-8',
            'Content-Disposition': `attachment; filename="trace-${id}.json"`,
            'Content-Length': bundle.byteLength,
            'Cache-Control': 'no-store',
          });
          res.end(bundle);
          return;
        }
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
