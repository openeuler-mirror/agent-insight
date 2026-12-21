import type { IncomingMessage, ServerResponse } from 'node:http';
import type { FaultModeService } from '../../../../../packages/core/evaluation/interfaces/fault-mode-service';
import { ApplicationError } from '../../../../../packages/core/foundation/common/errors/runtime';
import { json, type ProjectRequest } from '../../http/shared/project-request';

export function createFaultModeController(catalog: FaultModeService, authorize: ProjectRequest) {
  return async (req: IncomingMessage, res: ServerResponse, url: URL, requestId: string) => {
    if (req.method !== 'GET' || url.pathname !== '/v1/platform/reliability/fault-modes') return false;
    const projectId = url.searchParams.get('projectId');
    const platform = url.searchParams.get('platform');
    if (!projectId || !/^[a-zA-Z0-9_-]{1,128}$/.test(projectId) || (platform !== null && !/^[a-z][a-z0-9-]{0,63}$/.test(platform))) {
      throw new ApplicationError({
        code: 'FAULT_MODE_FILTER_INVALID', category: 'invalid-input',
        safeMessage: 'Provide a project and a valid platform filter.', retryable: false,
      });
    }
    const context = await authorize(req, projectId, requestId);
    json(res, 200, await catalog.list(context, platform ?? undefined));
    return true;
  };
}
