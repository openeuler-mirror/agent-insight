import WebSocket from 'ws';
import type { DeviceEvaluationCommand } from '../../../../packages/core/foundation/device-protocol/evaluation-execution';
import { DeviceRequestError } from './device-request';

const maximumFrameBytes = 256 * 1024;
const heartbeatTimeoutMs = 90_000;

type Receive = {
  resolve: (command: DeviceEvaluationCommand) => void;
  reject: (error: unknown) => void;
  cleanup: () => void;
};

function handshakeFailure(status: number) {
  if (status === 401) return new DeviceRequestError(status, 'DEVICE_AUTH_REQUIRED');
  if (status === 403) return new DeviceRequestError(status, 'DEVICE_SCOPE_FORBIDDEN');
  if ([404, 405, 426, 200].includes(status)) return new DeviceRequestError(status, 'DEVICE_WEBSOCKET_UPGRADE_REQUIRED');
  return new DeviceRequestError(status, 'DEVICE_WEBSOCKET_HANDSHAKE_FAILED');
}

export function createEvaluationWebSocket(url: URL, token: string, validate: (command: unknown) => DeviceEvaluationCommand) {
  let connection: WebSocket | undefined;
  let waiting: Receive | undefined;
  let heartbeat: NodeJS.Timeout | undefined;
  let closed = false;

  function takeReceiver() {
    const receiver = waiting;
    waiting = undefined;
    receiver?.cleanup();
    return receiver;
  }

  function detach(socket: WebSocket, error: unknown) {
    if (connection !== socket) return;
    connection = undefined;
    clearTimeout(heartbeat);
    takeReceiver()?.reject(error);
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

  function sendReady(socket: WebSocket) {
    socket.send(JSON.stringify({ type: 'READY' }), error => {
      if (error) disconnect(socket, new Error('DEVICE_WEBSOCKET_DISCONNECTED'));
    });
  }

  function open() {
    const socket = new WebSocket(url, {
      headers: { Authorization: 'Bearer ' + token },
      handshakeTimeout: 10_000,
      maxPayload: maximumFrameBytes,
      perMessageDeflate: false,
      followRedirects: false,
    });
    connection = socket;
    socket.on('open', () => {
      if (connection !== socket) return;
      expectHeartbeat(socket);
      if (waiting) sendReady(socket);
    });
    socket.on('ping', () => expectHeartbeat(socket));
    socket.on('message', (data, binary) => {
      if (connection !== socket) return;
      expectHeartbeat(socket);
      let command: DeviceEvaluationCommand;
      try {
        const frame = binary ? undefined : JSON.parse(data.toString());
        if (frame?.type !== 'COMMAND') throw new Error('DEVICE_WEBSOCKET_INVALID_FRAME');
        command = validate(frame.command);
      } catch (error) {
        disconnect(socket, error instanceof SyntaxError ? new Error('DEVICE_WEBSOCKET_INVALID_FRAME') : error);
        return;
      }
      takeReceiver()?.resolve(command);
    });
    socket.on('unexpected-response', (_request, response) => {
      disconnect(socket, handshakeFailure(response.statusCode ?? 500));
      response.destroy();
    });
    socket.on('error', () => disconnect(socket, new Error('DEVICE_WEBSOCKET_DISCONNECTED')));
    socket.on('close', () => detach(socket, new Error('DEVICE_WEBSOCKET_DISCONNECTED')));
    return socket;
  }

  return {
    async receive(signal?: AbortSignal): Promise<DeviceEvaluationCommand> {
      signal?.throwIfAborted();
      if (closed) throw new Error('DEVICE_WEBSOCKET_CLOSED');
      if (waiting) throw new Error('DEVICE_WEBSOCKET_ALREADY_RECEIVING');
      return new Promise((resolve, reject) => {
        const abort = () => {
          if (connection) disconnect(connection, signal?.reason);
          else takeReceiver()?.reject(signal?.reason);
        };
        waiting = { resolve, reject, cleanup: () => signal?.removeEventListener('abort', abort) };
        signal?.addEventListener('abort', abort, { once: true });
        if (signal?.aborted) { abort(); return; }
        try {
          const socket = connection ?? open();
          if (socket.readyState === WebSocket.OPEN) sendReady(socket);
        } catch (error) {
          takeReceiver()?.reject(error);
        }
      });
    },
    close() {
      closed = true;
      if (connection) disconnect(connection, new Error('DEVICE_WEBSOCKET_CLOSED'));
    },
  };
}
