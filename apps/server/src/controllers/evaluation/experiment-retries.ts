import type { IncomingMessage, ServerResponse } from 'node:http';
import { experimentError, isOrdinaryExperimentId, parseExperimentRetryKey } from '../../../../../packages/core/evaluation/validation/experiment-input';
import type { ExperimentRetryService } from '../../../../../packages/core/evaluation/interfaces/experiment-retry-service';
import { json, type ProjectRequest } from '../../http/shared/project-request';

export function createExperimentRetryController(service: ExperimentRetryService, authorize: ProjectRequest) {
  return async (req: IncomingMessage, res: ServerResponse, url: URL, requestId: string) => {
    const match = /^\/v1\/projects\/([a-zA-Z0-9_-]+)\/evaluation\/experiments\/([^/]+)\/(cases|results)\/([^/]+)\/retry$/.exec(url.pathname);
    if (req.method !== 'POST' || !match || !isOrdinaryExperimentId(match[2])) return false;
    const [, projectId, experimentId, resource, segment] = match;
    const context = await authorize(req, projectId, requestId);
    const key = parseExperimentRetryKey(req.headers['idempotency-key']);
    let targetId: string;
    try {
      targetId = decodeURIComponent(segment);
    } catch {
      throw experimentError('EXPERIMENT_RETRY_TARGET_INVALID', 'invalid-input', '重试目标编号无效。');
    }
    const target = { kind: resource === 'cases' ? 'case' as const : 'result' as const, id: targetId };
    json(res, 202, await service.retry(context, experimentId, target, key));
    return true;
  };
}
