import { createHash, timingSafeEqual } from 'node:crypto';
import type { WorkspaceContext } from '../../../../../../packages/core/foundation/common/context/call-context';
import type { ErrorCategory } from '../../../../../../packages/core/foundation/common/errors/error-code';
import { ApplicationError } from '../../../../../../packages/core/foundation/common/errors/runtime';
import type { ApiError } from '../../../../../../packages/core/foundation/common/errors/safe-error';
import { maximumTeamAnswerBytes, type DeviceEvaluationResult, type DeviceSourceTrial } from '../../../../../../packages/core/foundation/device-protocol/evaluation-execution';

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

function attemptOf(value: unknown): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 1 || value > 2_147_483_647) throw invalidMessage();
  return value;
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
  const source = body.sourceTrial;
  if (source !== undefined && (!record(source) || !record(source.result) || !Array.isArray(source.manifest) ||
    typeof source.answerSha256 !== 'string' || Buffer.byteLength(JSON.stringify(source)) > 64 * 1024)) throw invalidMessage();
  const archive = source && { sourceTrial: source as unknown as DeviceSourceTrial };
  if (outcome === 'processed' && !body.trace && record(body.nativeTrace)) {
    const { sessionId, requestId, text, skillEvidence, teamEvidence } = body.nativeTrace;
    if (teamEvidence !== undefined && (source !== undefined || !requestId ||
        (teamEvidence !== 'native' && teamEvidence !== 'unavailable'))) throw invalidMessage();
    let verified;
    if (skillEvidence != null) {
      if (!record(skillEvidence)) throw invalidMessage();
      const { name, version, contentSha256 } = skillEvidence;
      if (typeof name !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,199}$/.test(name) ||
          typeof version !== 'number' || !Number.isSafeInteger(version) || typeof contentSha256 !== 'string' ||
          !/^[a-f0-9]{64}$/.test(contentSha256)) throw invalidMessage();
      verified = { name, version, contentSha256 };
    }
    if (typeof sessionId !== 'string' || !identifier.test(sessionId) ||
        (requestId !== undefined && (typeof requestId !== 'string' || !identifier.test(requestId))) ||
        typeof text !== 'string' || Buffer.byteLength(JSON.stringify(text)) > (teamEvidence ? maximumTeamAnswerBytes : 96 * 1024)) throw invalidMessage();
    return { messageId, attempt, outcome, ...archive, nativeTrace: { sessionId, ...(requestId && { requestId }), text, ...(teamEvidence && { teamEvidence }),
      ...(skillEvidence !== undefined && { skillEvidence: verified ?? null }) } };
  }
  if (outcome === 'processed' && record(body.trace)) return { messageId, attempt, outcome, ...archive, trace: body.trace };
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
