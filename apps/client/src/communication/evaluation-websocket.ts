import { createHash, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import WebSocket from 'ws';
import type {
  DeviceSocketCapability, DeviceSocketCommand, DeviceSocketControlRequest, DeviceSocketEvent, DeviceSocketReady, DeviceSocketRequest, DeviceSocketState,
} from '../../../../packages/core/foundation/device-protocol/schemas/socket';
import { DeviceRequestError, deviceBaseUrl, deviceIdPattern } from './device-request';

const maximumFrameBytes = 256 * 1024;
const heartbeatTimeoutMs = 90_000;
const receiptTimeoutMs = 15_000;
const invalidFrame = () => new Error('DEVICE_WEBSOCKET_INVALID_FRAME');
const disconnected = () => new Error('DEVICE_WEBSOCKET_DISCONNECTED');

const retryableReceiptErrors = new Set([
  'DEVICE_WEBSOCKET_DISCONNECTED', 'DEVICE_WEBSOCKET_HEARTBEAT_TIMEOUT', 'DEVICE_WEBSOCKET_RECEIPT_TIMEOUT',
  'DEVICE_WEBSOCKET_BUSY', 'ECONNREFUSED', 'ECONNRESET', 'ENETDOWN', 'ENETUNREACH', 'EHOSTUNREACH', 'ETIMEDOUT', 'EPIPE', 'EAI_AGAIN',
]);

export async function retryDeviceSocketReceipt(send: () => Promise<DeviceSocketState>, signal: AbortSignal) {
  for (;;) {
    signal.throwIfAborted();
    try { return await send(); }
    catch (error) {
      signal.throwIfAborted();
      const retryable = error instanceof DeviceRequestError ? error.status >= 500 || error.status === 408 || error.status === 429 :
        error instanceof Error && (retryableReceiptErrors.has(error.message) || retryableReceiptErrors.has((error as NodeJS.ErrnoException).code ?? ''));
      if (!retryable) throw error;
      await delay(500, undefined, { signal });
    }
  }
}

type ReceiptCommand = Pick<DeviceSocketCommand, 'type' | 'version' | 'messageId' | 'attempt'>;
type Request = DeviceSocketRequest | DeviceSocketControlRequest;
type Waiter<T> = { resolve(value: T): void; reject(error: unknown): void; cleanup(): void };
type Operation = Waiter<unknown> & { frame: Request };

const operationPattern = /^[a-z][a-z0-9_.-]{0,63}$/;
const maximumPending = 32;

function handshakeFailure(status: number) {
  if (status === 401) return new DeviceRequestError(status, 'DEVICE_AUTH_REQUIRED');
  if (status === 403) return new DeviceRequestError(status, 'DEVICE_SCOPE_FORBIDDEN');
  if ([404, 405, 426, 200].includes(status)) return new DeviceRequestError(status, 'DEVICE_WEBSOCKET_UPGRADE_REQUIRED');
  return new DeviceRequestError(status, 'DEVICE_WEBSOCKET_HANDSHAKE_FAILED');
}

export function validateDeviceSocketCommand(value: unknown, projectId: string): DeviceSocketCommand {
  const command = value as DeviceSocketCommand | undefined;
  const payload = command?.payload;
  if (!payload || payload.projectId !== projectId || command.input === undefined ||
      typeof command.type !== 'string' || !operationPattern.test(command.type) ||
      typeof command.version !== 'string' || !deviceIdPattern.test(command.version) ||
      typeof command.messageId !== 'string' || !deviceIdPattern.test(command.messageId) ||
      typeof command.correlationId !== 'string' || !deviceIdPattern.test(command.correlationId) ||
      typeof payload.id !== 'string' || !payload.id || typeof payload.revision !== 'string' || !payload.revision ||
      !Number.isSafeInteger(command.attempt) || command.attempt < 1) {
    throw new Error('DEVICE_COMMAND_INVALID');
  }
  const bytes = Buffer.from(JSON.stringify(command.input));
  if (bytes.length !== payload.sizeBytes || payload.digest !== 'sha256:' + createHash('sha256').update(bytes).digest('hex')) {
    throw new Error('DEVICE_COMMAND_DIGEST_MISMATCH');
  }
  return command;
}

export function createDeviceCommandWebSocket(url: URL, token: string, projectId: string, capabilities: readonly DeviceSocketCapability[]) {
  let connection: WebSocket | undefined;
  let connectionLifetime: AbortController | undefined;
  let receiver: Waiter<DeviceSocketCommand> | undefined;
  let active: { messageId: string; attempt: number; stop: AbortController } | undefined;
  let heartbeat: NodeJS.Timeout | undefined;
  let closed = false;
  const pending = new Map<string, Operation>();
  const subscribers = new Set<(event: DeviceSocketEvent) => void>();
  const connected = new Set<(signal?: AbortSignal) => void>();
  const connectionFailures = new WeakMap<WebSocket, unknown>();
  const ready: DeviceSocketReady = { type: 'READY', capabilities };

  function takeReceiver() {
    const owned = receiver;
    receiver = undefined;
    owned?.cleanup();
    return owned;
  }

  function takeOperation(requestId: string) {
    const owned = pending.get(requestId);
    pending.delete(requestId);
    owned?.cleanup();
    return owned;
  }

  function detach(socket: WebSocket, error: unknown) {
    if (connection !== socket) return;
    const lifetime = connectionLifetime;
    connectionFailures.set(socket, error);
    connection = undefined;
    connectionLifetime = undefined;
    clearTimeout(heartbeat);
    takeReceiver()?.reject(error);
    for (const id of pending.keys()) takeOperation(id)?.reject(error);
    lifetime?.abort(error);
  }

  function disconnect(socket: WebSocket, error: unknown) {
    detach(socket, error);
    socket.terminate();
  }

  function expectHeartbeat(socket: WebSocket) {
    if (connection !== socket) return;
    clearTimeout(heartbeat);
    heartbeat = setTimeout(() => disconnect(socket, new Error('DEVICE_WEBSOCKET_HEARTBEAT_TIMEOUT')), heartbeatTimeoutMs);
    heartbeat.unref();
  }

  function send(socket: WebSocket, frame: Request | DeviceSocketReady) {
    socket.send(JSON.stringify(frame), error => { if (error) disconnect(socket, disconnected()); });
  }

  function cancelSignal(command: DeviceSocketCommand) {
    const { messageId, attempt } = command;
    if (!active || active.messageId !== messageId || active.attempt !== attempt) active = { messageId, attempt, stop: new AbortController() };
    return active.stop.signal;
  }

  function receipt(frame: Record<string, unknown>) {
    if (typeof frame.requestId !== 'string') throw invalidFrame();
    const operation = pending.get(frame.requestId);
    if (!operation) return;
    if (frame.error !== undefined) {
      const error = frame.error as { code?: unknown; status?: unknown } | null;
      if (typeof error?.code !== 'string' || !/^[A-Z0-9_]{1,128}$/.test(error.code) ||
          typeof error.status !== 'number' || !Number.isInteger(error.status) || error.status < 400 || error.status > 599) throw invalidFrame();
      takeOperation(frame.requestId)?.reject(new DeviceRequestError(error.status, error.code));
      return;
    }
    const state = frame.state;
    if ((operation.frame.type !== 'REQUEST' || state !== undefined) && state !== 'received' && state !== 'processed' && state !== 'failed') {
      throw invalidFrame();
    }
    takeOperation(frame.requestId)?.resolve(operation.frame.type === 'REQUEST' ? frame.data : state);
  }

  function open() {
    const socket = new WebSocket(url, {
      headers: { Authorization: 'Bearer ' + token }, handshakeTimeout: 10_000,
      maxPayload: maximumFrameBytes, perMessageDeflate: false, followRedirects: false,
    });
    const lifetime = new AbortController();
    connection = socket;
    connectionLifetime = lifetime;
    socket.on('open', () => {
      if (connection !== socket) return;
      expectHeartbeat(socket);
      const queued = [...pending.values()];
      try {
        for (const listen of connected) listen(lifetime.signal);
        for (const { frame } of queued) if (pending.has(frame.requestId)) send(socket, frame);
        if (receiver) send(socket, ready);
      } catch (error) {
        disconnect(socket, error);
      }
    });
    socket.on('ping', () => expectHeartbeat(socket));
    socket.on('message', (data, binary) => {
      if (connection !== socket) return;
      expectHeartbeat(socket);
      try {
        const frame = binary ? undefined : JSON.parse(data.toString());
        if (frame?.type === 'CANCEL') {
          if (typeof frame.messageId !== 'string' || !deviceIdPattern.test(frame.messageId) ||
              !Number.isSafeInteger(frame.attempt) || frame.attempt < 1) throw invalidFrame();
          if (active && active.messageId === frame.messageId && active.attempt === frame.attempt) active.stop.abort();
        } else if (frame?.type === 'COMMAND' && receiver) {
          const command = validateDeviceSocketCommand(frame.command, projectId);
          cancelSignal(command);
          takeReceiver()?.resolve(command);
        } else if (frame?.type === 'RECEIPT') {
          receipt(frame);
        } else if (frame?.type === 'EVENT') {
          if (typeof frame.operation !== 'string' || !operationPattern.test(frame.operation) ||
              typeof frame.version !== 'string' || !deviceIdPattern.test(frame.version) || !Object.hasOwn(frame, 'payload')) throw invalidFrame();
          for (const listener of subscribers) listener(frame);
        } else throw invalidFrame();
      } catch (error) {
        disconnect(socket, error instanceof SyntaxError ? invalidFrame() : error);
      }
    });
    socket.on('unexpected-response', (_request, response) => {
      disconnect(socket, handshakeFailure(response.statusCode ?? 500));
      response.destroy();
    });
    socket.on('error', () => disconnect(socket, disconnected()));
    socket.on('close', () => detach(socket, disconnected()));
    return socket;
  }

  async function exchange(frame: Request, signal?: AbortSignal) {
    signal?.throwIfAborted();
    if (closed) throw new Error('DEVICE_WEBSOCKET_CLOSED');
    if (pending.size >= maximumPending) throw new Error('DEVICE_WEBSOCKET_BUSY');
    return new Promise<unknown>((resolve, reject) => {
      const { requestId } = frame;
      const cancel = () => takeOperation(requestId)?.reject(signal?.reason);
      const timer = setTimeout(() => takeOperation(requestId)?.reject(new Error('DEVICE_WEBSOCKET_RECEIPT_TIMEOUT')), receiptTimeoutMs);
      pending.set(requestId, { frame, resolve, reject, cleanup: () => {
        clearTimeout(timer);
        signal?.removeEventListener('abort', cancel);
      } });
      signal?.addEventListener('abort', cancel, { once: true });
      if (signal?.aborted) { cancel(); return; }
      try {
        const socket = connection ?? open();
        if (socket.readyState === WebSocket.OPEN) send(socket, frame);
      } catch (error) {
        takeOperation(requestId)?.reject(error);
      }
    });
  }

  const receiptFields = ({ type, version, messageId, attempt }: ReceiptCommand) =>
    ({ requestId: randomUUID(), commandType: type, version, messageId, attempt });
  const acknowledge = async (command: DeviceSocketCommand, signal?: AbortSignal) =>
    await exchange({ type: 'ACK', ...receiptFields(command), receivedDigest: command.payload.digest }, signal) as DeviceSocketState;
  return {
    cancelSignal,
    async waitForDisconnect(signal?: AbortSignal) {
      signal?.throwIfAborted();
      if (closed) throw new Error('DEVICE_WEBSOCKET_CLOSED');
      const socket = connection ?? open();
      await once(socket, 'close', { signal }).catch(error => { if (signal?.aborted) throw error; });
      throw connectionFailures.get(socket) ?? disconnected();
    },
    async receive(signal?: AbortSignal) {
      signal?.throwIfAborted();
      if (closed) throw new Error('DEVICE_WEBSOCKET_CLOSED');
      if (receiver) throw new Error('DEVICE_WEBSOCKET_BUSY');
      active = undefined;
      return new Promise<DeviceSocketCommand>((resolve, reject) => {
        const cancel = () => {
          if (connection) disconnect(connection, signal?.reason);
          else takeReceiver()?.reject(signal?.reason);
        };
        receiver = { resolve, reject, cleanup: () => signal?.removeEventListener('abort', cancel) };
        signal?.addEventListener('abort', cancel, { once: true });
        if (signal?.aborted) { cancel(); return; }
        try {
          const socket = connection ?? open();
          if (socket.readyState === WebSocket.OPEN) send(socket, ready);
        } catch (error) {
          takeReceiver()?.reject(error);
        }
      });
    },
    ack: acknowledge,
    async maintain(command: DeviceSocketCommand, signal: AbortSignal) {
      while (!signal.aborted && !closed) {
        if (connection) await once(connection, 'close', { signal }).catch(() => undefined);
        let backoff = 500;
        while (!signal.aborted && !closed) {
          try {
            const state = await acknowledge(command, signal);
            if (state !== 'received') throw new DeviceRequestError(409, 'DEVICE_COMMAND_ATTEMPT_STALE');
            break;
          } catch (error) {
            if (signal.aborted || closed) return;
            if (error instanceof DeviceRequestError && error.status < 500) throw error;
            await delay(backoff, undefined, { signal }).catch(() => undefined);
            backoff = Math.min(5_000, backoff * 2);
          }
        }
      }
    },
    async progress(command: ReceiptCommand, progress: unknown, signal?: AbortSignal) {
      return await exchange({ type: 'PROGRESS', ...receiptFields(command), progress }, signal) as DeviceSocketState;
    },
    async upload(command: ReceiptCommand, result: unknown, signal?: AbortSignal) {
      return await exchange({ type: 'RESULT', ...receiptFields(command), result }, signal) as DeviceSocketState;
    },
    request(operation: string, payload: unknown, signal?: AbortSignal, version = '1') {
      if (!operationPattern.test(operation) || !deviceIdPattern.test(version) || payload === undefined) throw invalidFrame();
      return exchange({ type: 'REQUEST', requestId: randomUUID(), operation, version, payload }, signal);
    },
    subscribe(listener: (event: DeviceSocketEvent) => void) {
      subscribers.add(listener);
      return () => { subscribers.delete(listener); };
    },
    onConnected(listener: (signal?: AbortSignal) => void) {
      connected.add(listener);
      if (connection?.readyState === WebSocket.OPEN) listener(connectionLifetime?.signal);
      return () => { connected.delete(listener); };
    },
    close() {
      closed = true;
      if (connection) disconnect(connection, new Error('DEVICE_WEBSOCKET_CLOSED'));
    },
  };
}

export type DeviceCommandSocket = ReturnType<typeof createDeviceCommandWebSocket>;

export function deviceCommandSocketUrl(config: { url: string; projectId: string; clientId: string; token: string }) {
  const endpoint = deviceBaseUrl(config);
  if (!deviceIdPattern.test(config.clientId)) throw new Error('DEVICE_CLIENT_CONFIGURATION_INVALID');
  const socket = new URL(endpoint.href.replace(/\/$/, '') + `/v1/projects/${config.projectId}/clients/${config.clientId}/commands`);
  socket.protocol = endpoint.protocol === 'https:' ? 'wss:' : 'ws:';
  return socket;
}
