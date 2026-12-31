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
  const marker = JSON.parse(await readFile(path, "utf8"));
  assert.deepEqual(marker, { clientId, startId, ras: { pid: process.pid, expires: marker.ras.expires } });
  assert.ok(marker.ras.expires > Date.now());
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

test('partially unavailable team directories trigger one early retry with the previous report', async t => {
  const stateDirectory = await mkdtemp(join(tmpdir(), 'team-retry-control-'));
  t.after(() => rm(stateDirectory, { recursive: true, force: true }));
  const initial = [{ id: 'openjiuwen' as const, evaluationAgents: [{
    id: 'jiuwen-ee-' + 'b'.repeat(32), label: 'bot', models: ['model'], teamAssets: [],
    teamSync: { swarm_skill: { state: 'ready' as const, observedAt: Date.now() }, agent_group: { state: 'failed' as const } },
  }] }];
  let retryCount = 0;
  let start: (() => void) | undefined;
  const control = await startDeviceControl({ clientId: 'team-device', stateDirectory, platforms: initial,
    async discoverPlatforms(_, previous) {
      assert.deepEqual(previous, initial);
      retryCount++;
      return initial;
    },
    channel: {
      subscribe: () => () => {},
      onConnected(fn) { start = fn; return () => {}; },
      async request(operation) {
        if (operation === 'device.heartbeat') return { nextHeartbeatSeconds: 30, refreshCapabilities: false, pendingConfigs: [] };
        return {};
      },
    },
  });
  t.after(control.close);
  const scheduled = t.mock.method(globalThis, 'setTimeout');
  async function nextPulse(index: number, expectedDelay: number) {
    for (let i = 0; i < 100 && !scheduled.mock.calls[index]; i++) await delay(10);
    const timer = scheduled.mock.calls[index];
    assert.ok(timer);
    assert.equal(timer.arguments[1], expectedDelay);
    return () => {
      clearTimeout(timer.result);
      timer.arguments[0]();
    };
  }
  start?.();
  const retry = await nextPulse(0, 10_000);
  assert.equal(retryCount, 0);
  retry();
  const heartbeat = await nextPulse(1, 30_000);
  assert.equal(retryCount, 1);
  heartbeat();
  await nextPulse(2, 30_000);
  assert.equal(retryCount, 1);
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

import { terminalEvent } from '../../../../apps/client/src/bootstrap/terminal-ras';
import { enqueueTerminal, terminalSnapshot, rasScope, probeTerminal } from '../../../../apps/client/src/communication/terminal-ras';
import { openDeviceSpool } from '../../../../apps/client/src/communication/device-spool';
import { writeRasConfig } from '../../../../apps/client/src/capabilities/ras/ras-config';
import { writeFile } from 'node:fs/promises';

test('terminal persists only bounded evidence with the installed device proof, including long paths', async t => {
  const root = await mkdtemp(join(tmpdir(), 'ras-' + 'x'.repeat(110)));
  t.after(() => rm(root, { recursive: true, force: true }));
  const clientId = 'registered-device', startId = randomUUID(), text = '{}';
  const receipt = { platform: 'opencode' as const, clientId, configRef: 'ref',
    configVersion: 'ras-config@1-1-ref', checksum: 'sha256:' + createHash('sha256').update(text).digest('hex') };
  await writeRasConfig(join(root, 'ras-config'), { receipt, text });
  await writeFile(join(root, 'service.json'), JSON.stringify({ startId, stateDirectory: root }), { mode: 0o600 });
  const ready = (proof?: typeof receipt) => writeFile(join(root, 'ready-' + startId + '.json'),
    JSON.stringify({ clientId, startId, ras: { pid: process.pid, expires: Date.now() + 60000, receipt: proof } }), { mode: 0o600 });
  await ready();
  assert.equal(await terminalSnapshot(root), undefined);
  await assert.rejects(enqueueTerminal(root, receipt));
  await ready(receipt);
  assert.deepEqual((await terminalSnapshot(root))?.receipt, receipt);
  await assert.rejects(enqueueTerminal(root, { ...receipt, clientId: 'foreign' }));
  await enqueueTerminal(root, receipt);
  const finding = { session: 'ses_1', message: 'm', part: 'p', start: 0, end: 200, level: 'L3',
    fault: 'normal', channel: 'llm_output', text: 'private-thought' } as const;
  assert.throws(() => terminalEvent(finding, 'unknown' as never, receipt.configVersion));
  assert.throws(() => terminalEvent({ ...finding, channel: 'user' as never }, 'judge_normal', receipt.configVersion));
  for (const rule of [{ level: 'L1', mode: 'suffix_cycle', period: 12 }, { level: 'L2', mode: 'similar_clauses' }] as const) {
    const local = { ...finding, ...rule, fault: 'text_repetition', threshold: 5, count: 5 } as const;
    assert.throws(() => terminalEvent({ ...local, count: 4 }, 'anomaly', receipt.configVersion));
    const event = terminalEvent(local, 'anomaly', receipt.configVersion);
    assert.equal(event.severity, rule.level === 'L1' ? 'low' : 'medium');
    assert.deepEqual((event.payload as any).trace_anchor, { message_id: 'm', part_id: 'p', channel: 'llm_output' });
    await enqueueTerminal(root, receipt, event);
  }
  const queue = await openDeviceSpool(root, rasScope(clientId));
  assert.ok(await probeTerminal(root));
  const records = await queue.pending();
  assert.equal(records.length, 3);
  assert.doesNotMatch(JSON.stringify(records), /private-thought/);
});

test('stale device state, unconfirmed writes and checksum mismatch cannot authorize a detector', async t => {
  const root = await mkdtemp(join(tmpdir(), 'ras-ready-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const startId = randomUUID(), clientId = 'device-seven';
  const save = (name: string, value: unknown) => writeFile(join(root, name), JSON.stringify(value), { mode: 0o600 });
  await save('service.json', { startId, stateDirectory: root });
  const text = '{}';
  const receipt = await writeRasConfig(join(root, 'ras-config'), { text, receipt: { clientId, platform: 'opencode',
    configRef: 'ref', configVersion: 'ras-config@1-1-ref', checksum: 'sha256:' + createHash('sha256').update(text).digest('hex') } });
  const mark = (overrides: object) => save('ready-' + startId + '.json', { startId, clientId,
    ras: { receipt, pid: process.pid, expires: Date.now() + 30000, ...overrides } });
  for (const state of [{ expires: 0 }, { pid: -1 }, { receipt: { ...receipt, configVersion: 'old' } }]) {
    await mark(state);
    await assert.rejects(terminalSnapshot(root));
  }
  await mark({ receipt: undefined });
  assert.equal(await terminalSnapshot(root), undefined);
  await mark({});
  await save('ras-config/opencode.json', { invalid: true });
  await assert.rejects(terminalSnapshot(root), /CHECKSUM/);
});

test('the sole consumer quarantines malformed files without blocking legitimate delivery', async t => {
  const root = await mkdtemp(join(tmpdir(), 'ras-watch-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const clientId = 'device-reader', scope = rasScope(clientId), startId = randomUUID();
  const queue = await openDeviceSpool<any>(root, scope);
  const seen: string[] = [];
  const errors: unknown[] = [];
  const control = await startDeviceControl({ clientId, stateDirectory: root, readiness: { path: join(root, 'ready'), startId },
    onError: error => errors.push(error), channel: {
      subscribe: () => () => {}, onConnected(fn) { fn(); return () => {}; },
      async request(op, payload) {
        if (op === 'device.heartbeat') return { nextHeartbeatSeconds: 30, refreshCapabilities: false, pendingConfigs: [] };
        seen.push(op);
        return { ids: [(payload as any).events[0].deliveryId] };
      },
    } });
  t.after(control.close);
  const timeout = AbortSignal.timeout(2000);
  while (!existsSync(join(root, 'ready'))) await delay(10, undefined, { signal: timeout });
  await delay(50);
  await writeFile(join(root, scope, 'damaged.json'), '{', { mode: 0o600 });
  await queue.save({ command: { messageId: 'wrong' }, operation: 'device.heartbeat', payload: {} });
  const valid = { command: { messageId: 'real' }, operation: 'ras.events',
    payload: { events: [{ taskId: 'session', deliveryId: 'unique', type: 'anomaly' }] } };
  await queue.save({ ...valid, clientId: 'another', command: { messageId: 'foreign' } });
  await writeFile(join(root, scope, 'public.json'), JSON.stringify({ ...valid, command: { messageId: 'public' } }));
  await chmod(join(root, scope, 'public.json'), 0o644);
  await queue.save({ command: { messageId: 'forged' }, operation: 'ras.events', payload: {
    events: [{ ...valid.payload.events[0], payload: { level: 'L1', text: 'raw thought' } }],
  } });
  const receipt = await writeRasConfig(join(root, 'ras-config'), { text: '{}', receipt: {
    platform: 'opencode', clientId, configRef: 'new', configVersion: 'ras-config@1-2-new',
    checksum: 'sha256:' + createHash('sha256').update('{}').digest('hex'),
  } });
  await queue.save({ command: { messageId: 'obsolete' }, operation: 'ras.config.ack',
    payload: { ...receipt, configRef: 'old', configVersion: 'ras-config@1-1-old', status: 'loaded' } });
  await queue.save(valid);
  for (let i = 0; i < 150 && (errors.length < 6 || !seen.length); ++i) await delay(10);
  assert.deepEqual(seen, ['ras.events']);
  assert.equal(errors.length, 6);
  for (const id of ['damaged', 'public', 'obsolete', 'forged', 'wrong', 'foreign']) {
    assert.ok(existsSync(join(root, scope, id + '.json.rejected')));
  }
});

test('a missed outbox notification is compensated within two seconds and shutdown stops scans', async t => {
  const { watchDeviceFiles } = await import('../../../../apps/client/src/communication/device-spool');
  const dir = await mkdtemp(join(tmpdir(), 'ras-missed-'));
  const controller = new AbortController();
  t.after(() => { controller.abort(); return rm(dir, { recursive: true, force: true }); });
  const queue = await openDeviceSpool(dir, 'outbox');
  const start = performance.now();
  let scans = 0;
  const detected = new Promise<void>(resolve => {
    watchDeviceFiles(join(dir, 'outbox'), () => false, () => {
      scans++;
      if (existsSync(join(dir, 'outbox', 'missed.json'))) resolve();
    }, controller.signal);
  });
  await queue.save({ command: { messageId: 'missed' } });
  await Promise.race([detected, delay(2000)]);
  controller.abort();
  const elapsed = performance.now() - start;
  assert.equal(scans, 1);
  assert.ok(elapsed < 2000);
  t.diagnostic('missed notification recovered after ' + Math.round(elapsed) + 'ms');
  await delay(1050);
  assert.equal(scans, 1);
});
