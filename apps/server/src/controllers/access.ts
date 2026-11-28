import type { IncomingMessage, ServerResponse } from 'node:http';
import type { AccessService } from '../../../../packages/core/project-auth/access-service';
import { json, type ProjectRequest } from '../http/project-request';

export function createAccessController(access: AccessService, authorize: ProjectRequest) {
  return async (req: IncomingMessage, res: ServerResponse, url: URL, requestId: string) => {
    const match = /^\/v1\/projects\/([a-zA-Z0-9_-]+)\/access\/identity$/.exec(url.pathname);
    if (!match || req.method !== 'GET') return false;
    const context = await authorize(req, match[1], requestId);
    json(res, 200, access.getIdentity(context));
    return true;
  };
}
