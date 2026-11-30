import type { IncomingMessage, ServerResponse } from 'node:http';
import { requestObject, requestText } from '../../../../packages/core/evaluation/evaluation-request-input';
import { isOrdinaryExperimentId } from '../../../../packages/core/evaluation/experiment-input';
import type { ExperimentManagementReader } from '../../../../packages/core/evaluation/experiment-management-service';
import { json, type ProjectRequest } from '../http/project-request';
import { evaluationPage, readEvaluationRequest } from './evaluation-requests';
import type { ExperimentFeedbackService } from '../../../../packages/core/evaluation/experiment-feedback-service';
import type { ExperimentService } from '../../../../packages/core/evaluation/experiment-service';

export function createExperimentManagementController(
  reader: ExperimentManagementReader, authorize: ProjectRequest, feedback?: Pick<ExperimentFeedbackService, 'withScoreAdjustments'>,
  changes?: { rename: ExperimentService['rename']; maxBytes: number },
) {
  return async (req: IncomingMessage, res: ServerResponse, url: URL, requestId: string) => {
    const match = /^\/v1\/projects\/([a-zA-Z0-9_-]+)\/evaluation\/experiments\/([^/]+)$/.exec(url.pathname);
    if (!match || !isOrdinaryExperimentId(match[2]) || req.method !== 'GET' && !(req.method === 'PATCH' && changes)) return false;
    const context = await authorize(req, match[1], requestId);
    if (req.method === 'PATCH' && changes) {
      const { name } = requestObject(await readEvaluationRequest(req, changes.maxBytes), ['name']);
      const result = await changes.rename(context, match[2], requestText(name, 100));
      json(res, 200, { name: result.name });
      return true;
    }
    const caseId = url.searchParams.get('caseId');
    const data = await reader.readCases(context, match[2], caseId === null ? undefined : requestText(caseId), evaluationPage(url.searchParams));
    json(res, 200, feedback ? { ...data, results: await feedback.withScoreAdjustments(context, match[2], data.results) } : data);
    return true;
  };
}
