import type { IncomingMessage, ServerResponse } from 'node:http';
import { ApplicationError } from '../../../../packages/core/foundation/common/errors/runtime';
import type { AccessService } from '../../../../packages/core/project-auth/access-service';

export function json(res: ServerResponse, status: number, body: unknown) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(body));
}

function tokenOf(req: IncomingMessage) {
  if (req.headers.authorization !== undefined) return /^Bearer ([^\s]+)$/i.exec(req.headers.authorization)?.[1];
  const session = req.headers.cookie?.split(';').map(cookie => cookie.trim()).find(cookie => cookie.startsWith('obs_session='))?.slice(12);
  try {
    return session ? decodeURIComponent(session) : undefined;
  } catch {
    return undefined;
  }
}

export function createProjectAccess(access: AccessService) {
  return async (req: IncomingMessage, projectId: string, requestId: string) => {
    const context = await access.authenticate({ credential: tokenOf(req), projectId, requestId });
    if (!req.headers.authorization && req.headers['sec-fetch-site'] === 'cross-site') {
      throw new ApplicationError({
        code: 'PROJECT_FORBIDDEN', category: 'forbidden', safeMessage: '禁止跨站访问。', retryable: false,
      });
    }
    return context;
  };
}

export type ProjectRequest = ReturnType<typeof createProjectAccess>;

export async function readJsonPayload(req: IncomingMessage, maxBytes: number, errors: {
  unsupportedMedia: () => Error;
  tooLarge: () => Error;
}): Promise<Buffer> {
  if (!/^application\/json(?:\s*;|$)/i.test(req.headers['content-type'] ?? '') ||
    (req.headers['content-encoding'] && req.headers['content-encoding'] !== 'identity')) {
    throw errors.unsupportedMedia();
  }
  if (Number(req.headers['content-length']) > maxBytes) throw errors.tooLarge();
  const chunks: Buffer[] = [];
  let bytes = 0;
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    bytes += chunk.length;
    if (bytes > maxBytes) throw errors.tooLarge();
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}
