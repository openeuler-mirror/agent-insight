import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { test } from 'node:test';
import { createPinnedModelTransport } from '../../../../../packages/core/foundation/model-config/adapters/model-outbound-transport';
import { createModelConnectionProbe } from '../../../../../packages/core/foundation/model-config/adapters/model-connection-probe';
import { authorizeModelTarget } from '../../../../../packages/core/foundation/model-config/model-outbound-policy';

test('the pinned model transport connects to the authorized address and preserves the original Host', async t => {
  const host = 'models.example.test';
  const seen: { host?: string; remote?: string } = {};
  const server = createServer((request, response) => {
    seen.host = request.headers.host;
    seen.remote = request.socket.remoteAddress;
    request.resume();
    response.writeHead(200, { 'content-type': 'application/json' });
    response.end(JSON.stringify({ ok: true }));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise<void>(resolve => { server.closeAllConnections(); server.close(() => resolve()); }));
  const port = (server.address() as AddressInfo).port;
  const url = new URL('http://' + host + ':' + port + '/v1/chat/completions');
  const target = await authorizeModelTarget(url, { allowPrivate: true, resolveHost: async () => ['127.0.0.1'] });
  const response = await createPinnedModelTransport()(url, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}',
  }, target);
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { ok: true });
  assert.equal(seen.host, host + ':' + port);
  assert.equal(seen.remote, '127.0.0.1');
});

test('the pinned model transport rejects redirects instead of following them', async t => {
  let requests = 0;
  const server = createServer((_request, response) => {
    requests++;
    response.writeHead(302, { location: 'http://127.0.0.1:1/private' });
    response.end();
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise<void>(resolve => { server.closeAllConnections(); server.close(() => resolve()); }));
  const port = (server.address() as AddressInfo).port;
  const url = new URL('http://models.example.test:' + port + '/v1/chat/completions');
  const target = await authorizeModelTarget(url, { allowPrivate: true, resolveHost: async () => ['127.0.0.1'] });
  await assert.rejects(createPinnedModelTransport()(url, { method: 'POST', body: '{}' }, target), /redirect/);
  assert.equal(requests, 1);
});


test('the connection probe hands its authorized addresses to the model transport', async () => {
  let seen: readonly string[] | undefined;
  const probe = createModelConnectionProbe(async (_url, _init, target) => {
    seen = target?.addresses;
    return Response.json({ choices: [{ finish_reason: 'stop', message: { content: 'ok' } }] });
  });
  const config = { provider: 'custom', model: 'model-1', protocol: 'openai-compatible' as const,
    testTimeoutMs: 1000, baseUrl: 'https://models.example.test/v1' };
  const authorized = { url: probe.target(config), addresses: ['93.184.216.34'] };
  assert.equal(await probe.complete(config, 'hello', undefined, {}, authorized), 'ok');
  assert.deepEqual(seen, ['93.184.216.34']);
});
