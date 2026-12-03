import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { setTimeout as delay } from 'node:timers/promises';
import { test, type TestContext } from 'node:test';
import WebSocket from 'ws';
import { createDeviceExecutionAuthorizer } from '../../../../../apps/server/src/controllers/device-execution';
import { createDeviceExecutionSocket } from '../../../../../apps/server/src/controllers/device-execution-socket';
import type { DeviceEvaluationCommand } from '../../../../../packages/core/foundation/device-protocol/evaluation-execution';
import { ApplicationError } from '../../../../../packages/core/foundation/common/errors/runtime';

const projectId = 'default';
const clientId = 'registered-client';
const token = 'registered-device-token-01';
const input = { runId: 'run-1', caseId: 'case-1', prompt: 'Execute the complete prompt.',
  timeoutMs: 60_000, traceId: 'a'.repeat(32), spanId: 'b'.repeat(16) };
const command: DeviceEvaluationCommand = { type: 'evaluation.execute', version: '1', messageId: 'command-1',
  correlationId: input.runId, payload: { id: 'stored', digest: 'sha256:' + 'a'.repeat(64),
    projectId, revision: '001', sizeBytes: 100 }, attempt: 1, input };

async function fixture(t: TestContext, options: Omit<Parameters<typeof createDeviceExecutionSocket>[1], 'projectId'>) {
  const server = createServer((_, response) => { response.end('HTTP reachable'); });
  const hub = createDeviceExecutionSocket(server, { projectId, ...options });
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
