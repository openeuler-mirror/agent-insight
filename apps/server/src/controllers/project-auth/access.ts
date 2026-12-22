import type { IncomingMessage, ServerResponse } from 'node:http';
import { ApplicationError } from '../../../../../packages/core/foundation/common/errors/runtime';
import type { AccessService } from '../../../../../packages/core/project-auth/interfaces/access-service';
import type { ProjectMembershipService } from '../../../../../packages/core/project-auth/interfaces/project-membership-service';
import { json, readJsonBody, type ProjectRequest } from '../../http/shared/project-request';

const invalid = () => new ApplicationError({ code: 'PROJECT_ACCESS_INVALID', category: 'invalid-input',
  safeMessage: 'Invalid project access request.', retryable: false });

export function createAccessController(access: AccessService, authorize: ProjectRequest, membership?: ProjectMembershipService) {
  return async (req: IncomingMessage, res: ServerResponse, url: URL, requestId: string) => {
    const match = /^\/v1\/projects\/([a-zA-Z0-9_-]+)\/access\/(identity|access-checks|members)$/.exec(url.pathname);
    if (!match) return false;
    const [, projectId, operation] = match;
    if (operation === 'identity' && req.method === 'GET') {
      const context = await authorize(req, projectId, requestId);
      json(res, 200, access.getIdentity(context));
      return true;
    }
    if (!membership) return false;
    if (operation === 'access-checks' && req.method === 'POST') {
      const context = await authorize(req, projectId, requestId);
      const data = await readJsonBody(req, 8192, 'PROJECT_ACCESS');
      if (!data || typeof data !== 'object' || Object.keys(data).length !== 2 || !('action' in data) || !('resourceId' in data) ||
          typeof data.action !== 'string' || !data.action.trim() || typeof data.resourceId !== 'string' || !data.resourceId.trim()) throw invalid();
      json(res, 200, await membership.checkAccess(context, { action: data.action, resourceId: data.resourceId }));
      return true;
    }
    if (operation === 'members' && req.method === 'GET') {
      const context = await authorize(req, projectId, requestId);
      const limit = Number(url.searchParams.get('limit') ?? '50');
      const cursor = url.searchParams.get('cursor') ?? undefined;
      if (!Number.isInteger(limit) || limit < 1 || limit > 200 || cursor === '') throw invalid();
      json(res, 200, await membership.listMembers(context, { limit, cursor }));
      return true;
    }
    return false;
  };
}
