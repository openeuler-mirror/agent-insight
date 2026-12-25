import type { IncomingMessage, ServerResponse } from 'node:http';
import {
  feedbackError, feedbackId, parseExperimentComment, parseExperimentCommentScope, parseHumanScoreChange,
} from '../../../../../packages/core/evaluation/validation/experiment-feedback-input';
import type { ExperimentFeedbackService } from '../../../../../packages/core/evaluation/interfaces/experiment-feedback-service';
import { json, readJsonPayload, type ProjectRequest } from '../../http/shared/project-request';

function pathId(value: string) {
  try {
    return feedbackId(decodeURIComponent(value));
  } catch (error) {
    if (!(error instanceof URIError)) throw error;
    throw feedbackError('EXPERIMENT_FEEDBACK_INVALID_ID', 'invalid-input', '反馈目标编号无效。');
  }
}

function commentScope(params: URLSearchParams) {
  const cases = params.getAll('caseId');
  const results = params.getAll('resultId');
  if (cases.length > 1 || results.length > 1) {
    throw feedbackError('EXPERIMENT_FEEDBACK_INVALID', 'invalid-input', '请选择一个评论范围。');
  }
  return parseExperimentCommentScope(cases[0], results[0]);
}

export function createExperimentFeedbackController(
  service: ExperimentFeedbackService, authorize: ProjectRequest, maxBodyBytes: number, ownsExperiment: (id: string) => boolean,
) {
  async function read(req: IncomingMessage) {
    const bytes = await readJsonPayload(req, maxBodyBytes, {
      unsupportedMedia: () => feedbackError('EXPERIMENT_FEEDBACK_MEDIA_UNSUPPORTED', 'unsupported-media', '请提交未压缩的 JSON 数据。'),
      tooLarge: () => feedbackError('EXPERIMENT_FEEDBACK_BODY_TOO_LARGE', 'payload-too-large', '反馈请求超过大小限制。'),
    });
    try {
      return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)) as unknown;
    } catch {
      throw feedbackError('EXPERIMENT_FEEDBACK_INVALID_JSON', 'invalid-input', '反馈请求不是有效的 JSON。');
    }
  }

  return async (req: IncomingMessage, res: ServerResponse, url: URL, requestId: string) => {
    const match = /^\/v1\/projects\/([a-zA-Z0-9_-]+)\/evaluation\/experiments\/([^/]+)\/(results|comments)(?:\/([^/]+))?$/.exec(url.pathname);
    if (!match) return false;
    const [, projectId, id, resource, item] = match;
    const operation = req.method + ' ' + resource + (item ? '/item' : '');
    if (!['PATCH results/item', 'GET comments', 'POST comments', 'DELETE comments/item'].includes(operation)) return false;
    const experimentId = pathId(id);
    if (!ownsExperiment(experimentId)) return false;
    const context = await authorize(req, projectId, requestId);
    if (operation === 'PATCH results/item') {
      json(res, 200, await service.updateHumanScore(context, experimentId, pathId(item), parseHumanScoreChange(await read(req))));
    } else if (operation === 'GET comments') {
      json(res, 200, await service.listComments(context, experimentId, commentScope(url.searchParams)));
    } else if (operation === 'POST comments') {
      const { scope, body } = parseExperimentComment(await read(req));
      json(res, 201, await service.createComment(context, experimentId, scope, body));
    } else {
      await service.deleteComment(context, experimentId, pathId(item));
      res.writeHead(204, { 'Cache-Control': 'no-store' }).end();
    }
    return true;
  };
}
