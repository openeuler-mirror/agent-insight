import { randomUUID } from 'node:crypto';
import { STATUS_CODES, type IncomingMessage, type Server } from 'node:http';
import type { Duplex } from 'node:stream';
import WebSocket, { WebSocketServer } from 'ws';
import type { WorkspaceContext } from '../../../../packages/core/foundation/common/context/call-context';
import { ApplicationError, httpStatusForError } from '../../../../packages/core/foundation/common/errors/runtime';
import type { DeviceEvaluationCommand } from '../../../../packages/core/foundation/device-protocol/evaluation-execution';
import type { createDeviceExecutionAuthorizer } from './device-execution';

const commandPath = /^\/v1\/projects\/([A-Za-z0-9_-]{1,128})\/clients\/([A-Za-z0-9_-]{1,128})\/commands$/;

interface DeviceExecutionSocketOptions {
  readonly projectId: string;
  readonly authorize: ReturnType<typeof createDeviceExecutionAuthorizer>;
  readonly readyClients: (context: WorkspaceContext, clientIds: readonly string[]) => Promise<readonly string[]>;
  readonly claim: (context: WorkspaceContext, clientId: string) => Promise<DeviceEvaluationCommand | null>;
  readonly onError?: (failure: unknown, requestId: string) => void;
  readonly scanIntervalMs?: number;
}

interface ConnectedDevice {
  readonly clientId: string;
  readonly authorization?: string;
  readonly socket: WebSocket;
  ready: boolean;
  awaitingPong: boolean;
}

function rejectUpgrade(socket: Duplex, status: number) {
  if (socket.writable) {
    socket.end(`HTTP/1.1 ${status} ${STATUS_CODES[status]}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
  }
}

function isReadyFrame(raw: Buffer | ArrayBuffer | Buffer[]): boolean {
  try {
    const value = JSON.parse(Array.isArray(raw) ? Buffer.concat(raw).toString('utf8') :
      Buffer.isBuffer(raw) ? raw.toString('utf8') : Buffer.from(raw).toString('utf8'));
    return value?.type === 'READY';
  } catch {
    return false;
  }
}

export function createDeviceExecutionSocket(server: Server, options: DeviceExecutionSocketOptions) {
  const { projectId, authorize, claim, readyClients, onError } = options;
  const socketServer = new WebSocketServer({ noServer: true, maxPayload: 1024, perMessageDeflate: false });
  const devices = new Map<string, ConnectedDevice>();
  const upgrades = new Set<Duplex>();
  const shutdown = new AbortController();
  let forwarding: Promise<void> | undefined;

  function connected(device: ConnectedDevice) {
    return !shutdown.signal.aborted && devices.get(device.clientId) === device && device.socket.readyState === WebSocket.OPEN;
  }

  function track(socket: WebSocket, clientId: string, authorization: string | undefined) {
    devices.get(clientId)?.socket.terminate();
    const device = { clientId, authorization, socket, ready: false, awaitingPong: false };
    devices.set(clientId, device);
    socket.on('error', () => socket.terminate());
    socket.on('close', () => {
      if (devices.get(clientId) === device) devices.delete(clientId);
    });
    socket.on('pong', () => { device.awaitingPong = false; });
    socket.on('message', (frame, binary) => {
      if (!connected(device)) return;
      if (binary || !isReadyFrame(frame)) {
        socket.close(1008, 'Expected READY');
        return;
      }
      device.ready = true;
    });
  }

  function upgrade(req: IncomingMessage, socket: Duplex, head: Buffer) {
    socket.on('error', () => socket.destroy());
    const route = commandPath.exec(req.url ?? '');
    if (!route) return rejectUpgrade(socket, 404);
    const [, requestedProject, clientId] = route;
    const authorization = req.headers.authorization;
    const requestId = randomUUID();
    const timeout = setTimeout(() => socket.destroy(), 10_000).unref();
    upgrades.add(socket);
    void (async () => {
      await authorize(authorization, requestedProject, clientId, requestId);
      if (shutdown.signal.aborted || socket.destroyed) return;
      socketServer.handleUpgrade(req, socket, head, opened => track(opened, clientId, authorization));
    })().catch(error => {
      const status = error instanceof ApplicationError ? httpStatusForError(error.definition.category) : 500;
      if (status >= 500) onError?.(error, requestId);
      rejectUpgrade(socket, status);
    }).finally(() => {
      clearTimeout(timeout);
      upgrades.delete(socket);
    });
  }

  async function sendReady(devicesReady: ReadonlyMap<string, ConnectedDevice>, requestId: string) {
    const context = { projectId, workspaceId: projectId, principalId: 'evaluation-device-delivery', requestId, signal: shutdown.signal };
    const candidates = await readyClients(context, [...devicesReady.keys()]);
    for (const clientId of candidates) {
      const device = devicesReady.get(clientId);
      if (!device?.ready || !connected(device)) continue;
      const deliveryId = randomUUID();
      try {
        const target = await authorize(device.authorization, projectId, clientId, deliveryId);
        if (!device.ready || !connected(device)) continue;
        const command = await claim({ ...target, signal: shutdown.signal }, clientId);
        if (!command || !connected(device)) continue;
        device.ready = false;
        device.socket.send(JSON.stringify({ type: 'COMMAND', command }), error => {
          if (error) device.socket.terminate();
        });
      } catch (error) {
        if (!connected(device)) continue;
        if (error instanceof ApplicationError && ['unauthenticated', 'forbidden'].includes(error.definition.category)) {
          device.socket.close(1008, 'Device authorization failed');
        } else {
          onError?.(error, deliveryId);
        }
      }
    }
  }

  const scanner = setInterval(() => {
    if (forwarding || shutdown.signal.aborted) return;
    const ready = new Map([...devices].filter(([, device]) => device.ready && connected(device)));
    if (ready.size === 0) return;
    const requestId = randomUUID();
    forwarding = sendReady(ready, requestId).catch(error => {
      if (!shutdown.signal.aborted) onError?.(error, requestId);
    }).finally(() => { forwarding = undefined; });
  }, options.scanIntervalMs ?? 500).unref();

  const heartbeat = setInterval(() => {
    for (const device of devices.values()) {
      if (!connected(device)) continue;
      if (device.awaitingPong) device.socket.terminate();
      else {
        device.awaitingPong = true;
        device.socket.ping();
      }
    }
  }, 30_000).unref();

  server.on('upgrade', upgrade);
  return {
    async close() {
      shutdown.abort();
      server.off('upgrade', upgrade);
      clearInterval(scanner);
      clearInterval(heartbeat);
      for (const socket of upgrades) socket.destroy();
      for (const device of devices.values()) device.socket.terminate();
      socketServer.close();
      await forwarding;
    },
  };
}
