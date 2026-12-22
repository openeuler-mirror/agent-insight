import type { IncomingMessage, ServerResponse } from 'node:http';
import { observationError } from '../../../../../packages/core/observation/validation/observation-errors';
import { parseExecutionTagIds, parseTraceTagDraft, parseTraceTagId } from '../../../../../packages/core/observation/validation/trace-tag-input';
import type { TraceTagService } from '../../../../../packages/core/observation/interfaces/trace-service';
import { json, readJsonPayload, type ProjectRequest } from '../../http/shared/project-request';

function pathId(segment: string): string {
  try {
    return decodeURIComponent(segment);
  } catch {
    throw observationError('TRACE_TAG_INVALID_PATH', 'invalid-input', 'Invalid resource ID.');
  }
}

export function createTraceTagController(service: TraceTagService, authorize: ProjectRequest, maxBodyBytes: number) {
  async function body(req: IncomingMessage) {
    const bytes = await readJsonPayload(req, maxBodyBytes, {
      unsupportedMedia: () => observationError('TRACE_TAG_MEDIA_UNSUPPORTED', 'unsupported-media', 'Provide a JSON request body.'),
      tooLarge: () => observationError('TRACE_TAG_PAYLOAD_TOO_LARGE', 'payload-too-large', 'The tag request exceeds the size limit.'),
    });
    try {
      return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)) as unknown;
    } catch {
      throw observationError('TRACE_TAG_INVALID_JSON', 'invalid-input', 'Invalid tag JSON.');
    }
  }

  return async (req: IncomingMessage, res: ServerResponse, url: URL, requestId: string) => {
    const match = /^\/v1\/projects\/([a-zA-Z0-9_-]+)\/observation\/(tags(?:\/([^/]+))?|executions\/([^/]+)\/tags|observation-data)$/.exec(url.pathname);
    if (!match) return false;
    const [, projectId, route, tag, execution] = match;
    const method = req.method;
    if (route === 'observation-data') {
      const q = url.searchParams;
      const traceId = q.get('traceId');
      if (method !== 'GET' || !traceId || q.get('fields') !== 'light' || [...q].length !== 2) return false;
      const context = await authorize(req, projectId, requestId);
      const item = await service.findExecutionForTrace(context, traceId);
      json(res, 200, { items: item ? [item] : [] });
      return true;
    }
    if (execution) {
      if (method !== 'GET' && method !== 'POST' && method !== 'PUT' && method !== 'DELETE') return false;
      const context = await authorize(req, projectId, requestId);
      const id = pathId(execution);
      if (method === 'GET') {
        json(res, 200, { tags: await service.listExecutionTags(context, id) });
      } else if (method === 'DELETE') {
        const tags = url.searchParams.getAll('tagId');
        json(res, 200, { tags: await service.removeExecutionTag(context, id, parseTraceTagId(tags.length === 1 ? tags[0] : undefined)) });
      } else {
        const ids = parseExecutionTagIds(await body(req));
        const tags = method === 'POST' ? await service.addExecutionTags(context, id, ids) :
          await service.replaceExecutionTags(context, id, ids);
        json(res, 200, { tags });
      }
      return true;
    }
    if (tag) {
      if (method !== 'PUT' && method !== 'DELETE') return false;
      const context = await authorize(req, projectId, requestId);
      const id = parseTraceTagId(pathId(tag));
      if (method === 'PUT') {
        json(res, 200, await service.updateTag(context, id, parseTraceTagDraft(await body(req))));
      } else {
        await service.deleteTag(context, id);
        res.writeHead(204, { 'Cache-Control': 'no-store' }).end();
      }
      return true;
    }
    if (method !== 'GET' && method !== 'POST') return false;
    const context = await authorize(req, projectId, requestId);
    if (method === 'GET') json(res, 200, { items: await service.listTags(context) });
    else json(res, 201, await service.createTag(context, parseTraceTagDraft(await body(req))));
    return true;
  };
}
