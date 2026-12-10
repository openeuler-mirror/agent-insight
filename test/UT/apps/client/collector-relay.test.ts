import { strict as assert } from 'node:assert';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { test } from 'node:test';
import { createCollectorRelay } from '../../../../apps/client/src/communication/collector-relay';
import { createCollectorReplay } from '../../../support/observation-collector';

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

test('the compatibility relay sends Claude context as scoped OTLP and requires explicit acceptance', async t => {
  const received: { route: string | undefined; auth: string | undefined; body: unknown }[] = [];
  const platform = createServer(async (req, res) => {
    const buffers: Uint8Array[] = [];
    for await (const chunk of req) buffers.push(chunk);
    received.push({ route: req.url, auth: req.headers.authorization, body: JSON.parse(Buffer.concat(buffers).toString()) });
    res.writeHead(200, {
      'content-type': 'application/json', ...(received.length > 1 && { 'X-Agent-Insight-Observation-Events-Accepted': '1' }),
    }).end('{}');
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
  const url = 'http://127.0.0.1:' + relayAddress.port + '/api/ingest/claude/context';
  const send = (body: string) => fetch(url, {
    method: 'POST', headers: { 'x-witty-api-key': sourceToken, 'Content-Type': 'application/json' }, body,
  });
  const payload = { sessionId: 'old-session', items: [{ kind: 'hook_context', text: 'captured text', length: 13 }] };
  const oldPlatform = await send(JSON.stringify(payload));
  assert.equal(oldPlatform.status, 503);
  assert.equal((await send(JSON.stringify(payload))).status, 200);
  assert.deepEqual(received[0], received[1]);
  assert.equal(received[0].route, '/v1/projects/test-project/observation/otlp/v1/logs');
  assert.equal(received[0].auth, 'Bearer ' + projectToken);
  const { parseObservedLogs } = await import('../../../../packages/core/observation/validation/observation-telemetry-input');
  const { decodeOtlpValue } = await import('../../../../packages/core/observation/application/trace-input');
  const [log] = parseObservedLogs(received[0].body);
  assert.equal(log.framework, 'claude-code');
  assert.equal(log.payload.eventName, 'agent_insight.claude.context');
  assert.deepEqual(decodeOtlpValue(log.payload.body), payload);
  const accepted: unknown[] = [];
  const replay = createCollectorReplay({ framework: {
    async bindClaudeLogTrace() {},
    async supplementClaudeContext(_context, sessionId, items) {
      accepted.push({ sessionId, items });
      return { stored: items.length, truncated: 0 };
    },
  } });
  const receipt = await replay.ingest('logs', received[1].body);
  assert.equal(receipt && 'observationEventsAccepted' in receipt && receipt.observationEventsAccepted, true);
  assert.deepEqual(accepted, [{ sessionId: payload.sessionId,
    items: [{ kind: 'hook_context', value: payload.items[0] }],
  }]);
  assert.deepEqual(await replay.read(), []);
  assert.equal((await send('{')).status, 400);
  assert.equal(received.length, 2);
});

test('relay accepts a remote HTTP origin while rejecting invalid relay destinations', () => {
  const config = { projectId: 'test-project', projectToken, sourceToken };
  assert.doesNotThrow(() => createCollectorRelay({ ...config, origin: 'http://192.0.2.40:3000' }));
  for (const origin of ['ftp://example.test', 'https://example.test/arbitrary', 'https://unexpected@example.test']) {
    assert.throws(() => createCollectorRelay({ origin, projectId: 'test-project', projectToken, sourceToken }),
      /COLLECTOR_RELAY_CONFIGURATION_INVALID/);
  }
});
