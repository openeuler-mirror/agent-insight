import { randomUUID } from 'node:crypto';
import { STATUS_CODES, type IncomingMessage, type Server } from 'node:http';
import type { Duplex } from 'node:stream';
import WebSocket, { WebSocketServer } from 'ws';
import type { WorkspaceContext } from '../../../../../../packages/core/foundation/common/context/call-context';
import { ApplicationError, httpStatusForError } from '../../../../../../packages/core/foundation/common/errors/runtime';
import { deviceCommandReadyOperation } from '../../../../../../packages/core/foundation/device-protocol/schemas/socket';
import type {
  DeviceCommandLane, DeviceSocketCancel, DeviceSocketCapability, DeviceSocketCommand, DeviceSocketEvent, DeviceSocketReceipt, DeviceSocketRequest,
  DeviceSocketState,
} from '../../../../../../packages/core/foundation/device-protocol/schemas/socket';
import type { createDeviceExecutionAuthorizer } from './device-execution';
import { createWorkTrigger } from '../../../runtime/work-trigger';

const commandPath = /^\/v1\/projects\/([A-Za-z0-9_-]{1,128})\/clients\/([A-Za-z0-9_-]{1,128})\/commands$/;
const identifier = /^[A-Za-z0-9_.-]{1,128}$/;
const maxPayload = 2 * 1024 * 1024 + 4096;
const publisherRetryMs = 30_000;
const staleCommandCodes = new Set(['DEVICE_COMMAND_ATTEMPT_STALE', 'FAULT_LEASE_INVALID', 'BENCHMARK_DEVICE_ATTEMPT_STALE']);
type SocketContext = WorkspaceContext & { readonly ownerId?: string };
type AckFrame = Extract<DeviceSocketRequest, { type: 'ACK' }>;
type ProgressFrame = Extract<DeviceSocketRequest, { type: 'PROGRESS' }>;
type ResultFrame = Extract<DeviceSocketRequest, { type: 'RESULT' }>;
type Candidate = { readonly clientId: string; readonly context: SocketContext; readonly inventory?: unknown };

export interface DeviceSocketHandler {
  readonly type: string;
  readonly version: string;
  readonly harborLane?: boolean;
  /** Only persist the handler-approved public subset of a device inventory. */
  publicInventory?(inventory: unknown): unknown;
  register?(context: SocketContext, clientId: string, inventory?: unknown): Promise<void>;
  unregister?(context: SocketContext, clientId: string): Promise<void>;
  refresh?(context: WorkspaceContext, candidates: readonly Candidate[]): Promise<void>;
  readyClients?(context: WorkspaceContext, candidates: readonly Candidate[], lane?: DeviceCommandLane): Promise<readonly string[]>;
  claim(context: SocketContext, clientId: string, inventory?: unknown, lane?: DeviceCommandLane): Promise<DeviceSocketCommand | null>;
  acknowledge(context: SocketContext, clientId: string, frame: AckFrame): Promise<DeviceSocketState>;
  renew?(context: SocketContext, clientId: string, active: Omit<DeviceSocketCancel, 'type'>): Promise<void>;
  readonly independentResults?: boolean;
  independentProgress?(progress: unknown): boolean;
  progress?(context: SocketContext, clientId: string, frame: ProgressFrame): Promise<{ state: DeviceSocketState; data?: unknown }>;
  complete(context: SocketContext, clientId: string, frame: ResultFrame): Promise<DeviceSocketState | { state: 'received' }>;
  stops?(context: SocketContext, clientId: string, active: Omit<DeviceSocketCancel, 'type'>): Promise<readonly Omit<DeviceSocketCancel, 'type'>[]>;
}

export interface DeviceSocketOperation {
  readonly operation: string;
  readonly version: string;
  readonly subscribes?: string;
  handle(context: SocketContext, clientId: string, payload: unknown, authorization?: string): Promise<unknown>;
}

export interface DeviceSocketPublisher {
  readonly operation: string;
  readonly version: string;
  readyClients?(context: WorkspaceContext, candidates: readonly Candidate[]): Promise<readonly string[]>;
  messages(context: SocketContext, clientId: string): Promise<readonly { id: string; payload: unknown }[]>;
}

interface DeviceExecutionSocketOptions {
  readonly projectId: string;
  readonly authorize: ReturnType<typeof createDeviceExecutionAuthorizer>;
  readonly defaultCapability?: DeviceSocketCapability;
  readonly acceptsCapability?: (context: SocketContext, capability: DeviceSocketCapability) => boolean;
  readonly handlers: readonly DeviceSocketHandler[];
  readonly operations?: readonly DeviceSocketOperation[];
  readonly publishers?: readonly DeviceSocketPublisher[];
  readonly onCapabilities?: (context: SocketContext, clientId: string,
    capabilities: readonly DeviceSocketCapability[]) => Promise<void>;
  readonly onError?: (failure: unknown, requestId: string) => void;
  readonly scanIntervalMs?: number;
  readonly heartbeatIntervalMs?: number;
}

interface ConnectedDevice {
  readonly clientId: string;
  readonly authorization?: string;
  readonly socket: WebSocket;
  readonly subscriptions: Map<string, Map<string, number>>;
  context: SocketContext;
  capabilities: ReadonlyMap<DeviceSocketHandler, unknown>;
  readonly active: Map<string, { handler: DeviceSocketHandler; messageId: string; attempt: number }>;
  last?: DeviceSocketHandler;
  readonly ready: Set<DeviceCommandLane | undefined>;
  awaitingPong: boolean;
}

function rejectUpgrade(socket: Duplex, status: number) {
  if (socket.writable) {
    socket.end(`HTTP/1.1 ${status} ${STATUS_CODES[status]}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
  }
}

const record = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);
const validId = (value: unknown): value is string => typeof value === 'string' && identifier.test(value);
const key = (type: string, version: string) => type + '@' + version;
const wireError = (code: string, category: 'invalid-input' | 'forbidden') =>
  new ApplicationError({ code, category, safeMessage: 'Invalid device command frame.', retryable: false });

function readFrame(raw: WebSocket.RawData): Record<string, unknown> {
  const value: unknown = JSON.parse(Array.isArray(raw) ? Buffer.concat(raw).toString('utf8') :
    Buffer.isBuffer(raw) ? raw.toString('utf8') : Buffer.from(raw).toString('utf8'));
  if (!record(value)) throw wireError('INVALID_DEVICE_MESSAGE', 'invalid-input');
  return value;
}

function readRequest(frame: Record<string, unknown>): DeviceSocketRequest {
  const { type, requestId, commandType, version, messageId, attempt, receivedDigest, result } = frame;
  if (!validId(requestId) || !validId(commandType) || !validId(version) || !validId(messageId) ||
    typeof attempt !== 'number' || !Number.isSafeInteger(attempt) || attempt < 1 || attempt > 2_147_483_647) {
    throw wireError('INVALID_DEVICE_MESSAGE', 'invalid-input');
  }
  const header = { requestId, commandType, version, messageId, attempt };
  if (type === 'ACK' && typeof receivedDigest === 'string' && /^sha256:[a-f0-9]{64}$/.test(receivedDigest)) {
    return { ...header, type, receivedDigest };
  }
  if (type === 'RESULT' && Object.hasOwn(frame, 'result')) return { ...header, type, result };
  if (type === 'PROGRESS' && Object.hasOwn(frame, 'progress')) return { ...header, type, progress: frame.progress };
  throw wireError('INVALID_DEVICE_MESSAGE', 'invalid-input');
}

export function createDeviceExecutionSocket(server: Server, options: DeviceExecutionSocketOptions) {
  const { projectId, authorize, onError } = options;
  const handlers = new Map(options.handlers.map(handler => [key(handler.type, handler.version), handler]));
  const operations = new Map(options.operations?.map(operation => [key(operation.operation, operation.version), operation]));
  const socketServer = new WebSocketServer({ noServer: true, maxPayload, perMessageDeflate: false });
  const devices = new Map<string, ConnectedDevice>();
  const upgrades = new Set<Duplex>();
  const shutdown = new AbortController();

  function connected(device: ConnectedDevice) {
    return !shutdown.signal.aborted && devices.get(device.clientId) === device && device.socket.readyState === WebSocket.OPEN;
  }

  async function authenticated(device: ConnectedDevice, requestId: string): Promise<SocketContext> {
    const context = await authorize(device.authorization, projectId, device.clientId, requestId);
    device.context = context;
    return { ...context, signal: shutdown.signal };
  }

  function send(device: ConnectedDevice, frame: object) {
    if (connected(device)) device.socket.send(JSON.stringify(frame), failure => {
      if (failure) device.socket.terminate();
    });
  }

  function handleFailure(device: ConnectedDevice, error: unknown, requestId: string) {
    if (!connected(device)) return;
    if (error instanceof ApplicationError && ['unauthenticated', 'forbidden'].includes(error.definition.category)) {
      device.socket.close(1008, 'Device authorization failed');
    } else onError?.(error, requestId);
  }

  function capabilityMap(context: SocketContext, raw: unknown) {
    const entries = raw === undefined && options.defaultCapability ? [options.defaultCapability] : raw;
    if (!Array.isArray(entries) || entries.length < 1 || entries.length > 16) {
      throw wireError('INVALID_DEVICE_CAPABILITIES', 'invalid-input');
    }
    const available = new Map<DeviceSocketHandler, unknown>();
    for (const entry of entries) {
      if (!record(entry) || !validId(entry.type) || !validId(entry.version)) throw wireError('INVALID_DEVICE_CAPABILITIES', 'invalid-input');
      const handler = handlers.get(key(entry.type, entry.version));
      if (handler && options.acceptsCapability?.(context, handler) !== false) available.set(handler, entry.inventory);
    }
    if (!available.size) throw wireError('DEVICE_CAPABILITIES_UNSUPPORTED', 'invalid-input');
    return available;
  }

  async function register(device: ConnectedDevice, capabilities: ReadonlyMap<DeviceSocketHandler, unknown>) {
    const report = (entries: ReadonlyMap<DeviceSocketHandler, unknown>) =>
      [...entries].map(([handler, inventory]) => ({ type: handler.type, version: handler.version,
        ...(handler.publicInventory && { inventory: handler.publicInventory(inventory) }) }))
        .sort((left, right) => (left.type + '@' + left.version).localeCompare(right.type + '@' + right.version));
    const advertised = report(capabilities);
    const previous = report(device.capabilities);
    const relevant = [...capabilities].filter(([handler, inventory]) => handler.register &&
      (!device.capabilities.has(handler) || JSON.stringify(device.capabilities.get(handler)) !== JSON.stringify(inventory)));
    const removed = [...device.capabilities.keys()].filter(handler => handler.unregister && !capabilities.has(handler));
    if (relevant.length || removed.length) {
      const context = await authenticated(device, randomUUID());
      if (!connected(device)) return;
      for (const handler of removed) await handler.unregister?.(context, device.clientId);
      for (const [handler, inventory] of relevant) await handler.register?.(context, device.clientId, inventory);
    }
    device.capabilities = capabilities;
    if (options.onCapabilities && JSON.stringify(previous) !== JSON.stringify(advertised)) {
      await options.onCapabilities(device.context, device.clientId, advertised);
    }
  }

  async function runOperation(device: ConnectedDevice, context: SocketContext, frame: Record<string, unknown>) {
    const { operation, version, payload } = frame;
    if (!validId(operation) || !validId(version) || !Object.hasOwn(frame, 'payload')) {
      throw wireError('INVALID_DEVICE_MESSAGE', 'invalid-input');
    }
    if (operation === deviceCommandReadyOperation && version === '1') {
      if (!record(payload)) throw wireError('INVALID_DEVICE_MESSAGE', 'invalid-input');
      if (payload.lane === undefined && !Object.hasOwn(payload, 'capabilities')) return true;
      if (payload.lane !== undefined && payload.lane !== 'standard' && payload.lane !== 'harbor') {
        throw wireError('INVALID_DEVICE_MESSAGE', 'invalid-input');
      }
      await register(device, capabilityMap(device.context, payload.capabilities));
      if (payload.lane !== undefined) device.ready.add(payload.lane);
      forwarding.wake();
      return true;
    }
    const handler = operations.get(key(operation, version));
    if (!handler) throw wireError('DEVICE_OPERATION_UNSUPPORTED', 'invalid-input');
    const data = await handler.handle(context, device.clientId, payload, device.authorization);
    if (handler.subscribes && !device.subscriptions.has(handler.subscribes)) {
      device.subscriptions.set(handler.subscribes, new Map());
      forwarding.wake();
    }
    return data;
  }

  async function runCommandRequest(device: ConnectedDevice, context: SocketContext, request: DeviceSocketRequest) {
    const handler = handlers.get(key(request.commandType, request.version));
    if (!handler) throw wireError('DEVICE_COMMAND_UNSUPPORTED', 'invalid-input');
    if (request.type === 'PROGRESS') {
      if (!handler.progress) throw wireError('DEVICE_OPERATION_UNSUPPORTED', 'invalid-input');
      return handler.progress(context, device.clientId, request);
    }
    const state = request.type === 'ACK' ? await handler.acknowledge(context, device.clientId, request) :
      await handler.complete(context, device.clientId, request);
    // A partial result is acknowledged without changing the active command.
    if (typeof state !== 'string') return state;
    const { messageId, attempt } = request;
    const active = device.active.get(messageId);
    if (state === 'received') {
      if ((handler.renew || handler.stops) && (!active || active.attempt <= attempt)) {
        device.active.set(messageId, { handler, messageId, attempt });
      }
    } else if (active?.attempt === attempt && active.handler === handler) {
      device.active.delete(messageId);
    }
    return { state };
  }

  async function receive(device: ConnectedDevice, frame: Record<string, unknown>) {
    if (frame.type === 'READY') {
      try {
        await register(device, capabilityMap(device.context, frame.capabilities));
        device.ready.add(undefined);
        forwarding.wake();
      } catch (error) {
        if (error instanceof ApplicationError && error.definition.category === 'invalid-input') {
          device.socket.close(1008, error.definition.code);
        } else handleFailure(device, error, randomUUID());
      }
      return;
    }
    if (!validId(frame.requestId) || !['REQUEST', 'ACK', 'PROGRESS', 'RESULT'].some(type => type === frame.type)) {
      device.socket.close(1008, 'Invalid device frame');
      return;
    }
    const requestId = randomUUID();
    let receipt: DeviceSocketReceipt;
    let commandRequest: DeviceSocketRequest | undefined;
    try {
      const context = await authenticated(device, requestId);
      if (!connected(device)) return;
      if (frame.type !== 'REQUEST') commandRequest = readRequest(frame);
      const response = commandRequest ? await runCommandRequest(device, context, commandRequest) :
        { data: await runOperation(device, context, frame) };
      receipt = { type: 'RECEIPT', requestId: frame.requestId, ...response };
    } catch (error) {
      const status = error instanceof ApplicationError ? httpStatusForError(error.definition.category) : 500;
      const code = error instanceof ApplicationError ? error.definition.code : 'DEVICE_COMMAND_FAILED';
      if (commandRequest && staleCommandCodes.has(code)) {
        const active = device.active.get(commandRequest.messageId);
        if (active?.attempt === commandRequest.attempt &&
            active.handler === handlers.get(key(commandRequest.commandType, commandRequest.version))) {
          device.active.delete(commandRequest.messageId);
        }
      }
      if (status >= 500) onError?.(error, requestId);
      receipt = { type: 'RECEIPT', requestId: frame.requestId, error: { status, code } };
    }
    if (receipt.state === 'received' && frame.type === 'ACK' && typeof frame.messageId === 'string') {
      await sendStops(device, requestId, frame.messageId);
    }
    send(device, receipt);
  }

  function track(socket: WebSocket, clientId: string, authorization: string | undefined, context: SocketContext) {
    devices.get(clientId)?.socket.terminate();
    const device: ConnectedDevice = { clientId, authorization, socket, context, capabilities: new Map(),
      subscriptions: new Map(), active: new Map(), ready: new Set(), awaitingPong: false };
    let requests = Promise.resolve();
    const uploads = new Map<string, Promise<void>>();
    let pending = 0;
    let pendingBytes = 0;
    devices.set(clientId, device);
    socket.on('error', () => socket.terminate());
    socket.on('close', () => {
      if (devices.get(clientId) === device) devices.delete(clientId);
    });
    socket.on('pong', () => {
      if (!device.awaitingPong) return;
      device.awaitingPong = false;
      if (!device.active.size) return;
      const requestId = randomUUID();
      requests = requests.then(async () => {
        if (!connected(device)) return;
        const context = await authenticated(device, requestId);
        if (!connected(device)) return;
        for (const active of device.active.values()) {
          try { await active.handler.renew?.(context, clientId, active); }
          catch (error) { handleFailure(device, error, requestId); }
        }
      }).catch(error => handleFailure(device, error, requestId));
    });
    socket.on('message', (frame, binary) => {
      if (!connected(device)) return;
      const bytes = Array.isArray(frame) ? frame.reduce((total, part) => total + part.byteLength, 0) : frame.byteLength;
      if (binary || pending >= 32 || pendingBytes + bytes > maxPayload * 2) {
        socket.close(1008, 'Unexpected device frame');
        return;
      }
      let message: Record<string, unknown>;
      try { message = readFrame(frame); }
      catch { socket.close(1008, 'Invalid device frame'); return; }
      const handler = validId(message.commandType) && validId(message.version)
        ? handlers.get(key(message.commandType, message.version)) : undefined;
      const independent = message.type === 'PROGRESS' && handler?.independentProgress?.(message.progress);
      // Keep ACK/replay ordered for the same command without blocking READY for the next case.
      const id = handler?.independentResults && validId(message.messageId) ? message.messageId : undefined;
      const previous = id && uploads.get(id);
      pending++;
      pendingBytes += bytes;
      const response = requests.then(async () => {
        if (previous) await previous;
        if (connected(device)) await receive(device, message);
      }).catch(error => handleFailure(device, error, randomUUID())).finally(() => {
        pending--;
        pendingBytes -= bytes;
      });
      // Progress starts after preceding ordered frames such as ACK. Its receipt must not gate a later RESULT.
      if (id && message.type === 'RESULT') {
        uploads.set(id, response);
        void response.then(() => { if (uploads.get(id) === response) uploads.delete(id); });
      } else if (!independent) requests = response;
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
      const context = await authorize(authorization, requestedProject, clientId, requestId);
      if (shutdown.signal.aborted || socket.destroyed) return;
      socketServer.handleUpgrade(req, socket, head, opened => track(opened, clientId, authorization, context));
    })().catch(error => {
      const status = error instanceof ApplicationError ? httpStatusForError(error.definition.category) : 500;
      if (status >= 500) onError?.(error, requestId);
      rejectUpgrade(socket, status);
    }).finally(() => {
      clearTimeout(timeout);
      upgrades.delete(socket);
    });
  }

  async function sendReady(devicesReady: readonly ConnectedDevice[], requestId: string, lane?: DeviceCommandLane) {
    const context = { projectId, workspaceId: projectId, principalId: 'device-delivery', requestId, signal: shutdown.signal };
    const readyByHandler = new Map<DeviceSocketHandler, ReadonlySet<string>>();
    for (const handler of handlers.values()) {
      if (lane === 'harbor' && !handler.harborLane) continue;
      const candidates = devicesReady.filter(device => device.capabilities.has(handler));
      if (!candidates.length) continue;
      try {
        const ids = handler.readyClients ? await handler.readyClients(context,
          candidates.map(device => ({ clientId: device.clientId, context: device.context, inventory: device.capabilities.get(handler) })), lane)
          : candidates.map(device => device.clientId);
        readyByHandler.set(handler, new Set(ids));
      } catch (error) { onError?.(error, requestId); }
    }
    for (const device of devicesReady) {
      const { clientId } = device;
      const candidates = [...device.capabilities.keys()].filter(handler => readyByHandler.get(handler)?.has(clientId));
      if (candidates.length > 1 && candidates[0] === device.last) candidates.push(candidates.shift()!);
      if (!candidates.length || !device.ready.has(lane) || !connected(device)) continue;
      const deliveryId = randomUUID();
      try {
        const target = await authenticated(device, deliveryId);
        if (!device.ready.has(lane) || !connected(device)) continue;
        for (const handler of candidates) {
          if (!device.capabilities.has(handler)) continue;
          const command = await handler.claim(target, clientId, device.capabilities.get(handler), lane);
          if (!connected(device)) break;
          if (!command) continue;
          device.ready.delete(lane);
          device.last = handler;
          if (handler.stops) device.active.set(command.messageId, { handler, messageId: command.messageId, attempt: command.attempt });
          send(device, { type: 'COMMAND', command, ...(lane && { lane }) });
          break;
        }
      } catch (error) { handleFailure(device, error, deliveryId); }
    }
  }

  async function sendStops(device: ConnectedDevice, requestId: string, messageId?: string) {
    const activeCommands = messageId ? [device.active.get(messageId)] : [...device.active.values()];
    if (!activeCommands.some(active => active?.handler.stops) || !connected(device)) return;
    try {
      const context = await authenticated(device, requestId);
      for (const active of activeCommands) {
        if (!active?.handler.stops || !connected(device)) continue;
        try {
          const stops = await active.handler.stops(context, device.clientId, { messageId: active.messageId, attempt: active.attempt });
          if (device.active.get(active.messageId) !== active) continue;
          for (const stop of stops) {
            if (stop.messageId === active.messageId && stop.attempt === active.attempt) send(device, { type: 'CANCEL', ...stop });
          }
        } catch (error) { handleFailure(device, error, requestId); }
      }
    } catch (error) { handleFailure(device, error, requestId); }
  }

  async function sendEvents(publisher: DeviceSocketPublisher) {
    const candidates = [...devices.values()].filter(device => device.subscriptions.has(publisher.operation) && connected(device));
    if (!candidates.length) return;
    const requestId = randomUUID();
    const context = { projectId, workspaceId: projectId, principalId: 'device-notification', requestId, signal: shutdown.signal };
    const eligible = publisher.readyClients ? new Set(await publisher.readyClients(context, candidates)) : undefined;
    for (const device of candidates) {
      if ((eligible && !eligible.has(device.clientId)) || !connected(device)) continue;
      const sent = device.subscriptions.get(publisher.operation)!;
      try {
        const target = await authenticated(device, requestId);
        if (!connected(device)) continue;
        const messages = await publisher.messages(target, device.clientId);
        const pending = new Set(messages.map(message => message.id));
        const now = Date.now();
        for (const id of sent.keys()) if (!pending.has(id)) sent.delete(id);
        for (const message of messages) {
          if ((sent.get(message.id) ?? 0) > now) continue;
          const event: DeviceSocketEvent = { type: 'EVENT', operation: publisher.operation, version: publisher.version,
            payload: message.payload };
          send(device, event);
          sent.set(message.id, now + publisherRetryMs);
        }
      } catch (error) { handleFailure(device, error, requestId); }
    }
  }

  const forwarding = createWorkTrigger(async () => {
    const lanes = [undefined, 'standard', 'harbor'] as const;
    for (const lane of lanes) {
      const ready = [...devices.values()].filter(device => device.ready.has(lane) && connected(device));
      if (ready.length) await sendReady(ready, randomUUID(), lane);
    }
    for (const device of devices.values()) if (device.active.size) await sendStops(device, randomUUID());
    for (const publisher of options.publishers ?? []) {
      try { await sendEvents(publisher); }
      catch (error) { onError?.(error, randomUUID()); }
    }
  }, error => onError?.(error, randomUUID()));
  const scanner = setInterval(forwarding.wake, options.scanIntervalMs ?? 10_000).unref();
  const presence = createWorkTrigger(async () => {
    const requestId = randomUUID();
    const context = { projectId, workspaceId: projectId, principalId: 'device-presence', requestId, signal: shutdown.signal };
    for (const handler of handlers.values()) {
      if (!handler.refresh) continue;
      const candidates = [...devices.values()].filter(device => connected(device) && device.capabilities.has(handler));
      if (candidates.length) await handler.refresh(context, candidates);
    }
  }, error => onError?.(error, randomUUID()));
  const presenceTimer = setInterval(presence.wake, 30_000).unref();

  const heartbeat = setInterval(() => {
    for (const device of devices.values()) {
      if (!connected(device)) continue;
      if (device.awaitingPong) device.socket.terminate();
      else {
        device.awaitingPong = true;
        device.socket.ping();
      }
    }
  }, options.heartbeatIntervalMs ?? 30_000).unref();

  server.on('upgrade', upgrade);
  return {
    wake: forwarding.wake,
    async close() {
      shutdown.abort();
      server.off('upgrade', upgrade);
      clearInterval(scanner);
      clearInterval(presenceTimer);
      clearInterval(heartbeat);
      for (const socket of upgrades) socket.destroy();
      for (const device of devices.values()) device.socket.terminate();
      socketServer.close();
      await Promise.all([forwarding.close(), presence.close()]);
    },
  };
}
