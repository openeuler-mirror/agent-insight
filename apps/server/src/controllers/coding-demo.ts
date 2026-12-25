import type { IncomingMessage, ServerResponse } from 'node:http';
import { z } from 'zod';
import { ApplicationError } from '../../../../packages/core/foundation/common/errors/runtime';
import type { CodingDemoService } from '../../../../packages/core/coding-demo/interfaces/coding-demo-service';
import { DEMO_STEPS } from '../../../../packages/core/coding-demo/interfaces/types';
import { json, readJsonPayload, type ProjectRequest } from '../http/shared/project-request';

const session = /^\/v1\/platform\/coding-demo\/sessions\/(demo_[a-f0-9]{24})(\/actions)?$/;
const createInput = z.object({ clientId: z.string().regex(/^[A-Za-z0-9_.-]{1,128}$/).optional() }).strict();
const actionInput = z.union([
  z.object({ type: z.enum(['run', 'confirm', 'skip']), step: z.enum(DEMO_STEPS) }).strict(),
  z.object({ type: z.literal('reset'), deleteTraces: z.boolean(), confirm: z.boolean() }).strict(),
]);

const invalid = (category: 'invalid-input' | 'unsupported-media' | 'payload-too-large') => new ApplicationError({
  code: 'CODING_DEMO_REQUEST_INVALID', category, safeMessage: 'Invalid Coding Demo request.', retryable: false,
});

async function input<Value>(req: IncomingMessage, schema: z.ZodType<Value>) {
  const bytes = await readJsonPayload(req, 4096, {
    unsupportedMedia: () => invalid('unsupported-media'),
    tooLarge: () => invalid('payload-too-large'),
  });
  try { return schema.parse(JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes))); }
  catch { throw invalid('invalid-input'); }
}

type Download = { bytes: Buffer; filename: string };
export function createCodingDemoController(service: CodingDemoService, authorize: ProjectRequest, projectId: string,
  downloads: Readonly<Record<string, Download>>) {
  const prefix = '/v1/platform/coding-demo';
  return async (req: IncomingMessage, res: ServerResponse, url: URL, requestId: string) => {
    const path = url.pathname;
    if (req.method === 'GET' && path === prefix) {
      json(res, 200, await service.current(await authorize(req, projectId, requestId)));
      return true;
    }
    if (req.method === 'POST' && path === prefix + '/sessions') {
      const context = await authorize(req, projectId, requestId);
      json(res, 201, await service.createSession(context, (await input(req, createInput)).clientId));
      return true;
    }
    const entry = req.method === 'GET' && path.startsWith(prefix + '/downloads/')
      ? downloads[path.slice((prefix + '/downloads/').length)] : undefined;
    if (entry && Buffer.isBuffer(entry.bytes)) {
      await authorize(req, projectId, requestId);
      res.writeHead(200, { 'content-type': 'application/zip', 'cache-control': 'private, no-store',
        'content-disposition': 'attachment; filename="' + entry.filename + '"', 'content-length': entry.bytes.length });
      res.end(entry.bytes);
      return true;
    }
    const match = session.exec(path);
    if (match && (req.method === 'GET' && !match[2] || req.method === 'POST' && match[2])) {
      const context = await authorize(req, projectId, requestId);
      json(res, 200, match[2] ? await service.apply(context, match[1], await input(req, actionInput)) : await service.refresh(context, match[1]));
      return true;
    }
    return false;
  };
}
