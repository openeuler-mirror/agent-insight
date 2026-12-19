import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { test, type TestContext } from 'node:test';
import { WebSocketServer, type WebSocket } from 'ws';
import { DeviceRequestError } from '../../../../apps/client/src/communication/device-request';
import { createDeviceCommandWebSocket, deviceCommandSocketUrl } from '../../../../apps/client/src/communication/evaluation-websocket';
import type { DeviceEvaluationCommand } from '../../../../packages/core/foundation/device-protocol/evaluation-execution';

const input = {
  executionMode: 'harbor' as const,
  runId: 'run-1', caseId: 'case-1', traceId: '1'.repeat(32), spanId: '2'.repeat(16), prompt: 'An evaluation prompt.', timeoutMs: 1000,
};
const command: DeviceEvaluationCommand = {
  type: 'evaluation.execute', version: '5', messageId: 'message-1', attempt: 1, correlationId: input.runId,
  payload: { projectId: 'project', id: 'payload-1', revision: 'revision', sizeBytes: Buffer.byteLength(JSON.stringify(input)),
    digest: 'sha256:' + createHash('sha256').update(JSON.stringify(input)).digest('hex') }, input,
};
const token = 'test-token-for-device-evaluation';
const path = '/v1/projects/project/clients/device-1/commands';

async function fixture(t: TestContext, onReady: (socket: WebSocket, connection: number) => void, upgradeResponse?: string) {
  const requests: string[] = [];
  const upgrades: { url?: string; auth?: string }[] = [];
  let ready = 0;
  const server = createServer((request, response) => {
    requests.push(`${request.method} ${request.url}`);
    const body = request.method === 'GET' ? { items: [command] } : { messageId: command.messageId, state: 'processed' };
    response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(body));
  });
  const websocket = new WebSocketServer({ noServer: true });
  server.on('upgrade', (request, socket, head) => {
    upgrades.push({ url: request.url, auth: request.headers.authorization });
    if (upgradeResponse) {
      socket.end(`HTTP/1.1 ${upgradeResponse}\r\nContent-Length: 0\r\nConnection: close\r\n\r\n`);
      return;
    }
    const connection = upgrades.length;
    websocket.handleUpgrade(request, socket, head, client => {
      client.on('message', data => {
        const frame = JSON.parse(data.toString());
        if (frame.type === 'ACK') {
          client.send(JSON.stringify({ type: 'RECEIPT', requestId: frame.requestId, state: 'processed' }));
          return;
        }
        assert.deepEqual(frame, { type: 'READY', capabilities: [{ type: 'evaluation.execute', version: '5' }] });
        ready++;
        onReady(client, connection);
      });
    });
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => {
    for (const client of websocket.clients) client.terminate();
    await Promise.all([new Promise(resolve => websocket.close(resolve)), new Promise(resolve => server.close(resolve))]);
  });
  return { requests, upgrades, countReady: () => ready,
    config: { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, projectId: 'project', clientId: 'device-1', token } };
}

function push(socket: WebSocket, task = command) {
  socket.send(JSON.stringify({ type: 'COMMAND', command: task }));
}

test('receives complete tasks over one authenticated WebSocket without a REST fetch', async t => {
  const remote = await fixture(t, socket => push(socket));
  const channel = createDeviceCommandWebSocket(deviceCommandSocketUrl(remote.config), remote.config.token, remote.config.projectId,
    [{ type: 'evaluation.execute', version: '5' }]);
  t.after(() => channel.close());
  const first = await channel.receive(AbortSignal.timeout(2000));
  const second = await channel.receive(AbortSignal.timeout(2000));
  assert.deepEqual(first, command);
  assert.deepEqual(second, command);
  assert.deepEqual(remote.upgrades, [{ url: path, auth: `Bearer ${token}` }]);
  assert.equal(remote.countReady(), 2);
  assert.deepEqual(remote.requests, []);
  assert.equal(await channel.ack(first), 'processed');
  assert.deepEqual(remote.requests, []);
});

test('re-opens a disconnected WebSocket and receives the renewed task', async t => {
  const renewed = { ...command, attempt: 2 };
  const remote = await fixture(t, (socket, connection) => {
    if (connection === 1) socket.terminate();
    else push(socket, renewed);
  });
  const channel = createDeviceCommandWebSocket(deviceCommandSocketUrl(remote.config), remote.config.token, remote.config.projectId,
    [{ type: 'evaluation.execute', version: '5' }]);
  t.after(() => channel.close());
  await assert.rejects(channel.receive(AbortSignal.timeout(2000)), /DEVICE_WEBSOCKET_DISCONNECTED/);
  assert.deepEqual(await channel.receive(AbortSignal.timeout(2000)), renewed);
  assert.equal(remote.upgrades.length, 2);
  assert.deepEqual(remote.requests, []);
});

test('rejects an invalid device on upgrade without falling back to REST', async t => {
  const remote = await fixture(t, () => {}, '403 Forbidden');
  const channel = createDeviceCommandWebSocket(deviceCommandSocketUrl(remote.config), remote.config.token, remote.config.projectId,
    [{ type: 'evaluation.execute', version: '5' }]);
  t.after(() => channel.close());
  await assert.rejects(channel.receive(AbortSignal.timeout(2000)), error =>
    error instanceof DeviceRequestError && error.status === 403 && error.code === 'DEVICE_SCOPE_FORBIDDEN');
  assert.equal(remote.upgrades.length, 1);
  assert.deepEqual(remote.requests, []);
});

test('reports a proxy that serves only HTTP on the WebSocket path', async t => {
  const remote = await fixture(t, () => {}, '200 OK');
  const channel = createDeviceCommandWebSocket(deviceCommandSocketUrl(remote.config), remote.config.token, remote.config.projectId,
    [{ type: 'evaluation.execute', version: '5' }]);
  t.after(() => channel.close());
  await assert.rejects(channel.receive(AbortSignal.timeout(2000)), error =>
    error instanceof DeviceRequestError && error.status === 200 && error.code === 'DEVICE_WEBSOCKET_UPGRADE_REQUIRED');
  assert.equal(remote.upgrades.length, 1);
  assert.deepEqual(remote.requests, []);
});

test('aborting an idle receiver closes the connection without fetching work', async t => {
  const pending = new AbortController();
  const remote = await fixture(t, () => pending.abort());
  const channel = createDeviceCommandWebSocket(deviceCommandSocketUrl(remote.config), remote.config.token, remote.config.projectId,
    [{ type: 'evaluation.execute', version: '5' }]);
  t.after(() => channel.close());
  await assert.rejects(channel.receive(pending.signal), { name: 'AbortError' });
  assert.equal(remote.countReady(), 1);
  assert.deepEqual(remote.requests, []);
});
