import { createHash, timingSafeEqual } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { WorkspaceContext } from '../../../../packages/core/foundation/common/context/call-context';
import type { ErrorCategory } from '../../../../packages/core/foundation/common/errors/error-code';
import { ApplicationError } from '../../../../packages/core/foundation/common/errors/runtime';
import type { ApiError } from '../../../../packages/core/foundation/common/errors/safe-error';
import type { Delivery } from '../../../../packages/core/foundation/device-commands/device-command-service';
import type { Ack } from '../../../../packages/core/foundation/device-protocol';
import {
  maximumDeviceEvaluationResultBytes, type DeviceEvaluationResult,
} from '../../../../packages/core/foundation/device-protocol/evaluation-execution';
import { json, readJsonPayload } from '../http/project-request';

interface DeviceExecutionService {
  acknowledge(context: WorkspaceContext, clientId: string, messageId: string, input: Ack & { attempt: number }): Promise<Delivery>;
  complete(context: WorkspaceContext, clientId: string, input: DeviceEvaluationResult): Promise<Delivery>;
}

interface DeviceCredentials {
  readonly clientId: string;
  readonly token: string;
}

interface DeviceAuthentication {
  readonly projectId: string;
  readonly fixed?: DeviceCredentials;
  readonly resolve?: (projectId: string, credential: string) => Promise<{ clientId: string; principalId?: string }>;
}

const identifier = /^[A-Za-z0-9_-]{1,128}$/;
const errorIdentifier = /^[!-~]{1,128}$/;
const tokenFormat = /^[!-~]{24,512}$/;
const digestFormat = /^sha256:[0-9a-f]{64}$/;
const routePattern = /^\/v1\/projects\/([A-Za-z0-9_-]{1,128})\/clients\/([A-Za-z0-9_-]{1,128})\/(commands(?:\/([A-Za-z0-9_-]{1,128})\/ack)?|inbox)$/;

function deviceError(code: string, category: ErrorCategory, message: string): ApplicationError {
  return new ApplicationError({ code, category, safeMessage: message, retryable: false });
}

function invalidMessage(): ApplicationError {
  return deviceError('INVALID_DEVICE_MESSAGE', 'invalid-input', '设备消息字段无效。');
}

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function digest(token: string): Buffer {
  return createHash('sha256').update(token).digest();
}

async function messageBody(req: IncomingMessage, maximumBytes: number): Promise<Record<string, unknown>> {
  const bytes = await readJsonPayload(req, maximumBytes, {
    unsupportedMedia: () => deviceError('DEVICE_UNSUPPORTED_MEDIA', 'unsupported-media', '请提交未压缩的 JSON 设备消息。'),
    tooLarge: () => deviceError('DEVICE_MESSAGE_TOO_LARGE', 'payload-too-large', '设备消息超过大小限制。'),
  });
  let body: unknown;
  try {
    body = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
  } catch {
    throw deviceError('INVALID_DEVICE_JSON', 'invalid-input', '设备消息不是有效的 JSON。');
  }
  if (!record(body)) throw invalidMessage();
  return body;
}

function attemptOf(value: unknown): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 1 || value > 2_147_483_647) throw invalidMessage();
  return value;
}

function parseAck(body: Record<string, unknown>, messageId: string): Ack & { attempt: number } {
  if (body.messageId !== messageId || typeof body.receivedDigest !== 'string' || !digestFormat.test(body.receivedDigest)) {
    throw invalidMessage();
  }
  return { messageId, receivedDigest: body.receivedDigest, attempt: attemptOf(body.attempt) };
}

function parseFailure(value: unknown): ApiError {
  if (!record(value)) throw invalidMessage();
  const { code, error_id, request_id, message, retryable } = value;
  if (typeof code !== 'string' || !/^[A-Z0-9_]{1,128}$/.test(code) ||
    typeof error_id !== 'string' || !errorIdentifier.test(error_id) ||
    typeof request_id !== 'string' || !errorIdentifier.test(request_id) ||
    typeof message !== 'string' || !message.trim() || message.length > 512 ||
    typeof retryable !== 'boolean') throw invalidMessage();
  return { code, error_id, request_id, message, retryable };
}

export function parseDeviceEvaluationResult(body: unknown): DeviceEvaluationResult {
  if (!record(body)) throw invalidMessage();
  const { messageId, outcome } = body;
  if (typeof messageId !== 'string' || !identifier.test(messageId)) throw invalidMessage();
  const attempt = attemptOf(body.attempt);
  if (outcome === 'processed' && !body.trace && record(body.nativeTrace)) {
    const { sessionId, requestId, text } = body.nativeTrace;
    if (typeof sessionId !== 'string' || !identifier.test(sessionId) ||
        (requestId !== undefined && (typeof requestId !== 'string' || !identifier.test(requestId))) ||
        typeof text !== 'string' || Buffer.byteLength(JSON.stringify(text)) > 96 * 1024) throw invalidMessage();
    return { messageId, attempt, outcome, nativeTrace: { sessionId, ...(requestId && { requestId }), text } };
  }
  if (outcome === 'processed' && record(body.trace)) return { messageId, attempt, outcome, trace: body.trace };
  if (outcome === 'failed') return { messageId, attempt, outcome, error: parseFailure(body.error) };
  throw invalidMessage();
}

export function createDeviceExecutionAuthorizer(authentication: DeviceAuthentication) {
  const { projectId, fixed, resolve } = authentication;
  if (!identifier.test(projectId) || fixed && (!identifier.test(fixed.clientId) || !tokenFormat.test(fixed.token))) {
    throw new Error('Invalid device execution credentials');
  }
  const expected = fixed ? digest(fixed.token) : undefined;

  return async (authorization: string | undefined, requestedProject: string, requestedClient: string,
    requestId: string): Promise<WorkspaceContext & { readonly ownerId?: string }> => {
    const provided = /^Bearer (\S+)$/i.exec(authorization ?? '')?.[1];
    if (!provided || !tokenFormat.test(provided)) {
      throw deviceError('DEVICE_AUTH_REQUIRED', 'unauthenticated', '设备凭据缺失或无效。');
    }
    const fixedClientId = fixed && expected && timingSafeEqual(digest(provided), expected) ? fixed.clientId : undefined;
    const registered = !fixedClientId && resolve && requestedProject === projectId ? await resolve(projectId, provided) : undefined;
    const clientId = fixedClientId ?? registered?.clientId;
    if (!clientId) throw deviceError('DEVICE_AUTH_REQUIRED', 'unauthenticated', '设备凭据缺失或无效。');
    if (requestedProject !== projectId || requestedClient !== clientId) {
      throw deviceError('DEVICE_SCOPE_FORBIDDEN', 'forbidden', '设备凭据与请求的项目或设备不一致。');
    }
    return { projectId, workspaceId: projectId, principalId: `device:${clientId}`, requestId,
      ...(registered?.principalId && { ownerId: registered.principalId }) };
  };
}

export function createDeviceExecutionController(service: DeviceExecutionService, authorize: ReturnType<typeof createDeviceExecutionAuthorizer>) {
  return async (req: IncomingMessage, res: ServerResponse, url: URL, requestId: string): Promise<boolean> => {
    const route = routePattern.exec(url.pathname);
    if (!route) return false;
    const [, projectId, clientId, resource, messageId] = route;
    const isAck = messageId !== undefined && req.method === 'PUT';
    const isInbox = resource === 'inbox' && req.method === 'POST';
    if (!isAck && !isInbox) return false;

    const context = await authorize(req.headers.authorization, projectId, clientId, requestId);
    if (isAck) {
      const ack = parseAck(await messageBody(req, 4 * 1024), messageId);
      json(res, 200, await service.acknowledge(context, clientId, messageId, ack));
    } else {
      const result = parseDeviceEvaluationResult(await messageBody(req, maximumDeviceEvaluationResultBytes));
      json(res, 200, await service.complete(context, clientId, result));
    }
    return true;
  };
}
