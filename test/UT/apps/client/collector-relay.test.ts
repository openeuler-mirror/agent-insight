import { strict as assert } from 'node:assert';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { test } from 'node:test';
import { createCollectorRelay } from '../../../../apps/client/src/communication/collector-relay';

const sourceToken = 'existing-collector-test-token';
const projectToken = 'new-project-capture-test-token';

test('loopback relay routes only collector reports with an authenticated credential', async t => {
  const received: { path: string | undefined; authorization?: string; oldKey: unknown; key: unknown; body: string }[] = [];
  const platform = createServer(async (req, res) => {
    const buffers: Uint8Array[] = [];
    for await (const chunk of req) buffers.push(chunk);
    received.push({ path: req.url, authorization: req.headers.authorization, oldKey: req.headers['x-witty-api-key'],
      key: req.headers['idempotency-key'], body: Buffer.concat(buffers).toString() });
    res.writeHead(200, { 'content-type': 'application/json' }).end('{"accepted":true}');
  }).listen(0, '127.0.0.1');
  t.after(() => { platform.closeAllConnections(); platform.close(); });
  await once(platform, 'listening');
  const address = platform.address();
  assert(address && typeof address !== 'string');
  const relay = createCollectorRelay({ origin: 'http://127.0.0.1:' + address.port, projectId: 'test-project', projectToken, sourceToken });
  relay.listen(0, '127.0.0.1');
  t.after(() => { relay.closeAllConnections(); relay.close(); });
  await once(relay, 'listening');
  const relayAddress = relay.address();
  assert(relayAddress && typeof relayAddress !== 'string');
  const url = 'http://127.0.0.1:' + relayAddress.port;
  const body = '{"fixture":true}';
  const headers = { 'x-witty-api-key': sourceToken, 'Content-Type': 'application/json', 'Idempotency-Key': 'fixture' };
  for (const [source, target] of [
    ['/api/ingest/otel/v1/traces', 'otlp/v1/traces'],
    ['/api/ingest/otel/v1/logs', 'otlp/v1/logs'],
    ['/api/ingest/upload', 'ingest/upload'],
    ['/api/ingest/claude/context', 'ingest/claude/context'],
    ['/api/ingest/collaborations/sessions', 'ingest/collaborations/sessions'],
    ['/api/ingest/collaborations/events', 'ingest/collaborations/events'],
  ]) {
    const response = await fetch(url + source, { method: 'POST', headers, body });
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { accepted: true });
    assert.deepEqual(received.at(-1), {
      path: '/v1/projects/test-project/observation/' + target, authorization: 'Bearer ' + projectToken, oldKey: undefined, key: 'fixture', body,
    });
  }
  const before = received.length;
  assert.equal((await fetch(url + '/api/ingest/goal-plus/v1/snapshots', { method: 'POST', headers, body })).status, 404);
  const unauthorized = await fetch(url + '/api/ingest/upload', {
    method: 'POST', headers: { ...headers, 'x-witty-api-key': 'wrong' }, body,
  });
  assert.equal(unauthorized.status, 401);
  assert.equal(unauthorized.headers.get('x-error-code'), 'COLLECTOR_RELAY_AUTH_REQUIRED');
  assert.equal((await fetch(url + '/api/secret', { method: 'POST', headers, body })).status, 404);
  assert.equal(received.length, before);
});

test('relay rejects an insecure remote destination and path-bearing origins', () => {
  for (const origin of ['http://example.test', 'https://example.test/arbitrary', 'https://unexpected@example.test']) {
    assert.throws(() => createCollectorRelay({ origin, projectId: 'test-project', projectToken, sourceToken }),
      /COLLECTOR_RELAY_CONFIGURATION_INVALID/);
  }
});
