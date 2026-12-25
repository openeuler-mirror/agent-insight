import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { EventEmitter, once } from 'node:events';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { WebSocketServer } from 'ws';
import { deviceBaseUrl } from '../../../../apps/client/src/communication/device-request';
import { createDeviceCommandWebSocket } from '../../../../apps/client/src/communication/evaluation-websocket';
import { createDeviceCommandWorker, openDeviceCommandSpool, pollDeviceCommands } from '../../../../apps/client/src/bootstrap/device-command-worker';
import { codingDemoCapability } from '../../../../packages/core/foundation/device-protocol/coding-demo';
import type { DeviceSocketCommand } from '../../../../packages/core/foundation/device-protocol/schemas/socket';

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

test('renegotiates native lanes across new, old and new instances without replaying active execution', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'device-mixed-instances-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const server = createServer();
  const sockets = new WebSocketServer({ server });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const makeCommand = (id: string, type: string, input: object): DeviceSocketCommand => {
    const bytes = Buffer.from(JSON.stringify(input));
    return { type, version: type === 'evaluation.execute' ? '5' : '1', messageId: id, correlationId: id, attempt: 1, input,
      payload: { id, projectId: 'default', revision: '1', sizeBytes: bytes.length, digest: 'sha256:' + createHash('sha256').update(bytes).digest('hex') } };
  };
  const commands = [
    makeCommand('active', 'benchmark.execute', { kind: 'harbor-job' }),
    makeCommand('ordinary', 'evaluation.execute', {}),
    makeCommand('fault', 'fault.execute', {}),
    makeCommand('legacy-harbor', 'benchmark.execute', { kind: 'harbor-job' }),
    makeCommand('new-standard', 'evaluation.execute', {}),
    makeCommand('new-harbor', 'benchmark.execute', { kind: 'harbor-job' }),
  ];
  const executed: string[] = [];
  const finished = new Set<string>();
  const failures: unknown[] = [];
  const capabilities = commands.slice(0, 3).map(({ type, version }) => ({ type, version }));
  const channel = createDeviceCommandWebSocket(new URL(`ws://127.0.0.1:${(server.address() as AddressInfo).port}`),
    'test-mixed-instance-token', 'default', capabilities);
  const stopped = new AbortController();
  t.after(async () => {
    stopped.abort();
    channel.close();
    for (const socket of sockets.clients) socket.terminate();
    await Promise.all([new Promise(resolve => sockets.close(resolve)), new Promise(resolve => server.close(resolve))]);
  });
  const continuing = Promise.withResolvers<void>();
  const activeStarted = Promise.withResolvers<void>();
  const worker = createDeviceCommandWorker(await openDeviceCommandSpool(directory, 'fixture'), channel,
    capabilities.map(capability => ({ capability, cancelled: () => assert.fail('unexpected cancel'),
      async execute(command, signal) {
        executed.push(command.messageId);
        if (command.messageId === 'active') {
          activeStarted.resolve();
          await continuing.promise;
          signal?.throwIfAborted();
        }
        return { ok: true };
      } })));
  const negotiated: number[] = [];
  const frames = [[], [], []] as string[][];
  let connections = 0;
  sockets.on('connection', socket => {
    const instance = connections++;
    const sent = new Set<string>();
    const send = (value: unknown) => socket.send(JSON.stringify(value));
    const assign = (command?: DeviceSocketCommand, lane?: string) => {
      if (!command || sent.has(command.messageId)) return;
      sent.add(command.messageId);
      send({ type: 'COMMAND', command, ...(lane && { lane }) });
    };
    socket.on('message', data => {
      const frame = JSON.parse(data.toString());
      const receipt = (result: object) => send({ type: 'RECEIPT', requestId: frame.requestId, ...result });
      if (frame.type === 'REQUEST') {
        assert.equal(frame.operation, 'device.commands.ready');
        if (!frame.payload.lane) {
          negotiated.push(instance);
          receipt(instance === 1 ? { error: { status: 400, code: 'DEVICE_OPERATION_UNSUPPORTED' } } : { data: true });
        } else {
          frames[instance].push(frame.payload.lane);
          receipt({ data: true });
          if (instance === 0 && frame.payload.lane === 'harbor') assign(commands[0], frame.payload.lane);
          if (instance === 2) assign(commands[frame.payload.lane === 'harbor' ? 5 : 4], frame.payload.lane);
        }
      } else if (frame.type === 'READY') {
        frames[instance].push('legacy');
        assign(commands.slice(1, 4).find(command => !sent.has(command.messageId)));
      } else if (frame.type === 'ACK') {
        receipt({ state: 'received' });
        if (instance === 0) void activeStarted.promise.then(() => socket.close());
        if (instance === 1 && frame.messageId === 'active') continuing.resolve();
      } else {
        assert.equal(frame.type, 'RESULT');
        finished.add(frame.messageId);
        receipt({ state: 'processed' });
        if (instance === 1 && commands.slice(0, 4).every(command => finished.has(command.messageId))) {
          setTimeout(() => socket.close(), 20);
        }
      }
    });
  });
  const timeout = AbortSignal.timeout(7_000);
  const polling = pollDeviceCommands(channel, worker, AbortSignal.any([stopped.signal, timeout]), error => {
    failures.push(error); return true;
  });
  try {
    while (finished.size < commands.length) await delay(20, undefined, { signal: timeout });
    assert.deepEqual(negotiated, [0, 1, 2]);
    assert.deepEqual(new Set(frames[1]), new Set(['legacy']));
    assert.deepEqual(new Set(frames[2]), new Set(['standard', 'harbor']));
    assert.deepEqual(executed.sort(), commands.map(command => command.messageId).sort());
    assert.deepEqual(failures, []);
  } finally {
    stopped.abort();
    continuing.resolve();
    await polling;
    await worker.waitForIdle();
  }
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

const sandboxPreload = resolve('test/support/coding-demo-sandbox-preload.cjs');
for (const [name, explicitInventory, runsEvaluations, sandbox] of [
  ['a device without OpenCode reports an empty platform inventory', false, false, 'available'],
  ['a device without OpenCode waits for the configured platform inventory', true, false, 'available'],
  ['an evaluation client registers on an older platform with sandbox available', true, true, 'available'],
  ['an evaluation client registers on an older platform with sandbox unavailable', true, true, 'unavailable'],
  ['a device with OpenCode reports the configured model without an inventory file', false, true, 'unavailable'],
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
    const platforms = explicitInventory || runsEvaluations
      ? [{ id: 'opencode', models: ['local/model'], ...(explicitInventory ? { version: '2.0.32' } : { evaluationAgents: [] }) }]
      : [];
    if (runsEvaluations) {
      await writeFile(join(root, 'python'), '#!' + process.execPath + '\nconsole.log("0.27.0")\n', { mode: 0o700 });
    }
    if (explicitInventory) await writeFile(inventoryPath, JSON.stringify(platforms), { mode: 0o600 });
    const maybeReady = () => {
      if (observed.includes('READY') && observed.includes('device.capabilities')) sockets.emit('fixture-ready');
    };
    sockets.on('connection', (socket, request) => {
      assert.equal(request.headers.authorization, 'Bearer test-device-control-only-token');
      assert.match(request.url ?? '', /\/clients\/test-device\/commands$/);
      socket.on('message', raw => {
        const frame = JSON.parse(raw.toString());
        if (frame.operation === 'device.commands.ready') {
          assert.deepEqual(frame.payload, {});
          socket.send(JSON.stringify({ type: 'RECEIPT', requestId: frame.requestId,
            error: { status: 400, code: 'DEVICE_OPERATION_UNSUPPORTED' } }));
          return;
        }
        observed.push(frame.operation ?? frame.type);
        if (frame.type === 'READY') {
          assert.deepEqual(frame.capabilities, [
            ...(runsEvaluations && sandbox === 'available' ? [codingDemoCapability] : []),
            ...(runsEvaluations ? [{ type: 'evaluation.execute', version: '5', inventory: { multiTurn: false, skillSnapshot: false, parallelSkillCases: true } }] : []),
          ]);
          maybeReady();
          return;
        }
        assert.equal(frame.type, 'REQUEST');
        if (frame.operation === 'device.heartbeat') {
          assert.deepEqual(frame.payload, { agentVersion: '0.0.0', includePending: true });
          socket.send(JSON.stringify({ type: 'RECEIPT', requestId: frame.requestId,
            data: { nextHeartbeatSeconds: 30, refreshCapabilities: false, pendingConfigs: [] } }));
        } else {
          assert.equal(frame.operation, 'device.capabilities');
          assert.equal(existsSync(readyPath), false);
          assert.deepEqual(frame.payload.platforms, platforms);
          assert.match(frame.payload.revision, /^[a-f0-9]{64}$/);
          socket.send(JSON.stringify({ type: 'RECEIPT', requestId: frame.requestId, data: { acceptedRevision: frame.payload.revision } }));
          maybeReady();
        }
      });
    });
    const ready = once(sockets, 'fixture-ready', { signal: AbortSignal.timeout(6_000) });
    const child = spawn(process.execPath, ['--require', sandboxPreload, '--import', 'tsx', 'apps/client/cli/execute-evaluations.ts'], {
      // Limit capability discovery to the binaries configured by this fixture.
      env: { HOME: root, PATH: root, AGENT_INSIGHT_JIUWEN_WS_URL: 'disabled', TEST_CODING_DEMO_SANDBOX: sandbox,
        DEVICE_CLIENT_URL: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, DEVICE_CLIENT_ID: 'test-device',
        DEVICE_CLIENT_TOKEN: 'test-device-control-only-token', DEVICE_CLIENT_STATE_DIRECTORY: root, DEVICE_RAS_CONFIG_DIRECTORY: join(root, 'ras'),
        DEVICE_CLIENT_START_ID: startId, DEVICE_CLIENT_READY_FILE: readyPath, DEVICE_CLIENT_AGENT_VERSION: '0.0.0',
        ...(explicitInventory && { DEVICE_CLIENT_PLATFORM_INVENTORY: inventoryPath }),
        ...(runsEvaluations && { DEVICE_OPENCODE_BINARY: process.execPath, DEVICE_OPENCODE_MODEL: 'local/model' }) },
      stdio: 'ignore',
    });
    const closed = once(child, 'close');
    try {
      await ready;
      assert.deepEqual(observed.filter(frame => frame !== 'READY'), ['device.heartbeat', 'device.capabilities']);
      assert.equal(observed.filter(frame => frame === 'READY').length, 1);
      for (let attempt = 0; attempt < 30 && !existsSync(readyPath); attempt++) await delay(20);
      const marker = JSON.parse(await readFile(readyPath, 'utf8'));
      assert.deepEqual(marker, { clientId: 'test-device', startId, ras: { pid: child.pid, expires: marker.ras.expires } });
      assert.ok(marker.ras.expires > Date.now());
      assert.equal((await stat(readyPath)).mode & 0o777, 0o600);
    } finally {
      child.kill('SIGTERM');
      const deadline = setTimeout(() => child.kill('SIGKILL'), 2_000).unref();
      try { assert.deepEqual(await closed, [0, null]); } finally { clearTimeout(deadline); }
    }
    assert.equal(existsSync(readyPath), false);
  });
}
