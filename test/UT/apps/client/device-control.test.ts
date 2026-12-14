import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { chmod, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { startDeviceControl } from '../../../../apps/client/src/bootstrap/device-control';
import { DeviceRequestError } from '../../../../apps/client/src/communication/device-request';
import type { DeviceSocketEvent } from '../../../../apps/client/src/communication/evaluation-websocket';

test('publishes readiness only after the live connection confirms the requested inventory', async t => {
  const stateDirectory = await mkdtemp(join(tmpdir(), 'readiness-device-control-'));
  t.after(() => rm(stateDirectory, { recursive: true, force: true }));
  const path = join(stateDirectory, 'ready.json');
  const startId = randomUUID();
  const clientId = 'registered-device';
  const errors: unknown[] = [];
  const inventory: { revision: string; accept(value: unknown): void }[] = [];
  let online: ((signal?: AbortSignal) => void) | undefined;
  let discoveries = 0;
  let refresh = true;
  const options: Parameters<typeof startDeviceControl>[0] = { stateDirectory, clientId, readiness: { path, startId },
    platforms: [{ id: 'xiaoo' }], async discoverPlatforms() {
      discoveries++;
      return [{ id: 'opencode', evaluationAgents: [{ id: 'plan', label: 'plan', models: [] }] }];
    }, onError: error => errors.push(error), channel: {
      onConnected(listener) { online = listener; return () => { online = undefined; }; },
      subscribe() { return () => {}; },
      async request(operation, payload) {
        if (operation === 'device.heartbeat') return { nextHeartbeatSeconds: 30, refreshCapabilities: refresh, pendingConfigs: [] };
        assert.equal(operation, 'device.capabilities');
        return new Promise(accept => inventory.push({ revision: (payload as { revision: string }).revision, accept }));
      },
    },
  };
  const control = await startDeviceControl(options);
  t.after(control.close);
  async function wait(predicate: () => boolean, name: string) {
    for (let attempt = 0; attempt < 100; attempt++) {
      if (predicate()) return;
      await delay(10);
    }
    assert.fail('Timed out waiting for ' + name);
  }
  const older = new AbortController();
  online?.(older.signal);
  await wait(() => inventory.length === 1, 'older capability request');
  assert.equal(existsSync(path), false);
  assert.equal(discoveries, 0);
  refresh = false;
  older.abort();
  inventory[0].accept({ acceptedRevision: inventory[0].revision });
  await delay(20);
  assert.equal(existsSync(path), false);

  const live = new AbortController();
  online?.(live.signal);
  await wait(() => inventory.length === 2, 'live capability request');
  inventory[1].accept({ acceptedRevision: 'older-revision' });
  await wait(() => errors.length === 1, 'rejected inventory acknowledgement');
  assert.equal(existsSync(path), false);
  live.abort();

  const reconnected = new AbortController();
  refresh = true;
  online?.(reconnected.signal);
  await wait(() => inventory.length === 3, 'reconnected capability request');
  assert.equal(discoveries, 1);
  assert.notEqual(inventory[2].revision, inventory[1].revision);
  inventory[2].accept({ acceptedRevision: inventory[2].revision });
  await wait(() => existsSync(path), 'current generation marker');
  assert.deepEqual(JSON.parse(await readFile(path, 'utf8')), { clientId, startId });
  reconnected.abort();
  assert.equal(existsSync(path), false);
  control.close();

  const rasSpoolScope = 'ras-outbox-' + createHash('sha256').update(clientId).digest('hex').slice(0, 32);
  await chmod(join(stateDirectory, rasSpoolScope), 0o755);
  const degraded = await startDeviceControl(options);
  t.after(degraded.close);
  assert.match(String(errors.at(-1)), /DEVICE_RAS_OUTBOX_UNAVAILABLE/);
  online?.();
  await wait(() => inventory.length === 4, 'capability request with an unavailable RAS outbox');
  inventory[3].accept({ acceptedRevision: inventory[3].revision });
  await wait(() => existsSync(path), 'ready marker with an unavailable RAS outbox');
  assert.deepEqual(JSON.parse(await readFile(path, 'utf8')), { clientId, startId, rasOutboxAvailable: false });
  await assert.rejects(degraded.pinOpenCodeConfig(), /DEVICE_RAS_OUTBOX_UNAVAILABLE/);
});

test('device control ignores invalid snapshots, pins exact loaded bytes and replays durable events on reconnect', async t => {
  const stateDirectory = await mkdtemp(join(tmpdir(), 'device-control-test-'));
  t.after(() => rm(stateDirectory, { recursive: true, force: true }));
  const directory = join(stateDirectory, 'ras-config');
  const calls: { operation: string; payload: any }[] = [];
  const errors: unknown[] = [];
  let online: (() => void) | undefined;
  let receive: ((event: DeviceSocketEvent) => void) | undefined;
  let eventUploadSucceeds = false;
  let loadAcknowledgementSucceeds = false;
  const config = { enabled: true, detectors: { llm_thinking_loop: { enabled: true, detection_start_chars: 100,
    window_max_chars: 400, loop_repeat_threshold: 3, similar_clause_sim_threshold: 0.8 } } };
  const body = JSON.stringify(config);
  const checksum = 'sha256:' + createHash('sha256').update(body).digest('hex');
  const reference = { platform: 'opencode', configRef: 'reference-1', configVersion: 'ras-config@1-1-reference-1', checksum };
  const snapshot = { ...reference, config, scope: 'client', schemaVersion: 'ras-config@1', clientId: 'test-device', expiresAt: new Date(Date.now() + 60_000).toISOString() };
  const control = await startDeviceControl({ stateDirectory, clientId: 'test-device', onError: error => errors.push(error), channel: {
    onConnected(listener) { online = listener; return () => { online = undefined; }; },
    subscribe(listener) { receive = listener; return () => { receive = undefined; }; },
    async request(operation, payload) {
      calls.push({ operation, payload });
      if (operation === 'device.heartbeat') return { nextHeartbeatSeconds: 30, refreshCapabilities: true, pendingConfigs: [reference] };
      if (operation === 'ras.config.ack') {
        if ((payload as { status: string }).status === 'written') return { deliveryStatus: 'written' };
        if (!loadAcknowledgementSucceeds) throw new Error('Disconnected before loaded acknowledgement');
        return { deliveryStatus: 'ras_loaded' };
      }
      if (operation === 'ras.events') {
        if (!eventUploadSucceeds) throw new Error('Disconnected before acknowledgement');
        return { ids: ['stable-event-id'] };
      }
      throw new Error('Unexpected operation ' + operation);
    },
  } });
  t.after(control.close);
  async function wait(predicate: () => boolean) {
    for (let index = 0; index < 100; index++) {
      if (predicate()) return;
      await delay(10);
    }
    assert.fail('Timed out waiting for control receipt');
  }
  const push = (payload: unknown) => receive?.({ type: 'EVENT', operation: 'ras.config', version: '1', payload });
  online?.();
  push({ ...snapshot, clientId: 'other-device' });
  push({ ...snapshot, config: { enabled: false } });
  push({ ...snapshot, configVersion: 'ras-config@1-1-other-ref' });
  await wait(() => errors.length === 3);
  await assert.rejects(readFile(join(directory, 'opencode.json')), { code: 'ENOENT' });
  push(snapshot);
  const pinned = await control.pinOpenCodeConfig();
  try {
    assert.equal(await readFile(join(pinned.directory, 'opencode.json'), 'utf8'), body);
    assert.deepEqual(calls.filter(call => call.operation === 'ras.config.ack').map(call => call.payload.status), ['written']);
    const proof = JSON.parse(await readFile(join(pinned.directory, 'opencode.receipt.json'), 'utf8'));
    await assert.rejects(pinned.acknowledgeLoaded({ ...proof, configVersion: 'different-version' }), /LOAD_PROOF_INVALID/);
    await pinned.acknowledgeLoaded(proof);
    await wait(() => calls.filter(call => call.operation === 'ras.config.ack').length === 2);
    assert.deepEqual(calls.filter(call => call.operation === 'ras.config.ack').map(call => call.payload.status), ['written', 'loaded']);
    assert.equal(calls.some(call => call.operation === 'device.capabilities'), false);
  } finally { await pinned.release(); }

  loadAcknowledgementSucceeds = true;
  online?.();
  await wait(() => calls.filter(call => call.operation === 'ras.config.ack').length === 3);
  const loadRequests = calls.filter(call => call.operation === 'ras.config.ack' && call.payload.status === 'loaded');
  assert.equal(loadRequests.length, 2);
  assert.deepEqual(loadRequests[0], loadRequests[1]);

  const events = [{ type: 'anomaly', taskId: 'session', deliveryId: 'stable-local-event', ts: 11, framework: 'opencode' }];
  await control.publishRasEvents(events);
  await wait(() => calls.filter(call => call.operation === 'ras.events').length === 1);
  eventUploadSucceeds = true;
  online?.();
  await wait(() => calls.filter(call => call.operation === 'ras.events').length === 2);
  assert.deepEqual(calls.filter(call => call.operation === 'ras.events').map(call => call.payload), [{ events }, { events }]);
});

test('a fixed ordinary-device credential disables only the control task after the first 403', async t => {
  const stateDirectory = await mkdtemp(join(tmpdir(), 'fixed-device-control-test-'));
  t.after(() => rm(stateDirectory, { recursive: true, force: true }));
  let online: (() => void) | undefined;
  const calls: string[] = [];
  const control = await startDeviceControl({ stateDirectory, clientId: 'fixed-device', channel: {
    onConnected(listener) { online = listener; return () => { online = undefined; }; },
    subscribe() { return () => {}; },
    async request(operation) {
      calls.push(operation);
      throw new DeviceRequestError(403, 'DEVICE_CONTROL_FORBIDDEN');
    },
  } });
  t.after(control.close);
  online?.();
  await assert.rejects(control.pinOpenCodeConfig(), /DEVICE_CONTROL_FORBIDDEN/);
  online?.();
  await assert.rejects(control.publishRasEvents([{ type: 'anomaly', taskId: 'test', deliveryId: 'test' }]), /DEVICE_CONTROL_FORBIDDEN/);
  assert.deepEqual(calls, ['device.heartbeat']);
});

import { attachTerminal } from '../../../../apps/client/src/bootstrap/terminal-ras';
import { terminalRequest } from '../../../../apps/client/src/communication/terminal-ras';

test('terminal bridge binds proofs and sanitized observations to the device', { skip: process.platform === 'win32' }, async t => {
  const dir = await mkdtemp(join(tmpdir(), 'ras-'));
  const controller = new AbortController();
  t.after(() => { controller.abort(); return rm(dir, { recursive: true, force: true }); });
  const socket = join(dir, 'ras.sock');
  const receipt = { platform: 'opencode' as const, clientId: 'registered-device', configRef: 'ref',
    configVersion: 'ras-config@1-1-ref', checksum: 'sha256:' + 'a'.repeat(64) };
  let loaded = 0;
  let ready = false;
  await attachTerminal(dir, controller.signal, async () => ready ? { receipt, config: {} } : undefined, async () => { loaded++; }, async events => {
    assert.equal(events[0].taskId, 'ses_1');
    assert.doesNotMatch(JSON.stringify(events), /private-thought/);
    assert.equal((events[0].payload as any).channel, 'llm_output');
    assert.deepEqual((events[0].payload as any).trace_anchor, { message_id: 'm', part_id: 'p', channel: 'llm_output' });
    const payload = events[0].payload as any;
    if (payload.level === 'L1' || payload.level === 'L2') {
      assert.equal(events[0].severity, payload.level === 'L1' ? 'low' : 'medium');
      assert.equal(payload.mode, payload.level === 'L1' ? 'suffix_cycle' : 'similar_clauses');
      assert.equal(payload.count, 5);
    }
    return 'accepted';
  });
  assert.deepEqual(await terminalRequest(socket, { op: 'config' }), { pending: true });
  await assert.rejects(terminalRequest(socket, { op: 'loaded', receipt }));
  ready = true;
  assert.deepEqual((await terminalRequest(socket, { op: 'config' })).receipt, receipt);
  await assert.rejects(terminalRequest(socket, { op: 'loaded', receipt: { ...receipt, clientId: 'foreign' } }));
  await assert.rejects(terminalRequest(socket, { op: 'loaded', receipt: { ...receipt, checksum: 'changed' } }));
  await terminalRequest(socket, { op: 'loaded', receipt });
  assert.equal(loaded, 1);
  const { createConnection } = await import('node:net');
  for (const bad of ['{broken}\n', 'x'.repeat(132000)]) {
    await new Promise<void>(resolve => {
      const sock = createConnection(socket, () => sock.write(bad));
      sock.on('error', () => {}).on('close', () => resolve()).resume();
    });
  }
  assert.deepEqual((await terminalRequest(socket, { op: 'config' })).receipt, receipt);
  const finding = { session: 'ses_1', message: 'm', part: 'p', start: 0, end: 200, level: 'L3', fault: 'normal', channel: 'llm_output', text: 'private-thought' };
  assert.equal(await terminalRequest(socket, { op: 'event', receipt, finding, phase: 'judge_normal' }), 'accepted');
  await assert.rejects(terminalRequest(socket, { op: 'event', receipt, finding, phase: 'unknown' }));
  await assert.rejects(terminalRequest(socket, { op: 'event', receipt, finding: { ...finding, channel: 'user' }, phase: 'judge_normal' }));
  const local = { ...finding, fault: 'text_repetition', threshold: 5, count: 5 };
  const event = { op: 'event', receipt, phase: 'anomaly' };
  for (const rule of [{ level: 'L1', mode: 'suffix_cycle', period: 12 }, { level: 'L2', mode: 'similar_clauses' }]) {
    assert.equal(await terminalRequest(socket, { ...event, finding: { ...local, ...rule } }), 'accepted');
    await assert.rejects(terminalRequest(socket, { ...event, finding: { ...local, ...rule, count: 4 } }));
  }
});
