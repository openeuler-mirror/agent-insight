import type { IncomingMessage, ServerResponse } from 'node:http';
import type { DiagnosisTaskService } from '../../../../../packages/core/diagnosis/interfaces/diagnosis-service';
import { pluginSubmission } from '../../../../../packages/core/diagnosis/validation/diagnosis-plugin-input';
import { diagnosisIdentifier, diagnosisError } from '../../../../../packages/core/diagnosis/validation/diagnosis-input';
import { json, readJsonBody, type ProjectRequest } from '../../http/shared/project-request';

function runId(value: string) {
  try { return diagnosisIdentifier(decodeURIComponent(value), 'run ID'); }
  catch { throw diagnosisError('DIAGNOSIS_INVALID_INPUT', 'invalid-input', 'The diagnosis identifier is invalid.'); }
}

function idempotencyKey(req: IncomingMessage) {
  const key = req.headers['idempotency-key'];
  if (typeof key !== 'string' || key.includes(',') || !/^[\x21-\x7e]{1,256}$/.test(key)) {
    throw diagnosisError('DIAGNOSIS_INVALID_IDEMPOTENCY_KEY', 'invalid-input', 'Submit a valid Idempotency-Key header.');
  }
  return key;
}

export function createDiagnosisRunController(
  service: DiagnosisTaskService & { matchesRunId(id: string): boolean },
  authorize: ProjectRequest,
  maxBytes = 128 * 1024,
) {
  return async (req: IncomingMessage, res: ServerResponse, url: URL, requestId: string) => {
    const match = /^\/v1\/projects\/([a-zA-Z0-9_-]+)\/diagnosis\/runs(?:\/([^/]+)(?:\/(stop|resume|artifacts\/([^/]+)))?)?$/.exec(url.pathname);
    if (!match) return false;
    const [, project, rawId, action, artifact] = match;
    const method = req.method;
    if (rawId && !service.matchesRunId(rawId)) return false;
    const supported = rawId
      ? method === 'GET' && (!action || !!artifact) || method === 'POST' && (action === 'stop' || action === 'resume')
      : ['GET', 'POST', 'DELETE'].includes(method ?? '');
    if (!supported) return false;
    const context = await authorize(req, project, requestId);
    res.setHeader('Cache-Control', 'private, no-store');
    if (!rawId) {
      if (method === 'POST') {
        const key = idempotencyKey(req);
        const input = pluginSubmission(await readJsonBody(req, maxBytes, 'DIAGNOSIS'));
        json(res, 202, await service.startRun(context, input, key));
        return true;
      }
      if (method === 'GET') {
        if ([...url.searchParams.keys()].some(key => !['executionId', 'limit', 'cursor'].includes(key))) {
          throw diagnosisError('DIAGNOSIS_INVALID_INPUT', 'invalid-input', 'Unsupported diagnosis query.');
        }
        const limit = url.searchParams.get('limit');
        json(res, 200, await service.listRuns(context, {
          executionId: url.searchParams.get('executionId') ?? undefined,
          cursor: url.searchParams.get('cursor') ?? undefined,
          limit: limit === null ? undefined : Number(limit),
        }));
        return true;
      }
      const body = await readJsonBody(req, maxBytes, 'DIAGNOSIS');
      if (!body || typeof body !== 'object' || Array.isArray(body) ||
          Object.keys(body).some(key => key !== 'ids') || !Array.isArray((body as { ids?: unknown }).ids)) {
        throw diagnosisError('DIAGNOSIS_INVALID_INPUT', 'invalid-input', 'Select diagnosis run IDs.');
      }
      json(res, 200, await service.deleteRuns(context, (body as { ids: string[] }).ids));
      return true;
    }
    const id = runId(rawId);
    if (artifact) json(res, 200, await service.getArtifact(context, id, artifact));
    else if (action === 'resume') {
      if (!service.resumeRun) throw diagnosisError('DIAGNOSIS_RESUME_UNAVAILABLE', 'conflict', 'Diagnosis resume is unavailable.');
      json(res, 202, await service.resumeRun(context, id, idempotencyKey(req)));
    }
    else if (action === 'stop') json(res, 200, await service.stopRun(context, id));
    else json(res, 200, await service.getRun(context, id));
    return true;
  };
}
