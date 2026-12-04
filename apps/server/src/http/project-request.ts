import type { IncomingMessage, ServerResponse } from 'node:http';
import { ApplicationError } from '../../../../packages/core/foundation/common/errors/runtime';
import type { AccessService } from '../../../../packages/core/project-auth/interfaces/access-service';

export function json(res: ServerResponse, status: number, body: unknown) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(body));
}

export function readSessionCookie(req: IncomingMessage, name: string) {
  const prefix = name + '=';
  const session = req.headers.cookie?.split(';').map(cookie => cookie.trim()).find(cookie => cookie.startsWith(prefix))?.slice(prefix.length);
  try {
    return session ? decodeURIComponent(session) : undefined;
  } catch {
    return undefined;
  }
}

export function bearerOf(req: IncomingMessage) {
  return /^Bearer ([^\s]+)$/i.exec(req.headers.authorization ?? '')?.[1];
}

function tokenOf(req: IncomingMessage) {
  if (req.headers.authorization !== undefined) return bearerOf(req);
  return readSessionCookie(req, 'obs_session') ?? readSessionCookie(req, 'ai_account_session');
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
export type CaptureProjectRequest = (...input: Parameters<ProjectRequest>) =>
  Promise<Awaited<ReturnType<ProjectRequest>> & { captureUsername?: string }>;

export async function readJsonPayload(req: IncomingMessage, maxBytes: number, errors: {
  unsupportedMedia: () => Error;
  tooLarge: () => Error;
}): Promise<Buffer> {
  if (!/^application\/json(?:\s*;|$)/i.test(req.headers['content-type'] ?? '') ||
    (req.headers['content-encoding'] && req.headers['content-encoding'] !== 'identity')) {
    throw errors.unsupportedMedia();
  }
  return readPayload(req, maxBytes, errors.tooLarge);
}

export async function readPayload(req: IncomingMessage, maxBytes: number, tooLarge: () => Error): Promise<Buffer> {
  if (Number(req.headers['content-length']) > maxBytes) throw tooLarge();
  const chunks: Buffer[] = [];
  let bytes = 0;
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    bytes += chunk.length;
    if (bytes > maxBytes) throw tooLarge();
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

export async function readJsonBody(req: IncomingMessage, maxBytes: number, codePrefix: string): Promise<unknown> {
  const bytes = await readJsonPayload(req, maxBytes, {
    unsupportedMedia: () => new ApplicationError({
      code: codePrefix + '_MEDIA_UNSUPPORTED', category: 'unsupported-media',
      safeMessage: 'Provide a JSON request body.', retryable: false,
    }),
    tooLarge: () => new ApplicationError({
      code: codePrefix + '_PAYLOAD_TOO_LARGE', category: 'payload-too-large',
      safeMessage: 'The JSON request exceeds the size limit.', retryable: false,
    }),
  });
  try {
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)) as unknown;
  } catch {
    throw new ApplicationError({
      code: codePrefix + '_INVALID_JSON', category: 'invalid-input',
      safeMessage: 'Invalid JSON request body.', retryable: false,
    });
  }
}
