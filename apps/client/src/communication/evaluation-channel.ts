import { createHash } from 'node:crypto';
import { deviceEvaluationKind, type DeviceEvaluationCommand, type DeviceEvaluationResult } from '../../../../packages/core/foundation/device-protocol/evaluation-execution';

import { createDeviceRequest, deviceIdPattern as idPattern } from './device-request';
import { createEvaluationWebSocket } from './evaluation-websocket';
export { DeviceRequestError } from './device-request';

type AcknowledgedState = 'received' | 'processed' | 'failed';

export interface EvaluationChannel {
  poll(signal?: AbortSignal): Promise<readonly DeviceEvaluationCommand[]>;
  ack(command: DeviceEvaluationCommand, signal?: AbortSignal): Promise<AcknowledgedState | void>;
  upload(result: DeviceEvaluationResult, signal?: AbortSignal): Promise<void>;
  close?(): void;
}

export function validateCommand(value: unknown, projectId: string): DeviceEvaluationCommand {
  const command = value as DeviceEvaluationCommand;
  const input = command?.input;
  const payload = command?.payload;
  if (!input || !payload || command.type !== deviceEvaluationKind || command.version !== '1' ||
      typeof command.messageId !== 'string' || !idPattern.test(command.messageId) ||
      !Number.isSafeInteger(command.attempt) || command.attempt < 1 ||
      typeof input.runId !== 'string' || !idPattern.test(input.runId) || command.correlationId !== input.runId ||
      typeof input.caseId !== 'string' || !input.caseId || input.caseId.length > 128 ||
      typeof input.traceId !== 'string' || !/^[a-f0-9]{32}$/.test(input.traceId) || /^0+$/.test(input.traceId) ||
      typeof input.spanId !== 'string' || !/^[a-f0-9]{16}$/.test(input.spanId) || /^0+$/.test(input.spanId) ||
      typeof input.prompt !== 'string' || !input.prompt.trim() || input.prompt.includes('\0') ||
      Buffer.byteLength(input.prompt) > 24 * 1024 || !Number.isSafeInteger(input.timeoutMs) ||
      input.timeoutMs < 1 || input.timeoutMs > 300_000 ||
      (input.model !== undefined && (typeof input.model !== 'string' || input.model.length > 256 ||
        !/^[A-Za-z0-9_-]+\/[A-Za-z0-9_.:/-]+$/.test(input.model))) || payload.projectId !== projectId) {
    throw new Error('DEVICE_COMMAND_INVALID');
  }
  const bytes = Buffer.from(JSON.stringify(input));
  if (bytes.length !== payload.sizeBytes || payload.digest !== 'sha256:' + createHash('sha256').update(bytes).digest('hex')) {
    throw new Error('DEVICE_COMMAND_DIGEST_MISMATCH');
  }
  return command;
}

export function createEvaluationChannel(
  config: { url: string; projectId: string; clientId: string; token: string },
  options?: { transport: 'websocket' | 'rest' },
): EvaluationChannel {
  if (!idPattern.test(config.clientId)) throw new Error('DEVICE_CLIENT_CONFIGURATION_INVALID');
  const devicePath = '/clients/' + config.clientId;
  const request = createDeviceRequest(config, devicePath);
  const restUrl = new URL(config.url);
  const socketUrl = new URL(restUrl.href.replace(/\/$/, '') + `/v1/projects/${config.projectId}${devicePath}/commands`);
  socketUrl.protocol = restUrl.protocol === 'https:' ? 'wss:' : 'ws:';
  const socket = options?.transport === 'rest' ? undefined
    : createEvaluationWebSocket(socketUrl, config.token, command => validateCommand(command, config.projectId));

  return {
    async poll(signal) {
      if (socket) return [await socket.receive(signal)];
      const body = await request('/commands', 'GET', undefined, signal) as { items?: unknown } | undefined;
      if (!Array.isArray(body?.items) || body.items.length > 1) throw new Error('DEVICE_POLL_RESPONSE_INVALID');
      return body.items.map(item => validateCommand(item, config.projectId));
    },
    async ack(command, signal) {
      const receipt = await request('/commands/' + encodeURIComponent(command.messageId) + '/ack', 'PUT', {
        messageId: command.messageId, attempt: command.attempt, receivedDigest: command.payload.digest,
      }, signal) as { messageId?: unknown; state?: unknown } | undefined;
      const state = receipt?.state;
      if (receipt?.messageId !== command.messageId || (state !== 'received' && state !== 'processed' && state !== 'failed')) {
        throw new Error('DEVICE_ACK_RESPONSE_INVALID');
      }
      return state;
    },
    async upload(result, signal) {
      await request('/inbox', 'POST', result, signal);
    },
    close: () => socket?.close(),
  };
}
