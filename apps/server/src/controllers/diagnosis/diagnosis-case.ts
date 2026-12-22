import type { IncomingMessage, ServerResponse } from 'node:http';
import { caseDiagnosisRequest, invalidCaseDiagnosis } from '../../../../../packages/core/diagnosis/validation/diagnosis-input';
import type { CaseDiagnosisService } from '../../../../../packages/core/diagnosis/interfaces/case-diagnosis-service';
import { json, readJsonBody, type ProjectRequest } from '../../http/shared/project-request';

function identifier(value: string) {
  try {
    const decoded = decodeURIComponent(value);
    if (decoded && decoded.length <= 256 && !/[\x00-\x20\x7f/]/.test(decoded)) return decoded;
  } catch {}
  throw invalidCaseDiagnosis();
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
    const body = caseDiagnosisRequest(await readJsonBody(req, maxBytes, 'CASE_DIAGNOSIS'), req.headers['idempotency-key']);
    if (body.kind === 'preview') {
      json(res, 200, await service.preview(context, id, caseId, body.resultIds));
    } else {
      json(res, 202, await service.start(context, id, caseId, body.input));
    }
    return true;
  };
}
