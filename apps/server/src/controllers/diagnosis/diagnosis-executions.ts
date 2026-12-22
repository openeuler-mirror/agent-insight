import type { IncomingMessage, ServerResponse } from 'node:http';
import type { DiagnosisExecutionQueryService } from '../../../../../packages/core/diagnosis/interfaces/diagnosis-execution-query-service';
import { diagnosisError } from '../../../../../packages/core/diagnosis/validation/diagnosis-input';
import { parseObservedExecutionQuery } from '../../http/modules/observation/observation-query';
import { json, type ProjectRequest } from '../../http/shared/project-request';
export function createDiagnosisExecutionController(service: DiagnosisExecutionQueryService, authorize: ProjectRequest) {
  return async (req: IncomingMessage, res: ServerResponse, url: URL, requestId: string) => {
    const match = /^\/v1\/projects\/([a-zA-Z0-9_-]+)\/diagnosis\/executions$/.exec(url.pathname);
    if (!match || req.method !== 'GET') return false;
    const context = await authorize(req, match[1], requestId);
    const diagnosis = url.searchParams.get('diagnosis') ?? 'all';
    if (diagnosis !== 'all' && diagnosis !== 'unreviewed') throw diagnosisError('DIAGNOSIS_INVALID_INPUT', 'invalid-input', 'Use a supported diagnosis filter.');
    json(res, 200, await service.list(context, { ...parseObservedExecutionQuery(url.searchParams), diagnosis }));
    return true;
  };
}
