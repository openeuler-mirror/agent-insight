import { isDeepStrictEqual } from 'node:util';
import { validateEvent } from './terminal-ras';
import { maxBytes, rasScope, type Envelope, type NativeRasEvent } from '../communication/terminal-ras';
import { createHash, randomUUID } from 'node:crypto';
import { renameSync, rmSync } from 'node:fs';
import { mkdtemp, rm, stat, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import type { DevicePlatformReport } from '../../../../packages/core/foundation/device-management/device-lifecycle-service';
import { createThinkingLoopDetector } from '../capabilities/ras/opencode-thinking-loop.mjs';
import { configReference, readRasConfig, verifyRasSnapshot, writeRasConfig, type LocalRasReceipt } from '../capabilities/ras/ras-config';
import { DeviceRequestError, deviceIdPattern } from '../communication/device-request';
import { openDeviceSpool, watchDeviceFiles } from '../communication/device-spool';
import type { DeviceCommandSocket } from '../communication/evaluation-websocket';

type Reference = Omit<LocalRasReceipt, 'clientId'>;
const startIdPattern = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i;
const rasOutboxUnavailable = 'DEVICE_RAS_OUTBOX_UNAVAILABLE';

export async function startDeviceControl(options: {
  channel: Pick<DeviceCommandSocket, 'request' | 'onConnected' | 'subscribe'>;
  clientId: string;
  stateDirectory: string;
  configDirectory?: string;
  agentVersion?: string;
  platforms?: DevicePlatformReport;
  discoverPlatforms?: (signal: AbortSignal, previous: DevicePlatformReport) => Promise<DevicePlatformReport>;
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
  const scope = rasScope(clientId);
  const spool = await openDeviceSpool<Envelope>(stateDirectory, scope, maxBytes + 1024).catch(cause => {
    onError?.(new Error(rasOutboxUnavailable, { cause }));
    return undefined;
  });
  let reportedPlatforms = platforms;
  let initialInventory = options.platforms !== undefined;
  let retryDiscovery = false;
  let lastDiscovery = initialInventory ? Date.now() : 0;
  const controller = new AbortController();
  const signal = options.signal ? AbortSignal.any([options.signal, controller.signal]) : controller.signal;
  const pending = new Map<string, Reference>();
  let generation = 0;
  let heartbeatSeconds = 30;
  let connected: AbortSignal | undefined;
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

  async function publishReadiness(current: number, active: AbortSignal, seconds = heartbeatSeconds) {
    if (!readiness) return;
    const temporary = readiness.path + '.' + randomUUID() + '.tmp';
    try {
      const receipt = spool && !pending.has('opencode')
        ? await readRasConfig(directory, 'opencode', clientId).then(s => s.receipt, () => undefined) : undefined;
      const status = { clientId, startId: readiness.startId, ...(spool
        ? { ras: { pid: process.pid, expires: Date.now() + seconds * 2000, receipt } }
        : { rasOutboxAvailable: false }) };
      await writeFile(temporary, JSON.stringify(status) + '\n', { mode: 0o600, flag: 'wx' });
      if (generation !== current || active.aborted || connected?.aborted) return;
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

  const invalidRecord = () => new Error('DEVICE_RAS_RECORD_INVALID');

  async function flush() {
    if (!spool) return;
    const rejected = async (id: string, error: unknown) => {
      await spool.archive(id);
      onError?.(error);
    };
    for (const record of await spool.pending(rejected)) {
      if (!initialized || connected?.aborted || unsupported) return;
      try {
        if (record.clientId !== undefined && record.clientId !== clientId) throw invalidRecord();
        if (record.operation === 'ras.config.ack') {
          if (!configReference(record.payload) || record.payload.clientId !== clientId ||
              record.payload.platform !== 'opencode') throw invalidRecord();
          const active = await readRasConfig(directory, 'opencode', clientId);
          const next = pending.get('opencode');
          if (next && (next.configVersion !== record.payload.configVersion || next.checksum !== record.payload.checksum)) throw invalidRecord();
          if (!isDeepStrictEqual(record.payload, { ...active.receipt, status: 'loaded' })) throw invalidRecord();
        } else if (record.operation === 'ras.events') {
          const { events } = record.payload;
          if (!Array.isArray(events) || !events.length || events.length > 32 ||
              Object.keys(record.payload).length !== 1 || Buffer.byteLength(JSON.stringify(events)) > maxBytes) throw invalidRecord();
          events.forEach(validateEvent);
        } else throw invalidRecord();
      } catch {
        await rejected(record.command.messageId, invalidRecord());
        continue;
      }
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
      const refresh = !!options.discoverPlatforms && (retryDiscovery || (!initialInventory && receipt.refreshCapabilities) || Date.now() - lastDiscovery >= 60_000);
      initialInventory = false;
      if (refresh && options.discoverPlatforms) {
        const discovered = await options.discoverPlatforms(active, reportedPlatforms);
        if (generation !== current || active.aborted) return;
        reportedPlatforms = discovered;
        lastDiscovery = Date.now();
      }
      if ((reportedPlatforms.length || options.discoverPlatforms) && (initial || receipt.refreshCapabilities || refresh)) {
        const revision = createHash('sha256').update(JSON.stringify(reportedPlatforms)).digest('hex');
        const accepted = await channel.request('device.capabilities', { revision, platforms: reportedPlatforms }, active) as { acceptedRevision?: string };
        if (readiness && accepted?.acceptedRevision !== revision) throw new Error('DEVICE_CONTROL_CAPABILITIES_UNCONFIRMED');
      }
      if (generation !== current || active.aborted) return;
      heartbeatSeconds = receipt.nextHeartbeatSeconds!;
      await publishReadiness(current, active);
      if (generation !== current || active.aborted) return;
      next = receipt.nextHeartbeatSeconds!;
      // Retry once after a partial probe, then use the normal discovery cadence during a prolonged outage.
      if (initial || refresh) {
        retryDiscovery = !retryDiscovery && reportedPlatforms.some(platform => platform.evaluationAgents?.some(agent =>
          agent.teamSync && Object.values(agent.teamSync).some(entry => entry.state !== 'ready')));
        if (retryDiscovery) next = Math.min(10, next);
      }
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
      pending.set(snapshot.receipt.platform, snapshot.receipt);
      if (published === generation) await publishReadiness(generation, signal);
      const receipt = await writeRasConfig(directory, snapshot);
      const result = await channel.request('ras.config.ack', { ...receipt, status: 'written' }, signal) as { deliveryStatus?: string };
      if (result?.deliveryStatus !== 'written' && result?.deliveryStatus !== 'ras_loaded') throw new Error('DEVICE_CONFIGURATION_WRITE_UNCONFIRMED');
      pending.delete(receipt.platform);
      if (published === generation) await publishReadiness(generation, signal);
    }).catch(() => undefined);
  });
  const unsubscribeConnection = channel.onConnected(connection => {
    if (unsupported || signal.aborted) return;
    clearReadiness(generation);
    initialized = false;
    connected = connection;
    const current = ++generation;
    clearTimeout(timer);
    connection?.addEventListener('abort', () => {
      if (generation === current) initialized = false;
      clearReadiness(current);
    }, { once: true });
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
  // Only the resident device consumes. A burst during delivery requests one more serial pass.
  if (spool && readiness) {
    let scheduled = false;
    let dirty = false;
    function wake() {
      if (!initialized || unsupported || signal.aborted || connected?.aborted) return;
      if (scheduled) { dirty = true; return; }
      scheduled = true;
      void run(flush).catch(() => undefined).finally(() => {
        scheduled = false;
        if (dirty) { dirty = false; wake(); }
      });
    }
    watchDeviceFiles(join(stateDirectory, scope), name => name.endsWith('.json'), wake, signal);
  }
  return control;
}
