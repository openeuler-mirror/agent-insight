import { attachTerminal } from './terminal-ras';
import { createHash, randomUUID } from 'node:crypto';
import { renameSync, rmSync } from 'node:fs';
import { mkdtemp, rm, stat, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import type { DevicePlatformReport } from '../../../../packages/core/foundation/device-management/device-lifecycle-service';
import type { RasEventInput } from '../../../../packages/core/observation/interfaces/observation-ras-service';
import { createThinkingLoopDetector } from '../capabilities/ras/opencode-thinking-loop.mjs';
import { configReference, readRasConfig, verifyRasSnapshot, writeRasConfig, type LocalRasReceipt } from '../capabilities/ras/ras-config';
import { DeviceRequestError, deviceIdPattern } from '../communication/device-request';
import { openDeviceSpool } from '../communication/device-spool';
import type { DeviceCommandSocket } from '../communication/evaluation-websocket';

type NativeRasEvent = Omit<RasEventInput, 'ts'> & { readonly ts?: number | string };
type Envelope = { command: { messageId: string } } & (
  | { operation: 'ras.events'; payload: { events: readonly NativeRasEvent[] } }
  | { operation: 'ras.config.ack'; payload: LocalRasReceipt & { status: 'loaded' } }
);
type Reference = Omit<LocalRasReceipt, 'clientId'>;
const maxBytes = 128 * 1024;
const startIdPattern = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i;
const rasOutboxUnavailable = 'DEVICE_RAS_OUTBOX_UNAVAILABLE';

export async function startDeviceControl(options: {
  channel: Pick<DeviceCommandSocket, 'request' | 'onConnected' | 'subscribe'>;
  clientId: string;
  stateDirectory: string;
  configDirectory?: string;
  agentVersion?: string;
  platforms?: DevicePlatformReport;
  discoverPlatforms?: (signal: AbortSignal) => Promise<DevicePlatformReport>;
  readiness?: { path: string; startId: string };
  signal?: AbortSignal;
  onError?: (error: unknown) => void;
}) {
  const { channel, clientId, stateDirectory, agentVersion, platforms = [], readiness, onError } = options;
  if (!deviceIdPattern.test(clientId)) throw new Error('DEVICE_CLIENT_CONFIGURATION_INVALID');
  if (readiness) {
    const invalid = () => new Error('DEVICE_CLIENT_READINESS_CONFIGURATION_INVALID');
    if (!isAbsolute(readiness.path) || !startIdPattern.test(readiness.startId)) throw invalid();
    const parent = await stat(dirname(readiness.path)).catch(() => undefined);
    if (!parent?.isDirectory() || (parent.mode & 0o077) !== 0) throw invalid();
  }
  const directory = resolve(options.configDirectory ?? join(stateDirectory, 'ras-config'));
  const scope = 'ras-outbox-' + createHash('sha256').update(clientId).digest('hex').slice(0, 32);
  const spool = await openDeviceSpool<Envelope>(stateDirectory, scope, maxBytes + 1024).catch(cause => {
    onError?.(new Error(rasOutboxUnavailable, { cause }));
    return undefined;
  });
  let reportedPlatforms = platforms;
  let initialInventory = options.platforms !== undefined;
  let lastDiscovery = initialInventory ? Date.now() : 0;
  const controller = new AbortController();
  const signal = options.signal ? AbortSignal.any([options.signal, controller.signal]) : controller.signal;
  const pending = new Map<string, Reference>();
  let generation = 0;
  let published: number | undefined;
  let initialized = false;
  let unsupported = false;
  let timer: NodeJS.Timeout | undefined;
  let serial: Promise<unknown> = Promise.resolve();

  function run<T>(operation: () => Promise<T>) {
    const next = serial.then(() => { signal.throwIfAborted(); return operation(); });
    serial = next.catch(error => { if (!signal.aborted) onError?.(error); });
    return next;
  }

  async function publishReadiness(current: number, active: AbortSignal) {
    if (!readiness) return;
    const temporary = readiness.path + '.' + randomUUID() + '.tmp';
    try {
      const status = { clientId, startId: readiness.startId, ...(!spool && { rasOutboxAvailable: false }) };
      await writeFile(temporary, JSON.stringify(status) + '\n', { mode: 0o600, flag: 'wx' });
      if (generation !== current || active.aborted) return;
      renameSync(temporary, readiness.path);
      published = current;
    } finally {
      await rm(temporary, { force: true });
    }
  }

  function clearReadiness(current: number) {
    if (!readiness || published !== current) return;
    published = undefined;
    try { rmSync(readiness.path, { force: true }); }
    catch (error) { onError?.(error); }
  }

  async function flush() {
    if (!spool) return;
    for (const record of await spool.pending()) {
      signal.throwIfAborted();
      try {
        const result = await channel.request(record.operation, record.payload, signal) as { ids?: unknown; deliveryStatus?: string };
        if (record.operation === 'ras.events' && (!Array.isArray(result?.ids) || result.ids.length !== record.payload.events.length)) {
          throw new Error('DEVICE_RAS_EVENT_RECEIPT_INVALID');
        }
        if (record.operation === 'ras.config.ack' && result?.deliveryStatus !== 'ras_loaded') throw new Error('DEVICE_CONFIGURATION_LOAD_UNCONFIRMED');
        await spool.remove(record.command.messageId);
      } catch (error) {
        if (!(error instanceof DeviceRequestError) || ![400, 409, 413, 422].includes(error.status)) throw error;
        await spool.archive(record.command.messageId);
        onError?.(error);
      }
    }
  }

  async function pulse(current: number, initial: boolean, connection?: AbortSignal) {
    const active = connection ? AbortSignal.any([signal, connection]) : signal;
    if (generation !== current || active.aborted) return;
    let next = 5;
    try {
      const receipt = await channel.request('device.heartbeat', { agentVersion, includePending: initial }, active) as {
        nextHeartbeatSeconds?: number; refreshCapabilities?: boolean; pendingConfigs?: unknown;
      };
      if (generation !== current || active.aborted) return;
      if (!Number.isSafeInteger(receipt?.nextHeartbeatSeconds) || receipt.nextHeartbeatSeconds! < 5 || receipt.nextHeartbeatSeconds! > 120 ||
          typeof receipt.refreshCapabilities !== 'boolean') throw new Error('DEVICE_CONTROL_HEARTBEAT_INVALID');
      if (initial) {
        const list = receipt.pendingConfigs;
        if (!Array.isArray(list) || list.length > 3 || !list.every(configReference)) throw new Error('DEVICE_CONTROL_HEARTBEAT_INVALID');
        pending.clear();
        for (const ref of list) pending.set(ref.platform, ref);
      }
      const refresh = !!options.discoverPlatforms && ((!initialInventory && receipt.refreshCapabilities) || Date.now() - lastDiscovery >= 60_000);
      initialInventory = false;
      if (refresh && options.discoverPlatforms) {
        reportedPlatforms = await options.discoverPlatforms(active);
        if (generation !== current || active.aborted) return;
        lastDiscovery = Date.now();
      }
      if ((reportedPlatforms.length || options.discoverPlatforms) && (initial || receipt.refreshCapabilities || refresh)) {
        const revision = createHash('sha256').update(JSON.stringify(reportedPlatforms)).digest('hex');
        const accepted = await channel.request('device.capabilities', { revision, platforms: reportedPlatforms }, active) as { acceptedRevision?: string };
        if (readiness && accepted?.acceptedRevision !== revision) throw new Error('DEVICE_CONTROL_CAPABILITIES_UNCONFIRMED');
      }
      if (generation !== current || active.aborted) return;
      if (initial) await publishReadiness(current, active);
      if (generation !== current || active.aborted) return;
      next = receipt.nextHeartbeatSeconds!;
      initialized = true;
      await flush();
    } catch (error) {
      if (active.aborted) return;
      if (initial && error instanceof DeviceRequestError && error.status === 403 && error.code === 'DEVICE_CONTROL_FORBIDDEN') {
        unsupported = true;
        return;
      }
      throw error;
    } finally {
      if (!active.aborted && !unsupported && generation === current) {
        timer = setTimeout(() => { void run(() => pulse(current, !initialized, connection)).catch(() => undefined); }, next * 1000).unref();
      }
    }
  }

  const unsubscribe = channel.subscribe(event => {
    if (event.operation !== 'ras.config' || event.version !== '1' || signal.aborted || unsupported) return;
    void run(async () => {
      const snapshot = verifyRasSnapshot(event.payload, clientId);
      const receipt = await writeRasConfig(directory, snapshot);
      const result = await channel.request('ras.config.ack', { ...receipt, status: 'written' }, signal) as { deliveryStatus?: string };
      if (result?.deliveryStatus !== 'written' && result?.deliveryStatus !== 'ras_loaded') throw new Error('DEVICE_CONFIGURATION_WRITE_UNCONFIRMED');
      pending.delete(receipt.platform);
    }).catch(() => undefined);
  });
  const unsubscribeConnection = channel.onConnected(connection => {
    if (unsupported || signal.aborted) return;
    clearReadiness(generation);
    initialized = false;
    const current = ++generation;
    clearTimeout(timer);
    connection?.addEventListener('abort', () => clearReadiness(current), { once: true });
    void run(() => pulse(current, true, connection)).catch(() => undefined);
  });

  function close() {
    controller.abort();
    clearReadiness(generation);
    clearTimeout(timer);
    unsubscribe();
    unsubscribeConnection();
    options.signal?.removeEventListener('abort', close);
  }
  if (signal.aborted) close();
  else options.signal?.addEventListener('abort', close, { once: true });

  const control = {
    close,
    async publishRasEvents(events: readonly NativeRasEvent[]) {
      if (unsupported) throw new Error('DEVICE_CONTROL_FORBIDDEN');
      if (!events.length || events.length > 32 || Buffer.byteLength(JSON.stringify(events)) > maxBytes) throw new Error('DEVICE_RAS_EVENTS_INVALID');
      if (!spool) throw new Error(rasOutboxUnavailable);
      signal.throwIfAborted();
      const id = randomUUID();
      await spool.save({ command: { messageId: id }, operation: 'ras.events', payload: { events } });
      if (initialized) void run(flush).catch(() => undefined);
      return id;
    },
    async pinOpenCodeConfig(taskSignal?: AbortSignal) {
      if (!spool) throw new Error(rasOutboxUnavailable);
      const deadline = AbortSignal.timeout(12_000);
      const allowed = AbortSignal.any([deadline, signal, ...(taskSignal ? [taskSignal] : [])]);
      let local: Awaited<ReturnType<typeof readRasConfig>> | undefined;
      while (!local) {
        allowed.throwIfAborted();
        if (unsupported) throw new Error('DEVICE_CONTROL_FORBIDDEN');
        if (initialized && !pending.has('opencode')) {
          try {
            local = await run(() => initialized && !pending.has('opencode') ? readRasConfig(directory, 'opencode', clientId) : Promise.resolve(undefined));
          }
          catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
        }
        if (!local) await delay(50, undefined, { signal: allowed });
      }
      createThinkingLoopDetector(local.config);
      const pinned = await mkdtemp(join(resolve(stateDirectory), 'ras-run-'));
      const release = () => rm(pinned, { recursive: true, force: true });
      try {
        await writeRasConfig(pinned, local);
        const expected = local.receipt;
        return { directory: pinned, release,
          async acknowledgeLoaded(proof: unknown, acknowledgementSignal = taskSignal) {
            if (!configReference(proof) || proof.clientId !== expected.clientId || proof.platform !== expected.platform ||
                proof.configRef !== expected.configRef || proof.configVersion !== expected.configVersion || proof.checksum !== expected.checksum) {
              throw new Error('DEVICE_CONFIGURATION_LOAD_PROOF_INVALID');
            }
            acknowledgementSignal?.throwIfAborted();
            await spool.save({ command: { messageId: randomUUID() }, operation: 'ras.config.ack', payload: { ...expected, status: 'loaded' } });
            if (initialized) void run(flush).catch(() => undefined);
          },
        };
      } catch (error) {
        await release();
        throw error;
      }
    },
  };
  if (readiness && spool && process.platform !== 'win32' && !signal.aborted) {
    await attachTerminal(stateDirectory, signal, async () => {
      if (unsupported) throw Error('DEVICE_CONFIGURATION_UNAVAILABLE');
      if (!initialized || pending.has('opencode')) return undefined;
      try { return await readRasConfig(directory, 'opencode', clientId); }
      catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT' &&
            !await stat(join(directory, 'opencode.receipt.json')).catch(() => undefined)) return undefined;
        throw error;
      }
    }, async receipt => {
      await spool.save({ command: { messageId: randomUUID() }, operation: 'ras.config.ack', payload: { ...receipt, status: 'loaded' } });
      void run(flush).catch(() => undefined);
    }, control.publishRasEvents).catch(error => onError?.(error));
  }
  return control;
}
