import type { IncomingMessage, ServerResponse } from 'node:http';
import { invalidEvaluationRequest, requestObject, requestText } from '../../../../../packages/core/evaluation/validation/evaluation-request-input';
import { isOrdinaryExperimentId } from '../../../../../packages/core/evaluation/validation/experiment-input';
import type { ExperimentCaseQuery, ExperimentManagementReader } from '../../../../../packages/core/evaluation/interfaces/experiment-management-service';
import { json, type ProjectRequest } from '../../http/shared/project-request';
import { evaluationPage, readEvaluationRequest } from './evaluation-requests';
import type { ExperimentFeedbackService } from '../../../../../packages/core/evaluation/interfaces/experiment-feedback-service';
import type { ExperimentService } from '../../../../../packages/core/evaluation/interfaces/experiment-service';
import type { ExperimentWatchService } from '../../../../../packages/core/evaluation/interfaces/experiment-watch-service';

export function experimentCaseQuery(params: URLSearchParams, useDefault = false): ExperimentCaseQuery | undefined {
  const rawPage = params.get('page');
  const rawFocus = params.get('focusCaseId');
  if (!useDefault && rawPage === null && rawFocus === null && !params.has('cursor') && !params.has('limit')) return undefined;
  const query = evaluationPage(params);
  if (query.cursor && (rawPage !== null || rawFocus !== null)) throw invalidEvaluationRequest();
  const page = rawPage === null ? undefined : Number(rawPage);
  if (rawPage !== null && (!/^\d+$/.test(rawPage) || !Number.isSafeInteger(page) || Number(rawPage) < 1)) {
    throw invalidEvaluationRequest();
  }
  return { ...query, page, focusCaseId: rawFocus === null ? undefined : requestText(rawFocus) };
}

export function createExperimentManagementController(
  reader: ExperimentManagementReader, authorize: ProjectRequest, feedback?: Pick<ExperimentFeedbackService, 'withScoreAdjustments'>,
  changes?: { rename: ExperimentService['rename']; stopWatch?: ExperimentWatchService['stop']; maxBytes: number },
) {
  return async (req: IncomingMessage, res: ServerResponse, url: URL, requestId: string) => {
    const match = /^\/v1\/projects\/([a-zA-Z0-9_-]+)\/evaluation\/experiments\/([^/]+)$/.exec(url.pathname);
    if (!match || !isOrdinaryExperimentId(match[2]) || req.method !== 'GET' && !(req.method === 'PATCH' && changes)) return false;
    const context = await authorize(req, match[1], requestId);
    if (req.method === 'PATCH' && changes) {
      const payload = requestObject(await readEvaluationRequest(req, changes.maxBytes), ['name', 'watchMode']);
      if ('watchMode' in payload) {
        if (payload.watchMode !== false || 'name' in payload || !changes.stopWatch) throw invalidEvaluationRequest();
        json(res, 200, await changes.stopWatch(context, match[2]));
        return true;
      }
      const { name } = payload;
      const result = await changes.rename(context, match[2], requestText(name, 100));
      json(res, 200, { name: result.name });
      return true;
    }
    const caseId = url.searchParams.get('caseId');
    const data = await reader.readCases(context, match[2], caseId === null ? undefined : requestText(caseId), experimentCaseQuery(url.searchParams, true));
    json(res, 200, feedback ? { ...data, results: await feedback.withScoreAdjustments(context, match[2], data.results) } : data);
    return true;
  };
}
