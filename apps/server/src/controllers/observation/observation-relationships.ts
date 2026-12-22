import type { IncomingMessage, ServerResponse } from 'node:http';
import { parseCollaborationBinding, parseCollaborationEvent } from '../../../../../packages/core/observation/validation/observation-relationship-input';
import { observationError } from '../../../../../packages/core/observation/validation/observation-errors';
import type { ReportedCollaborationsService } from '../../../../../packages/core/observation/interfaces/observation-relationships-service';
import { json, readJsonPayload, type ProjectRequest } from '../../http/shared/project-request';

function invalid() {
  return observationError('OBSERVATION_RELATIONSHIP_INVALID', 'invalid-input', 'Provide valid source, record and pagination values.');
}

function required(value: unknown): string {
  if (typeof value !== 'string' || !value.trim()) throw invalid();
  return value;
}
function pathId(value: string): string {
  try { return required(decodeURIComponent(value)); } catch { throw invalid(); }
}
function number(value: string | null, fallback: number, min: number, max: number) {
  const n = value === null ? fallback : Number(value);
  if (!Number.isInteger(n) || n < min || n > max) throw invalid();
  return n;
}

export function createObservationRelationshipsController(
  service: ReportedCollaborationsService, authorize: ProjectRequest, maxBodyBytes: number,
  authorizeCapture: ProjectRequest = authorize,
) {
  async function readBody(req: IncomingMessage) {
    const body = await readJsonPayload(req, maxBodyBytes, {
      unsupportedMedia: () => observationError('OBSERVATION_RELATIONSHIP_MEDIA_UNSUPPORTED', 'unsupported-media', 'Provide a JSON request body.'),
      tooLarge: () => observationError('OBSERVATION_RELATIONSHIP_PAYLOAD_TOO_LARGE', 'payload-too-large', 'The relationship request exceeds the size limit.'),
    });
    try {
      const payload: unknown = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(body));
      if (payload && typeof payload === 'object' && !Array.isArray(payload)) {
        return payload as Record<string, unknown>;
      }
    } catch { throw invalid(); }
    throw invalid();
  }
  return async (req: IncomingMessage, res: ServerResponse, url: URL, requestId: string) => {
    const input = req.method === 'POST' &&
      /^\/v1\/projects\/([a-zA-Z0-9_-]+)\/observation\/ingest\/collaborations\/(events|sessions)$/.exec(url.pathname);
    if (input) {
      const [, projectId, route] = input;
      if (!req.headers.authorization) throw observationError('AUTH_REQUIRED', 'unauthenticated', 'Provide an authorized capture credential.');
      const context = await authorizeCapture(req, projectId, requestId);
      const body = await readBody(req);
      if (route === 'events') {
        const result = await service.recordCollaboration(context, parseCollaborationEvent(body));
        json(res, result.result === 'created' ? 201 : 200, result);
      } else {
        const result = await service.bindCollaboration(context, parseCollaborationBinding(body));
        json(res, result.result === 'created' ? 201 : 200, result);
      }
      return true;
    }
    const match = /^\/v1\/projects\/([a-zA-Z0-9_-]+)\/observation\/collaborations(?:\/([^/]+))?$/.exec(url.pathname);
    if (!match) return false;
    const [, projectId, collaboration] = match;
    const isRelink = collaboration === 'relink';
    if (req.method !== (isRelink ? 'POST' : 'GET')) return false;
    const context = await authorize(req, projectId, requestId);
    const q = url.searchParams;
    if (isRelink) {
      json(res, 200, await service.relinkCollaboration(context, required((await readBody(req)).collaborationId)));
    } else if (collaboration) {
      json(res, 200, await service.getCollaboration(context, pathId(collaboration), {
        offset: number(q.get('offset'), 0, 0, 10_000_000), limit: number(q.get('limit'), 100, 1, 100),
      }));
    } else {
      json(res, 200, await service.listCollaborations(context, {
        cursor: q.get('cursor') ?? undefined, limit: number(q.get('limit'), 50, 1, 100),
      }));
    }
    return true;
  };
}
