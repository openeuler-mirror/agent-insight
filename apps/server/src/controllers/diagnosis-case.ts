import type { IncomingMessage, ServerResponse } from 'node:http';
import { diagnosisError as caseDiagnosisError } from '../../../../packages/core/diagnosis/diagnosis-input';
import type { CaseDiagnosisService } from '../../../../packages/core/diagnosis/case-diagnosis-service';
import { json, readJsonBody, type ProjectRequest } from '../http/project-request';

const invalid = () => caseDiagnosisError('CASE_DIAGNOSIS_INVALID', 'invalid-input', 'Invalid case diagnosis request.');
function identifier(value: string) {
  try {
    const decoded = decodeURIComponent(value);
    if (decoded && decoded.length <= 256 && !/[\x00-\x20\x7f/]/.test(decoded)) return decoded;
  } catch {}
  throw invalid();
}

export function createCaseDiagnosisController(service: CaseDiagnosisService, authorize: ProjectRequest, maxBytes: number,
  matchesExperiment = (_id: string) => true,
) {
  return async (req: IncomingMessage, res: ServerResponse, url: URL, requestId: string) => {
    const match = /^\/v1\/projects\/([A-Za-z0-9_-]+)\/diagnosis\/experiments\/([^/]+)\/cases\/([^/]+)\/diagnoses$/.exec(url.pathname);
    if (!match || (req.method !== 'GET' && req.method !== 'POST')) return false;
    const context = await authorize(req, match[1], requestId);
    const id = identifier(match[2]);
    if (!matchesExperiment(id)) return false;
    const caseId = identifier(match[3]);
    if (req.method === 'GET') {
      json(res, 200, await service.list(context, id, caseId));
      return true;
    }
    const body = await readJsonBody(req, maxBytes, 'CASE_DIAGNOSIS');
    if (!body || typeof body !== 'object' || !('resultIds' in body) || !Array.isArray(body.resultIds) ||
        (body.resultIds.length > 100 || !body.resultIds.every(value => typeof value === 'string' && value.length > 0 && value.length <= 256)) ||
        new Set(body.resultIds).size !== body.resultIds.length) throw invalid();
    if ('preview' in body && body.preview === true) {
      json(res, 200, await service.preview(context, id, caseId, body.resultIds));
    } else {
      const key = req.headers['idempotency-key'];
      if (typeof key !== 'string' || !key || key.length > 256 || !('expectedInputHash' in body) ||
          typeof body.expectedInputHash !== 'string' || !/^[a-f0-9]{64}$/.test(body.expectedInputHash)) throw invalid();
      json(res, 202, await service.start(context, id, caseId, { resultIds: body.resultIds, expectedInputHash: body.expectedInputHash, key }));
    }
    return true;
  };
}
