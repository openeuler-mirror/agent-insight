import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { EventEmitter, once } from 'node:events';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { WebSocketServer } from 'ws';
import { deviceBaseUrl } from '../../../../apps/client/src/communication/device-request';
import { createDeviceCommandWebSocket } from '../../../../apps/client/src/communication/evaluation-websocket';
import { codingDemoCapability } from '../../../../packages/core/foundation/device-protocol/coding-demo';

test('reattaches active work without READY, routes CANCEL independently, and retries RESULT after disconnect', async t => {
  const config = { projectId: 'default', token: 'fixture-device-token-over-http' };
  const origin = 'http://192.0.2.42:4311';
  assert.equal(deviceBaseUrl({ ...config, url: origin }).origin, origin);
  for (const url of ['ftp://device.example', 'http://user@device.example', origin + '?redirect=yes']) {
    assert.throws(() => deviceBaseUrl({ ...config, url }), /DEVICE_CLIENT_CONFIGURATION_INVALID/);
  }
  const server = createServer(() => assert.fail('unexpected HTTP poll or receipt'));
  const sockets = new WebSocketServer({ server });
  t.after(async () => {
    for (const socket of sockets.clients) socket.terminate();
    await Promise.all([new Promise(resolve => sockets.close(resolve)), new Promise(resolve => server.close(resolve))]);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const input = { info: 'a fault trial' };
  const body = JSON.stringify(input);
  const command = { type: 'fault.execute', version: '1', messageId: 'msg-1', correlationId: 'sample', attempt: 1, input,
    payload: { id: 'payload', projectId: 'default', revision: '1', sizeBytes: Buffer.byteLength(body),
      digest: 'sha256:' + createHash('sha256').update(body).digest('hex') } };
  const capabilities = [{ type: 'fault.execute', version: '1' }];
  const frames: string[] = [];
  const requestIds = new Set<string>();
  const channel = createDeviceCommandWebSocket(new URL(`ws://127.0.0.1:${(server.address() as AddressInfo).port}`),
    'local-test-token-for-ws', 'default', capabilities);
  t.after(() => channel.close());
  sockets.on('connection', socket => socket.on('message', data => {
    const frame = JSON.parse(data.toString());
    frames.push(frame.type);
    const send = (value: unknown) => socket.send(JSON.stringify(value));
    if (frame.type === 'READY') {
      assert.deepEqual(frame.capabilities, capabilities);
      send({ type: 'COMMAND', command });
      return;
    }
    assert.equal(frame.commandType, command.type);
    assert.equal(frame.messageId, command.messageId);
    assert.equal(frame.attempt, 1);
    assert.ok(frame.requestId && !requestIds.has(frame.requestId));
    requestIds.add(frame.requestId);
    if (frame.type === 'ACK') {
      assert.equal(frame.receivedDigest, command.payload.digest);
      const first = frames.filter(type => type === 'ACK').length === 1;
      if (!first) {
        send({ type: 'CANCEL', messageId: command.messageId, attempt: 99 });
        send({ type: 'CANCEL', messageId: command.messageId, attempt: 1 });
      }
      send({ type: 'RECEIPT', requestId: frame.requestId, state: 'received' });
      if (first) setImmediate(() => socket.close());
    } else if (frames.filter(type => type === 'RESULT').length === 1) {
      socket.terminate();
    } else {
      assert.deepEqual(frame.result, { stopped: true });
      send({ type: 'RECEIPT', requestId: frame.requestId, state: 'processed' });
    }
  }));
  const signal = AbortSignal.timeout(5_000);
  assert.deepEqual(await channel.receive(signal), command);
  const cancel = channel.cancelSignal(command);
  assert.equal(await channel.ack(command, signal), 'received');
  const finish = new AbortController();
  const monitor = channel.maintain(command, AbortSignal.any([signal, finish.signal]));
  if (!cancel.aborted) await once(cancel, 'abort', { signal });
  assert.equal(cancel.aborted, true);
  finish.abort();
  await monitor;
  await assert.rejects(channel.upload(command, { stopped: true }, signal), /DEVICE_WEBSOCKET_DISCONNECTED/);
  assert.equal(await channel.upload(command, { stopped: true }, signal), 'processed');
  assert.deepEqual(frames, ['READY', 'ACK', 'ACK', 'RESULT', 'RESULT']);
});

test('multiplexes out-of-order RPC and an event while a single READY waits for its command', async t => {
  const server = createServer();
  const sockets = new WebSocketServer({ server });
  t.after(async () => {
    for (const socket of sockets.clients) socket.terminate();
    await Promise.all([new Promise(resolve => sockets.close(resolve)), new Promise(resolve => server.close(resolve))]);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const input = { run: 'active' };
  const bytes = JSON.stringify(input);
  const command = { type: 'benchmark.execute', version: '1', messageId: 'run', correlationId: 'run', attempt: 2, input,
    payload: { id: 'run', projectId: 'default', revision: '1', sizeBytes: Buffer.byteLength(bytes),
      digest: 'sha256:' + createHash('sha256').update(bytes).digest('hex') } };
  const socket = createDeviceCommandWebSocket(new URL(`ws://127.0.0.1:${(server.address() as AddressInfo).port}`),
    'test-multiplex-socket-token', 'default', [{ type: command.type, version: '1' }]);
  t.after(() => socket.close());
  const signal = AbortSignal.timeout(2_000);
  const events: unknown[] = [];
  const receivedEvent = { type: 'EVENT', operation: 'ras.config', version: '1', payload: { ref: 'pinned' } };
  socket.subscribe(event => events.push(event));
  let heartbeat: Promise<unknown> | undefined;
  socket.onConnected(() => { heartbeat = socket.request('device.heartbeat', {}, signal); });
  sockets.on('connection', client => {
    const frames = new Map<string, string>();
    client.on('message', data => {
      const frame = JSON.parse(data.toString());
      const send = (value: unknown) => client.send(JSON.stringify(value));
      if (frame.type === 'READY') frames.set('ready', '');
      if (frame.type === 'REQUEST') frames.set(frame.operation, frame.requestId);
      if (frames.size === 3) {
        send({ type: 'RECEIPT', requestId: frames.get('controls.flush'), data: { success: true } });
        send(receivedEvent);
        send({ type: 'COMMAND', command });
        send({ type: 'RECEIPT', requestId: frames.get('device.heartbeat'), data: { ready: true } });
        frames.clear();
      }
      if (frame.type === 'PROGRESS') {
        assert.deepEqual(frame.progress, { phase: 'collecting' });
        assert.equal(frame.attempt, command.attempt);
        send({ type: 'RECEIPT', requestId: frame.requestId, state: 'received', data: { accepted: true } });
      }
    });
  });
  const waiting = socket.receive(signal);
  const flushed = socket.request('controls.flush', { revision: 4 }, signal, '2');
  assert.deepEqual(await flushed, { success: true });
  assert.deepEqual(await waiting, command);
  assert.deepEqual(await heartbeat, { ready: true });
  assert.deepEqual(events, [receivedEvent]);
  assert.equal(await socket.progress(command, { phase: 'collecting' }, signal), 'received');
});

test('connection listeners get a lifetime that ends with that socket', async t => {
  const server = createServer();
  const sockets = new WebSocketServer({ server });
  t.after(async () => {
    for (const socket of sockets.clients) socket.terminate();
    await Promise.all([new Promise(resolve => sockets.close(resolve)), new Promise(resolve => server.close(resolve))]);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const socket = createDeviceCommandWebSocket(new URL(`ws://127.0.0.1:${(server.address() as AddressInfo).port}`),
    'test-lifetime-socket-token', 'default', []);
  t.after(() => socket.close());
  const signal = AbortSignal.timeout(3_000);
  const seen: (AbortSignal | undefined)[] = [];
  const openings = new EventEmitter();
  socket.onConnected(connection => {
    seen.push(connection);
    openings.emit('open');
  });
  const accept = once(sockets, 'connection', { signal });
  const firstOpen = once(openings, 'open', { signal });
  const disconnect = socket.waitForDisconnect(signal);
  const rejected = assert.rejects(disconnect, /DEVICE_WEBSOCKET_DISCONNECTED/);
  const [first] = await accept;
  await firstOpen;
  first.close();
  await rejected;
  assert.equal(seen[0]?.aborted, true);
  const acceptAgain = once(sockets, 'connection', { signal });
  const secondOpen = once(openings, 'open', { signal });
  const next = socket.waitForDisconnect(signal);
  const rejectedAgain = assert.rejects(next, /DEVICE_WEBSOCKET_DISCONNECTED/);
  const [second] = await acceptAgain;
  await secondOpen;
  assert.equal(seen[1]?.aborted, false);
  assert.notEqual(seen[1], seen[0]);
  second.close();
  await rejectedAgain;
  assert.equal(seen[1]?.aborted, true);
});

for (const [name, explicitInventory, runsEvaluations] of [
  ['a control-only client sends its heartbeat and preserves registration inventory', false, false],
  ['a control-only client also waits for the reported inventory', true, false],
  ['an evaluation client sends READY before its first heartbeat', true, true],
  ['a device with OpenCode reports the configured model without an inventory file', false, true],
] as const) {
  test(name, {
    skip: process.platform !== 'linux' && process.platform !== 'darwin',
  }, async t => {
    const root = await mkdtemp(join(tmpdir(), 'insight-ws-control-only-'));
    t.after(() => rm(root, { recursive: true, force: true }));
    const server = createServer(() => assert.fail('control-only client made a REST request'));
    const sockets = new WebSocketServer({ server });
    t.after(async () => {
      for (const socket of sockets.clients) socket.terminate();
      await Promise.all([new Promise(resolve => sockets.close(resolve)), new Promise(resolve => server.close(resolve))]);
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const observed: string[] = [];
    const inventoryPath = join(root, 'inventory.json');
    const readyPath = join(root, 'ready.json');
    const startId = randomUUID();
    const reportsInventory = explicitInventory || runsEvaluations;
    const platforms = [{ id: 'opencode', ...(explicitInventory && { version: '2.0.32' }), models: ['local/model'] }];
    if (explicitInventory) await writeFile(inventoryPath, JSON.stringify(platforms), { mode: 0o600 });
    sockets.on('connection', (socket, request) => {
      assert.equal(request.headers.authorization, 'Bearer test-device-control-only-token');
      assert.match(request.url ?? '', /\/clients\/test-device\/commands$/);
      socket.on('message', raw => {
        const frame = JSON.parse(raw.toString());
        observed.push(frame.operation ?? frame.type);
        assert.equal(existsSync(readyPath), false);
        if (frame.type === 'READY') {
          assert.equal(runsEvaluations, true);
          assert.deepEqual(frame.capabilities, [{ type: 'evaluation.execute', version: '1' }, codingDemoCapability]);
          return;
        }
        assert.equal(frame.type, 'REQUEST');
        if (frame.operation === 'device.heartbeat') {
          assert.deepEqual(frame.payload, { agentVersion: '0.0.0', includePending: true });
          socket.send(JSON.stringify({ type: 'RECEIPT', requestId: frame.requestId,
            data: { nextHeartbeatSeconds: 30, refreshCapabilities: false, pendingConfigs: [] } }));
          if (!reportsInventory) sockets.emit('fixture-ready');
        } else {
          assert.equal(frame.operation, 'device.capabilities');
          assert.deepEqual(frame.payload.platforms, platforms);
          assert.match(frame.payload.revision, /^[a-f0-9]{64}$/);
          socket.send(JSON.stringify({ type: 'RECEIPT', requestId: frame.requestId, data: { acceptedRevision: frame.payload.revision } }));
          sockets.emit('fixture-ready');
        }
      });
    });
    const ready = once(sockets, 'fixture-ready', { signal: AbortSignal.timeout(6_000) });
    const child = spawn(process.execPath, ['--import', 'tsx', 'apps/client/cli/execute-evaluations.ts'], {
      env: { PATH: process.env.PATH, DEVICE_CLIENT_URL: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, DEVICE_CLIENT_ID: 'test-device',
        DEVICE_CLIENT_TOKEN: 'test-device-control-only-token', DEVICE_CLIENT_STATE_DIRECTORY: root, DEVICE_RAS_CONFIG_DIRECTORY: join(root, 'ras'),
        DEVICE_CLIENT_START_ID: startId, DEVICE_CLIENT_READY_FILE: readyPath, DEVICE_CLIENT_AGENT_VERSION: '0.0.0',
        ...(explicitInventory && { DEVICE_CLIENT_PLATFORM_INVENTORY: inventoryPath }),
        ...(runsEvaluations && { DEVICE_OPENCODE_BINARY: process.execPath, DEVICE_OPENCODE_MODEL: 'local/model' }) },
      stdio: 'ignore',
    });
    const closed = once(child, 'close');
    try {
      await ready;
      assert.deepEqual(observed, [...(runsEvaluations ? ['READY'] : []), 'device.heartbeat',
        ...(reportsInventory ? ['device.capabilities'] : [])]);
      for (let attempt = 0; attempt < 30 && !existsSync(readyPath); attempt++) await delay(20);
      assert.deepEqual(JSON.parse(await readFile(readyPath, 'utf8')), { clientId: 'test-device', startId });
      assert.equal((await stat(readyPath)).mode & 0o777, 0o600);
    } finally {
      child.kill('SIGTERM');
      const deadline = setTimeout(() => child.kill('SIGKILL'), 2_000).unref();
      try { assert.deepEqual(await closed, [0, null]); } finally { clearTimeout(deadline); }
    }
    assert.equal(existsSync(readyPath), false);
  });
}
