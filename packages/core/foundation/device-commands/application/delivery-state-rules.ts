import { createHash } from 'node:crypto';
import type { CallContext } from '../../common/context/call-context';
import type { ApplicationError } from '../../common/errors/runtime';
import type { ArtifactRef } from '../../common/shared-interfaces/artifact-ref';
import type { Envelope, HandlerResult } from '../../device-protocol';
import type { DeviceCommandAck, DeviceCommandResult } from '../device-command-service';
import { commandError } from '../device-command-errors';

export type StoredDelivery = {
  readonly envelope: Envelope;
  readonly attempt: number;
} & (
  | { readonly state: 'queued' | 'received'; readonly resultSaved?: true }
  | { readonly state: 'processed' | 'failed'; readonly result: HandlerResult }
);

export interface NewCommand {
  readonly key: string;
  readonly fingerprint: string;
  readonly envelope: Envelope;
}

export function validateIdentifier(value: string): void {
  if (typeof value !== 'string' || !/^[!-~]{1,128}$/.test(value)) {
    throw commandError('INVALID_DEVICE_COMMAND', 'invalid-input', '命令标识无效。');
  }
}

function normalizeArtifact(projectId: string, value: ArtifactRef): ArtifactRef {
  if (!value || value.projectId !== projectId) {
    throw commandError('DEVICE_COMMAND_PROJECT_FORBIDDEN', 'forbidden', '产物不属于命令所在项目。');
  }
  validateIdentifier(value.id);
  validateIdentifier(value.revision);
  if (!/^sha256:[a-f0-9]{64}$/.test(value.digest) || !Number.isSafeInteger(value.sizeBytes) || value.sizeBytes < 0) {
    throw commandError('INVALID_DEVICE_COMMAND_ARTIFACT', 'invalid-input', '命令产物引用无效。');
  }
  return { projectId, id: value.id, revision: value.revision, digest: value.digest, sizeBytes: value.sizeBytes };
}

export function normalizeCommand(context: CallContext, clientId: string, input: Envelope, key: string): NewCommand {
  validateIdentifier(context.projectId);
  validateIdentifier(clientId);
  validateIdentifier(key);
  validateIdentifier(input.messageId);
  validateIdentifier(input.type);
  validateIdentifier(input.version);
  validateIdentifier(input.correlationId);
  if (input.attempt !== undefined || input.sequence !== undefined) {
    throw commandError('INVALID_DEVICE_COMMAND', 'invalid-input', '入队时不得指定投递次数或顺序。');
  }
  const envelope: Envelope = {
    messageId: input.messageId,
    type: input.type,
    version: input.version,
    correlationId: input.correlationId,
    payload: normalizeArtifact(context.projectId, input.payload),
  };
  return { envelope, key, fingerprint: createHash('sha256').update(JSON.stringify(envelope)).digest('hex') };
}

export function staleAttempt(): ApplicationError {
  return commandError('DEVICE_COMMAND_ATTEMPT_STALE', 'conflict', '命令的投递已过期，请重新领取。');
}

function checkAttempt(current: StoredDelivery, attempt: number | undefined): void {
  if (attempt === undefined) return;
  if (!Number.isSafeInteger(attempt) || attempt < 1) {
    throw commandError('INVALID_DEVICE_COMMAND_ATTEMPT', 'invalid-input', '命令的投递次数无效。');
  }
  if (current.attempt !== attempt) throw staleAttempt();
}

export function acknowledgeDelivery(current: StoredDelivery, ack: DeviceCommandAck): StoredDelivery {
  checkAttempt(current, ack.attempt);
  if (current.envelope.messageId !== ack.messageId || current.envelope.payload.digest !== ack.receivedDigest) {
    throw commandError('DEVICE_COMMAND_ACK_CONFLICT', 'conflict', '收件确认与命令内容不一致。');
  }
  if (current.attempt < 1) {
    throw commandError('DEVICE_COMMAND_NOT_DELIVERED', 'conflict', '命令尚未投递。');
  }
  if (ack.resultSaved) {
    if (current.state === 'queued' || ack.attempt === undefined) {
      throw commandError('DEVICE_COMMAND_NOT_RECEIVED', 'conflict', '命令尚未确认收件。');
    }
    return current.state === 'received' && !current.resultSaved ? { ...current, resultSaved: true } : current;
  }
  return current.state === 'queued' ? { ...current, state: 'received' } : current;
}

function normalizeResult(current: StoredDelivery, input: HandlerResult): HandlerResult {
  const messageId = current.envelope.messageId;
  if (input.outcome === 'processed') {
    const result = input.result === undefined ? undefined : normalizeArtifact(current.envelope.payload.projectId, input.result);
    return { messageId, outcome: 'processed', result };
  }
  if (input.outcome !== 'failed' || !input.error) {
    throw commandError('INVALID_DEVICE_COMMAND_RESULT', 'invalid-input', '命令执行结果无效。');
  }
  const error = input.error;
  validateIdentifier(error.error_id);
  validateIdentifier(error.request_id);
  if (!/^[A-Z0-9_]{1,128}$/.test(error.code) ||
      typeof error.message !== 'string' || error.message.length > 512 || typeof error.retryable !== 'boolean') {
    throw commandError('INVALID_DEVICE_COMMAND_RESULT', 'invalid-input', '命令执行错误格式无效。');
  }
  return { messageId, outcome: 'failed', error: {
    code: error.code, error_id: error.error_id, request_id: error.request_id,
    message: error.message, retryable: error.retryable,
  } };
}

export function finishDelivery(current: StoredDelivery, input: DeviceCommandResult): StoredDelivery {
  checkAttempt(current, input.attempt);
  if (current.envelope.messageId !== input.messageId || current.state === 'queued') {
    throw commandError('DEVICE_COMMAND_NOT_RECEIVED', 'conflict', '命令尚未确认收件。');
  }
  const result = normalizeResult(current, input);
  if (current.state === 'received') return { ...current, state: result.outcome, result };
  if ('result' in current && JSON.stringify(current.result) === JSON.stringify(result)) return current;
  throw commandError('DEVICE_COMMAND_RESULT_CONFLICT', 'conflict', '命令已经记录了不同的执行结果。');
}
