import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { chmod, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setImmediate as nextTurn, setTimeout as delay } from 'node:timers/promises';
import { test, type TestContext } from 'node:test';
import WebSocket from 'ws';
import { createConcurrentWorkTrigger } from '../../../../../apps/server/src/runtime/work-trigger';
import { createDeviceExecutionAuthorizer, parseDeviceEvaluationResult } from '../../../../../apps/server/src/controllers/foundation/device-protocol/device-execution';
import { createDeviceExecutionSocket } from '../../../../../apps/server/src/controllers/foundation/device-protocol/device-execution-socket';
import { evaluationCapabilities, harborDeviceEvaluationVersion, type DeviceEvaluationCommand } from '../../../../../packages/core/foundation/device-protocol/evaluation-execution';
import { ApplicationError } from '../../../../../packages/core/foundation/common/errors/runtime';

const projectId = 'default';
const clientId = 'registered-client';
const token = 'registered-device-token-01';
const input = { executionMode: 'harbor' as const, runId: 'run-1', caseId: 'case-1', prompt: 'Execute the complete prompt.',
  timeoutMs: 60_000, traceId: 'a'.repeat(32), spanId: 'b'.repeat(16) };
const command: DeviceEvaluationCommand = { type: 'evaluation.execute', version: harborDeviceEvaluationVersion, messageId: 'command-1',
  correlationId: input.runId, payload: { id: 'stored', digest: 'sha256:' + 'a'.repeat(64),
    projectId, revision: '001', sizeBytes: 100 }, attempt: 1, input };

type Options = Omit<Parameters<typeof createDeviceExecutionSocket>[1], 'projectId' | 'defaultCapability'>;
type Legacy = Omit<Options, 'handlers'> & {
  readyClients: (context: Parameters<Options['authorize']>[0], clients: readonly string[]) => Promise<readonly string[]>;
  claim: (context: Awaited<ReturnType<Options['authorize']>>, client: string) => Promise<DeviceEvaluationCommand | null>;
};

async function fixture(t: TestContext, options: Options | Legacy) {
  const server = createServer((_, response) => { response.end('HTTP reachable'); });
  const defaultCapability = { type: command.type, version: command.version };
  const handler = 'handlers' in options ? options.handlers : [{ ...defaultCapability, claim: options.claim,
    async readyClients(_context, candidates) { return options.readyClients(undefined, candidates.map(device => device.clientId)); },
    async acknowledge() { return 'received' as const; },
    async complete() { return 'processed' as const; },
  }] satisfies Options['handlers'];
  const hub = createDeviceExecutionSocket(server, { projectId, ...options, defaultCapability, handlers: handler });
  t.after(async () => {
    await hub.close();
    await new Promise<void>(resolve => server.close(() => resolve()));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  const http = `http://127.0.0.1:${address.port}/v1/projects/default/clients/${clientId}/commands`;
  const ws = http.replace('http:', 'ws:');
  return { http, ws, wake: hub.wake };
}

function connect(t: TestContext, url: string, credential?: string) {
  const socket = new WebSocket(url, { headers: credential ? { Authorization: `Bearer ${credential}` } : {} });
  socket.on('error', () => {});
  t.after(() => socket.terminate());
  return socket;
}

async function ready(socket: WebSocket) {
  const delivery = once(socket, 'message');
  socket.send(JSON.stringify({ type: 'READY' }));
  const [frame] = await delivery;
  return JSON.parse(String(frame));
}

const authenticate = createDeviceExecutionAuthorizer({ projectId, fixed: { clientId, token } });

test('refreshes Harbor on the running client when its local runtime appears and disappears', {
  timeout: 20_000, skip: process.platform !== 'linux' && process.platform !== 'darwin',
}, async t => {
  const root = await mkdtemp(join(tmpdir(), 'insight-live-harbor-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const runtime = join(root, 'existing-runtime');
  const bin = join(runtime, 'bin');
  await mkdir(bin, { recursive: true });
  await writeFile(join(root, 'docker'), `#!${process.execPath}\nconsole.log('27.5.1');\n`, { mode: 0o700 });
  const changes: unknown[] = [];
  let connections = 0;
  let heartbeats = 0;
  const app = await fixture(t, {
    authorize: authenticate,
    handlers: [
      { type: command.type, version: harborDeviceEvaluationVersion, async claim() { return null; },
        async acknowledge() { return 'received'; }, async complete() { return 'processed'; } },
      { type: 'benchmark.execute', version: '1', harborLane: true,
        async register(_, device, inventory) {
          assert.equal(device, clientId);
          changes.push(inventory);
        },
        async unregister(_, device) {
          assert.equal(device, clientId);
          changes.push('withdrawn');
        },
        async claim() { return null; },
        async acknowledge() { return 'received'; }, async complete() { return 'processed'; } },
    ],
    operations: [
      { operation: 'device.heartbeat', version: '1', async handle(_, _device, payload) {
        const { includePending } = payload as { includePending: boolean };
        connections += Number(includePending);
        heartbeats++;
        return { nextHeartbeatSeconds: 5, refreshCapabilities: !includePending, pendingConfigs: [] };
      } },
      { operation: 'device.capabilities', version: '1', async handle(_, _device, payload) {
        return { acceptedRevision: (payload as { revision: string }).revision };
      } },
    ],
  });
  const child = spawn(process.execPath, ['--import', 'tsx', 'apps/client/cli/execute-evaluations.ts'], {
    env: { HOME: root, PATH: root, AGENT_INSIGHT_JIUWEN_WS_URL: 'disabled',
      AGENT_INSIGHT_BENCHMARK_RUNTIME: runtime, DEVICE_CLIENT_URL: new URL(app.http).origin,
      DEVICE_CLIENT_ID: clientId, DEVICE_CLIENT_TOKEN: token, DEVICE_CLIENT_STATE_DIRECTORY: root },
    stdio: ['ignore', 'ignore', 'pipe'],
  });
  const closed = once(child, 'close');
  let stderr = '';
  child.stderr?.on('data', chunk => { stderr += chunk; });
  const signal = AbortSignal.timeout(16_000);
  const waitFor = async (condition: () => boolean) => {
    while (!condition()) await delay(25, undefined, { signal });
  };
  const harbor = join(bin, 'harbor');
  try {
    await waitFor(() => heartbeats === 1);
    assert.deepEqual(changes, []);
    const executable = `#!${process.execPath}\nconsole.log('0.27.0');\n`;
    await writeFile(join(bin, 'python'), executable, { mode: 0o700 });
    await writeFile(harbor, executable, { mode: 0o700 });
    await waitFor(() => changes.length === 1);
    const inventory = { harborJob: true, harborPreparation: true, harborAgentSkill: true, harborSkillGroups: true };
    assert.deepEqual(changes, [inventory]);
    await chmod(harbor, 0o600);
    await waitFor(() => changes.length === 2);
    assert.deepEqual(changes, [inventory, 'withdrawn']);
    assert.equal(connections, 1);
  } catch (error) {
    t.diagnostic(JSON.stringify({ heartbeats, changes, connections, stderr }));
    throw error;
  } finally {
    child.kill('SIGTERM');
    const cleanup = setTimeout(() => child.kill('SIGKILL'), 2_000).unref();
    try { assert.deepEqual(await closed, [0, null], stderr); } finally { clearTimeout(cleanup); }
  }
});

test('a fixed device can receive evaluations when it also advertises an owner-only command', { timeout: 5000 }, async t => {
  let registrations = 0;
  const handler = {
    async acknowledge() { return 'received' as const; },
    async complete() { return 'processed' as const; },
  };
  const app = await fixture(t, {
    authorize: authenticate,
    acceptsCapability: (context, capability) => !!context.ownerId || capability.type === command.type,
    handlers: [
      { ...handler, type: 'benchmark.execute', version: '1', async register() { registrations++; }, async claim() { return null; } },
      { ...handler, type: command.type, version: command.version, async claim() { return command; } },
    ],
  });
  const socket = connect(t, app.ws, token);
  await once(socket, 'open');
  const delivery = once(socket, 'message');
  socket.send(JSON.stringify({ type: 'READY', capabilities: [
    { type: 'benchmark.execute', version: '1' }, { type: command.type, version: command.version },
  ] }));
  assert.deepEqual(JSON.parse(String((await delivery)[0])), { type: 'COMMAND', command });
  assert.equal(registrations, 0);
});

test('reports advertised capabilities through the persistence hook', { timeout: 5000 }, async t => {
  const ref = { sessionId: 'session', requestId: 'request', text: 'answer' };
  const processed = { messageId: 'message', attempt: 1, outcome: 'processed' };
  const evidence = { name: 'order-status', version: 7, contentSha256: 'a'.repeat(64) };
  for (const skillEvidence of [null, evidence]) {
    const receipt = { ...processed, nativeTrace: { ...ref, skillEvidence } };
    assert.deepEqual(parseDeviceEvaluationResult(receipt), receipt);
  }
  const long = { ...ref, text: '长'.repeat(40_000) };
  assert.throws(() => parseDeviceEvaluationResult({ ...processed, nativeTrace: long }));
  for (const teamEvidence of ['native', 'unavailable']) {
    const receipt = { ...processed, nativeTrace: { ...long, teamEvidence } };
    assert.deepEqual(parseDeviceEvaluationResult(receipt), receipt);
    assert.throws(() => parseDeviceEvaluationResult({ ...processed, nativeTrace: { ...long, teamEvidence, requestId: undefined } }));
    assert.throws(() => parseDeviceEvaluationResult({ ...processed, nativeTrace: { ...long, teamEvidence, text: '中'.repeat(180_000) } }));
  }
  assert.throws(() => parseDeviceEvaluationResult({ ...processed, nativeTrace: {
    ...ref, skillEvidence: { ...evidence, contentSha256: 'wrong' } } }));
  const reported: { clientId: string; capabilities: readonly { type: string; version: string }[] }[] = [];
  const app = await fixture(t, {
    authorize: authenticate,
    onCapabilities: async (_context, device, capabilities) => { reported.push({ clientId: device, capabilities }); },
    handlers: [
      { type: command.type, version: command.version, publicInventory: evaluationCapabilities, async claim() { return null; },
        async acknowledge() { return 'received' as const; }, async complete() { return 'processed' as const; } },
      { type: 'coding-demo.run', version: '1', async claim() { return null; },
        async acknowledge() { return 'received' as const; }, async complete() { return 'processed' as const; } },
    ],
  });
  const socket = connect(t, app.ws, token);
  await once(socket, 'open');
  socket.send(JSON.stringify({ type: 'READY', capabilities: [
    { type: command.type, version: command.version, inventory: { multiTurn: true, skillSnapshot: 'true', jiuwenSkillSnapshot: 1, xiaooSkillSnapshot: 'true', ignored: 'private' } }, { type: 'coding-demo.run', version: '1' },
  ] }));
  for (let attempt = 0; attempt < 50 && !reported.length; attempt++) await delay(10);
  assert.deepEqual(reported, [{ clientId, capabilities: [
    { type: 'coding-demo.run', version: '1' },
    { type: command.type, version: command.version, inventory: { skillSnapshot: false, multiTurn: true } },
  ] }]);
  socket.send(JSON.stringify({ type: 'READY', capabilities: [
    { type: command.type, version: command.version, inventory: { skillSnapshot: true, xiaooSkillSnapshot: true, jiuwenSkillSnapshot: true } },
    { type: 'coding-demo.run', version: '1' },
  ] }));
  for (let attempt = 0; attempt < 50 && reported.length < 2; attempt++) await delay(10);
  assert.deepEqual(reported[1].capabilities[1], {
    type: command.type, version: command.version, inventory: { skillSnapshot: true, multiTurn: false, xiaooSkillSnapshot: true, jiuwenSkillSnapshot: true },
  });
});

test('device controls and command progress can share a socket with a pending command receiver', { timeout: 5000 }, async t => {
  let publish = true;
  let commandReady = false;
  const app = await fixture(t, {
    authorize: authenticate,
    handlers: [{
      type: command.type, version: command.version,
      async claim() { return commandReady ? command : null; },
      async acknowledge() { return 'received' as const; },
      async progress(_, device, frame) {
        assert.equal(device, clientId);
        assert.deepEqual(frame.progress, { stage: 'collecting' });
        return { state: 'received' as const, data: { accepted: true } };
      },
      async complete() { return 'processed' as const; },
    }],
    operations: [{
      operation: 'device.heartbeat', version: '1', subscribes: 'ras.config',
      async handle(_, device, payload) {
        assert.equal(device, clientId);
        assert.deepEqual(payload, { agentVersion: '2' });
        return { online: true };
      },
    }],
    publishers: [{
      operation: 'ras.config', version: '1',
      async messages() { return publish ? [{ id: 'config-1', payload: { revision: 1 } }] : []; },
    }],
  });
  const socket = connect(t, app.ws, token);
  await once(socket, 'open');
  const received: unknown[] = [];
  socket.on('message', value => received.push(JSON.parse(String(value))));
  socket.send(JSON.stringify({ type: 'READY' }));
  socket.send(JSON.stringify({ type: 'REQUEST', operation: 'device.heartbeat', version: '1',
    requestId: 'pulse', payload: { agentVersion: '2' } }));
  const matched = async (count: number) => {
    for (let i = 0; i < 100 && received.length < count && socket.readyState === WebSocket.OPEN; i++) await delay(10);
    assert.equal(received.length, count);
  };
  await matched(2);
  assert.deepEqual(received, [{ type: 'RECEIPT', requestId: 'pulse', data: { online: true } },
    { type: 'EVENT', operation: 'ras.config', version: '1', payload: { revision: 1 } }]);
  app.wake();
  await delay(45);
  assert.equal(received.length, 2, 'pending snapshot is sent only once on this connection');
  publish = false;
  commandReady = true;
  app.wake();
  await matched(3);
  assert.deepEqual(received[2], { type: 'COMMAND', command });
  socket.send(JSON.stringify({ type: 'PROGRESS', requestId: 'stage', commandType: command.type, version: command.version,
    messageId: command.messageId, attempt: command.attempt, progress: { stage: 'collecting' } }));
  await matched(4);
  assert.deepEqual(received[3], { type: 'RECEIPT', requestId: 'stage', state: 'received', data: { accepted: true } });
});

test('one socket dispatches two command types and correlates business acknowledgements back to the sender',
  { timeout: 5000 }, async t => {
    const fault = { ...command, type: 'fault.execute', messageId: 'fault-1', input: { scenario: 'test' } };
    const observed: string[] = [];
    let next = command.messageId;
    const app = await fixture(t, {
      authorize: authenticate,
      handlers: [command, fault].map(item => ({
        type: item.type, version: item.version,
        async claim() { return next === item.messageId ? item : null; },
        async acknowledge(_, device, request) {
          assert.equal(device, clientId);
          assert.equal(request.receivedDigest, item.payload.digest);
          observed.push('ack:' + item.type);
          return 'received' as const;
        },
        async complete(_, device, request) {
          assert.equal(device, clientId);
          assert.deepEqual(request.result, { answer: item.type });
          observed.push('result:' + item.type);
          return 'processed' as const;
        },
      })),
    });
    const socket = connect(t, app.ws, token);
    await once(socket, 'open');
    async function exchange(frame: object) {
      const incoming = once(socket, 'message');
      socket.send(JSON.stringify(frame));
      return JSON.parse(String((await incoming)[0]));
    }
    for (const item of [command, fault]) {
      next = item.messageId;
      const advertised = [command, fault].map(({ type, version }) => ({ type, version }));
      assert.deepEqual(await exchange({ type: 'READY', capabilities: advertised }), { type: 'COMMAND', command: item });
      const request = { commandType: item.type, version: item.version, messageId: item.messageId, attempt: item.attempt };
      assert.deepEqual(await exchange({ type: 'ACK', requestId: 'ack', ...request, receivedDigest: item.payload.digest }),
        { type: 'RECEIPT', requestId: 'ack', state: 'received' });
      assert.deepEqual(await exchange({ type: 'RESULT', requestId: 'result', ...request, result: { answer: item.type } }),
        { type: 'RECEIPT', requestId: 'result', state: 'processed' });
    }
    assert.deepEqual(observed, ['ack:evaluation.execute', 'result:evaluation.execute', 'ack:fault.execute', 'result:fault.execute']);
  });

test('HTTP accessibility alone does not authorize the WebSocket handshake and the wrong device cannot receive commands', { timeout: 5000 }, async t => {
  const app = await fixture(t, { authorize: authenticate, claim: async () => command, readyClients: async () => [], scanIntervalMs: 5 });
  assert.equal(await (await fetch(app.http)).text(), 'HTTP reachable');
  for (const [url, credential, expected] of [
    [app.ws, undefined, 401], [app.ws.replace(clientId, 'another-device'), token, 403], [`${app.ws}?token=${token}`, undefined, 404],
  ] as const) {
    const socket = connect(t, url, credential);
    const [, response] = await once(socket, 'unexpected-response');
    assert.equal(response.statusCode, expected);
    response.resume();
  }
});

test('only a ready connected device gets the full durable command and an unacknowledged lease is reissued after reconnect',
  { timeout: 5000 }, async t => {
    let visible = false;
    let leaseUntil = 0;
    let claims = 0;
    const options = {
      authorize: authenticate,
      async readyClients(_: unknown, ids: readonly string[]) {
        assert.deepEqual(ids, [clientId]);
        return visible && Date.now() >= leaseUntil ? [clientId] : [];
      },
      async claim() {
        claims++;
        leaseUntil = Date.now() + 120;
        return { ...command, attempt: claims };
      },
      scanIntervalMs: 10,
    };
    const first = await fixture(t, options);
    const second = await fixture(t, options);
    const socket = connect(t, first.ws, token);
    await once(socket, 'open');
    const delivery = ready(socket);
    await delay(20);
    assert.equal(claims, 0);
    visible = true;
    assert.deepEqual(await delivery, { type: 'COMMAND', command });
    await delay(140);
    assert.equal(claims, 1, 'an exhausted READY cannot request another command');
    const closed = once(socket, 'close');
    socket.terminate();
    await closed;

    const reconnected = connect(t, second.ws, token);
    await once(reconnected, 'open');
    assert.deepEqual(await ready(reconnected), { type: 'COMMAND', command: { ...command, attempt: 2 } });
    assert.equal(claims, 2);
  });

test('a long-lived socket rechecks its credential before claiming work', { timeout: 5000 }, async t => {
  let revoked = false;
  let claims = 0;
  const app = await fixture(t, {
    async authorize(...values) {
      if (revoked) throw new ApplicationError({ code: 'DEVICE_AUTH_REQUIRED', category: 'unauthenticated',
        safeMessage: 'device credential revoked', retryable: false });
      return authenticate(...values);
    },
    async claim() { claims++; return command; },
    async readyClients() { return [clientId]; },
    scanIntervalMs: 5,
  });
  const socket = connect(t, app.ws, token);
  await once(socket, 'open');
  revoked = true;
  const closed = once(socket, 'close');
  socket.send(JSON.stringify({ type: 'READY' }));
  assert.equal((await closed)[0], 1008);
  assert.equal(claims, 0);
});

test('checks concurrently ready devices in one discovery request', { timeout: 5000 }, async t => {
  const secondClient = 'another-device';
  const secondToken = 'registered-device-token-02';
  const batches: string[][] = [];
  const app = await fixture(t, {
    authorize: createDeviceExecutionAuthorizer({ projectId, fixed: { clientId, token }, async resolve(_, provided) {
      assert.equal(provided, secondToken);
      return { clientId: secondClient };
    } }),
    async claim(_, device) { return { ...command, messageId: 'command-' + device }; },
    async readyClients(_, ids) {
      batches.push([...ids]);
      return ids.length === 2 ? ids : [];
    },
    scanIntervalMs: 10,
  });
  const first = connect(t, app.ws, token);
  const second = connect(t, app.ws.replace(clientId, secondClient), secondToken);
  await Promise.all([once(first, 'open'), once(second, 'open')]);
  assert.deepEqual(batches, []);
  const [firstFrame, secondFrame] = await Promise.all([ready(first), ready(second)]);
  assert.equal(firstFrame.command.messageId, 'command-' + clientId);
  assert.equal(secondFrame.command.messageId, 'command-' + secondClient);
  assert.deepEqual(batches.at(-1)?.sort(), [clientId, secondClient].sort());
});

test('READY and a later queue wake trigger delivery before the fallback scan', { timeout: 5000 }, async t => {
  let visible = false;
  let resolveScan!: () => void;
  const scanned = new Promise<void>(resolve => { resolveScan = resolve; });
  const app = await fixture(t, {
    authorize: authenticate,
    async readyClients() {
      resolveScan();
      return visible ? [clientId] : [];
    },
    async claim() { return command; },
    scanIntervalMs: 60_000,
  });
  const socket = connect(t, app.ws, token);
  await once(socket, 'open');
  const delivery = ready(socket);
  await Promise.race([scanned, delay(400, undefined).then(() => assert.fail("READY did not start a scan"))]);
  visible = true;
  app.wake();
  assert.deepEqual(await delivery, { type: 'COMMAND', command });
});

test('ordinary device experiments dispatch while another scores and refill only released slots', { timeout: 5000 }, async () => {
  const jobs = Array.from({ length: 4 }, () => ({
    dispatched: Promise.withResolvers<void>(), scored: Promise.withResolvers<void>(),
  }));
  const queue = [jobs[0]];
  const errors: unknown[] = [];
  let dispatched = 0;
  const worker = createConcurrentWorkTrigger(2, async claimed => {
    const job = queue.shift();
    if (!job) return false;
    claimed();
    dispatched++;
    job.dispatched.resolve();
    await job.scored.promise;
    return true;
  }, error => errors.push(error));

  try {
    worker.wake();
    await jobs[0].dispatched.promise;
    await nextTurn();
    queue.push(...jobs.slice(1));
    worker.wake();
    worker.wake();
    await jobs[1].dispatched.promise;
    await nextTurn();
    assert.equal(dispatched, 2);
    const failure = new Error('scoring failed');
    jobs[1].scored.reject(failure);
    await jobs[2].dispatched.promise;
    assert.deepEqual(errors, [failure]);
    let closed = false;
    const closing = worker.close().then(() => { closed = true; });
    jobs[2].scored.resolve();
    worker.wake();
    await nextTurn();
    assert.equal(closed, false);
    jobs[0].scored.resolve();
    await closing;
    assert.equal(dispatched, 3);
  } finally {
    for (const job of jobs) job.scored.resolve();
    await worker.close();
  }
});

test('a single wake drains queued experiments up to the configured limit without overlapping claims', { timeout: 5000 }, async () => {
  for (const limit of [1, 3]) {
    const full = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const drained = Promise.withResolvers<void>();
    let claims = 0;
    let peakClaims = 0;
    let started = 0;
    let finished = 0;
    const worker = createConcurrentWorkTrigger(limit, async claimed => {
      peakClaims = Math.max(peakClaims, ++claims);
      await nextTurn();
      claims--;
      if (started === 5) return false;
      started++;
      claimed();
      if (started === limit) full.resolve();
      await release.promise;
      if (++finished === 5) drained.resolve();
      return true;
    }, assert.fail);
    try {
      worker.wake();
      await full.promise;
      await nextTurn();
      assert.equal(started, limit);
      release.resolve();
      await drained.promise;
      assert.equal(peakClaims, 1);
    } finally {
      release.resolve();
      await worker.close();
    }
  }
});

test('a slow ordinary RESULT allows another READY and ACK but preserves replay ordering', { timeout: 5000 }, async t => {
  const hold = Promise.withResolvers<void>();
  const uploading = Promise.withResolvers<void>();
  const calls: string[] = [];
  const next = { ...command, messageId: 'command-2' };
  const app = await fixture(t, {
    authorize: authenticate,
    handlers: [{
      type: command.type, version: command.version, independentResults: true,
      async claim() { return next; },
      async acknowledge(_, _device, frame) { calls.push(frame.messageId); return 'received'; },
      async complete(_, _device, frame) {
        calls.push(frame.messageId);
        uploading.resolve();
        await hold.promise;
        return 'processed';
      },
    }],
  });
  const socket = connect(t, app.ws, token);
  await once(socket, 'open');
  const header = { commandType: command.type, version: command.version, messageId: command.messageId, attempt: 1 };
  const sendResult = (requestId: string) => socket.send(JSON.stringify({ ...header, type: 'RESULT', result: {}, requestId }));
  try {
    sendResult('first');
    await uploading.promise;
    sendResult('replay');
    assert.equal((await ready(socket)).command.messageId, next.messageId);
    const ack = once(socket, 'message');
    socket.send(JSON.stringify({ ...header, messageId: next.messageId, type: 'ACK', receivedDigest: next.payload.digest, requestId: 'next' }));
    assert.equal(JSON.parse(String((await ack)[0])).requestId, 'next');
    assert.deepEqual(calls, [command.messageId, next.messageId]);
  } finally { hold.resolve(); }
  for (let i = 0; i < 50 && calls.length < 3; i++) await delay(10);
  assert.deepEqual(calls, [command.messageId, next.messageId, command.messageId]);
});
