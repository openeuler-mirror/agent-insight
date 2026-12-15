import { open, unlink } from 'node:fs/promises';
import { createHash, randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { readRasConfig, type LocalRasReceipt } from '../capabilities/ras/ras-config';
import { readPrivateJson } from '../install/device-client-files';
import { deviceIdPattern } from './device-request';
import { openDeviceSpool } from './device-spool';
import type { RasEventInput } from '../../../../packages/core/observation/interfaces/observation-ras-service';

export type NativeRasEvent = Omit<RasEventInput, 'ts'> & { readonly ts?: number | string };
export type Envelope = { clientId?: string; command: { messageId: string } } & (
  | { operation: 'ras.events'; payload: { events: readonly NativeRasEvent[] } }
  | { operation: 'ras.config.ack'; payload: LocalRasReceipt & { status: 'loaded' } }
);
export const maxBytes = 128 * 1024;
export const rasScope = (clientId: string) => 'ras-outbox-' + createHash('sha256').update(clientId).digest('hex').slice(0, 32);
const invalid = () => Error('TERMINAL_RAS_UNAVAILABLE');

/** Resolve the installed device without opening identity.json or passing secrets to the plugin. */
export async function terminalSnapshot(root: string) {
  const service = await readPrivateJson(join(root, 'service.json')) as { startId: string; stateDirectory: string };
  if (service.stateDirectory !== root || !/^[a-f0-9-]{36}$/i.test(service.startId)) throw invalid();
  const path = join(root, 'ready-' + service.startId + '.json');
  const state = await readPrivateJson(path) as { startId: string; clientId: string; rasOutboxAvailable?: boolean;
    ras?: { pid: number; expires: number; receipt?: LocalRasReceipt } };
  if (state.startId !== service.startId || typeof state.clientId !== 'string' || !deviceIdPattern.test(state.clientId) ||
      state.rasOutboxAvailable === false || !state.ras || !Number.isSafeInteger(state.ras.pid) || state.ras.pid <= 0 ||
      !Number.isSafeInteger(state.ras.expires) || state.ras.expires <= Date.now()) throw invalid();
  process.kill(state.ras.pid, 0);
  if (!state.ras.receipt) return;
  const snapshot = await readRasConfig(join(root, 'ras-config'), 'opencode', state.clientId);
  if (!isDeepStrictEqual(snapshot.receipt, state.ras.receipt) || !isDeepStrictEqual(state, await readPrivateJson(path))) throw invalid();
  return snapshot;
}

/** Producer only. The resident worker exclusively owns delivery, rejection and deletion. */
export async function enqueueTerminal(root: string, receipt: LocalRasReceipt, event?: RasEventInput) {
  if (!isDeepStrictEqual((await terminalSnapshot(root))?.receipt, receipt)) throw invalid();
  const queue = await openDeviceSpool<Envelope>(root, rasScope(receipt.clientId), maxBytes + 1024);
  const command = { messageId: randomUUID() };
  const clientId = receipt.clientId;
  await queue.save(event ? { clientId, command, operation: 'ras.events', payload: { events: [event] } }
    : { clientId, command, operation: 'ras.config.ack', payload: { ...receipt, status: 'loaded' } });
}

/** Probe the installed outbox without emitting a delivery or a configuration acknowledgment. */
export async function probeTerminal(root: string) {
  const snapshot = await terminalSnapshot(root);
  if (!snapshot) return;
  const path = join(root, rasScope(snapshot.receipt.clientId), '.' + randomUUID() + '.probe');
  const file = await open(path, 'wx', 0o600);
  try { await file.writeFile('ok'); await file.sync(); }
  finally { await file.close(); await unlink(path); }
  return snapshot;
}
