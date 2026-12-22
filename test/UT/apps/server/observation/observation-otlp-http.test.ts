import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { test, type TestContext } from 'node:test';
import { gzipSync } from 'node:zlib';
import { Reader } from 'protobufjs';
import { createObservationOtlpController } from '../../../../../apps/server/src/controllers/observation/observation-otlp';
import { createObservedIpResolver } from '../../../../../apps/server/src/http/modules/observation/observation-observed-ip';
import { createProjectAccess } from '../../../../../apps/server/src/http/shared/project-request';
import { createErrorReporter } from '../../../../../packages/core/foundation/common/errors/runtime';
import type { LogFields } from '../../../../../packages/core/foundation/common/logging/logger';
import { observationError } from '../../../../../packages/core/observation/validation/observation-errors';
import { createAccessService } from '../../../../../packages/core/project-auth/application/project-access';

const origin = 'https://collector.example';

type ControllerOptions = Parameters<typeof createObservationOtlpController>[0];

async function start(t: TestContext, telemetry: ControllerOptions['telemetry'], observedIp?: ControllerOptions['observedIp']) {
  const logs: LogFields[] = [];
  const controller = createObservationOtlpController({
    authorize: createProjectAccess(createAccessService({
      async authenticate(credential, projectId) {
        if (credential !== 'agent-collector') throw observationError('AUTH_REQUIRED', 'unauthenticated', 'Provide project credentials.');
        if (projectId !== 'team') throw observationError('PROJECT_FORBIDDEN', 'forbidden', 'The project is not accessible.');
        return { principalId: 'reporter', workspaceId: 'team', projectId };
      },
    })),
    telemetry, observedIp,
    reporter: createErrorReporter({ log(_level, _message, fields) { logs.push(fields); } }),
    instanceId: 'test-node',
    maxBodyBytes: 128,
    corsOrigins: [origin],
  });
  const server = createServer((req, res) => {
    void controller(req, res, new URL(req.url ?? '/', 'http://127.0.0.1'), 'otlp-test-request')
      .then(handled => { if (!handled) res.writeHead(404).end(); })
      .catch(error => { t.diagnostic(String(error)); res.writeHead(500).end(); });
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve())));
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  const base = 'http://127.0.0.1:' + address.port;
  const send = (signal: string, init: RequestInit, project = 'team') =>
    fetch(base + '/v1/projects/' + project + '/observation/otlp/v1/' + signal, init);
  return { logs, send };
}

test('OTLP HTTP forwards all three signal encodings with authorized context and an empty export response', async t => {
  const forwarded: Array<{
    projectId: string;
    principalId: string;
    signal: string;
    key: string | undefined;
    media: string;
    compression: string;
    content: Buffer;
  }> = [];
  const { send } = await start(t, {
    async ingestOtlp(context, input) {
      forwarded.push({
        projectId: context.projectId, principalId: context.principalId, signal: input.signal, key: input.key,
        media: input.wire.media, compression: input.wire.compression, content: Buffer.from(input.content),
      });
    },
  });
  const headers = { Authorization: 'Bearer agent-collector' };
  const traces = await send('traces', {
    method: 'POST', body: '{"resourceSpans":[]}', headers: { ...headers, 'Content-Type': 'application/json', 'Idempotency-Key': 'packet-1' },
  });
  const compressed = gzipSync(Buffer.from('{"resourceLogs":[]}'));
  const logs = await send('logs', {
    method: 'POST', body: compressed, headers: { ...headers, 'Content-Type': 'application/json', 'Content-Encoding': 'gzip' },
  });
  const metrics = await send('metrics', {
    method: 'POST', body: new Uint8Array(0), headers: { ...headers, 'Content-Type': 'application/x-protobuf' },
  });
  for (const response of [traces, logs]) {
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('content-type'), 'application/json');
    assert.equal(response.headers.get('X-Agent-Insight-Trace-Id'), null);
    assert.deepEqual(await response.json(), {});
  }
  assert.equal(metrics.status, 200);
  assert.equal(metrics.headers.get('content-type'), 'application/x-protobuf');
  assert.equal((await metrics.arrayBuffer()).byteLength, 0);
  assert.deepEqual(forwarded.map(packet => [packet.signal, packet.media, packet.compression, packet.key]), [
    ['traces', 'json', 'identity', 'packet-1'], ['logs', 'json', 'gzip', undefined], ['metrics', 'protobuf', 'identity', undefined],
  ]);
  assert.ok(forwarded.every(packet => packet.projectId === 'team' && packet.principalId === 'reporter'));
  assert.deepEqual(forwarded[1].content, compressed);
});

test('OTLP exposes the durable Trace ID only for a single accepted Trace', async t => {
  const traceId = 'a'.repeat(32);
  const { send } = await start(t, {
    async ingestOtlp(_context, input) {
      const { ids, failed } = JSON.parse(Buffer.from(input.content).toString()) as { ids: string[]; failed?: boolean };
      if (!ids.length) return;
      return { receipt: { receiptId: 'fixture', sha256: 'digest', state: failed ? 'failed' : 'accepted' },
        spanCount: ids.length, traceIds: ids };
    },
  });
  for (const [ids, expected, failed] of [[[], null], [[traceId], traceId], [[traceId, 'b'.repeat(32)], null], [[traceId], null, true]] as const) {
    const response = await send('traces', { method: 'POST', body: JSON.stringify({ ids, failed }),
      headers: { Authorization: 'Bearer agent-collector', 'Content-Type': 'application/json', Origin: origin } });
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('X-Agent-Insight-Trace-Id'), expected);
    assert.match(response.headers.get('Access-Control-Expose-Headers') ?? '', /X-Agent-Insight-Trace-Id/i);
    assert.deepEqual(await response.json(), {});
  }
});

test('OTLP logs acknowledge durable application events independently of generic HTTP success', async t => {
  const { send } = await start(t, {
    async ingestOtlp(_context, input) {
      const receipt = { status: 'accepted' as const, received: 1, frameworks: {}, sessions: [] };
      if (Buffer.from(input.content).toString() === '{"resourceLogs":[]}') return receipt;
      return { ...receipt, observationEventsAccepted: true as const };
    },
  });
  const post = (body: string) => send('logs', { method: 'POST', body,
    headers: { Authorization: 'Bearer agent-collector', 'Content-Type': 'application/json', Origin: origin } });
  const generic = await post('{"resourceLogs":[]}');
  const event = await post('{"resourceLogs":[{}]}');
  assert.equal(generic.status, 200);
  assert.equal(event.status, 200);
  assert.equal(generic.headers.get('X-Agent-Insight-Observation-Events-Accepted'), null);
  assert.equal(event.headers.get('X-Agent-Insight-Observation-Events-Accepted'), '1');
  assert.match(event.headers.get('Access-Control-Expose-Headers') ?? '', /X-Agent-Insight-Observation-Events-Accepted/i);
  assert.deepEqual(await event.json(), {});
});

test('OTLP captures public client IP only from the TCP peer or explicitly trusted proxy', async t => {
  const received: Array<[string, string | undefined]> = [];
  const options = { AGENT_INSIGHT_TRUSTED_PROXY_HEADER: 'x-forwarded-for',
    AGENT_INSIGHT_TRUSTED_PROXY_ADDRESSES: '::ffff:127.0.0.1,10.42.0.1' };
  const observedIp = createObservedIpResolver(options);
  const direct = createObservedIpResolver({});
  assert.equal(direct({ socket: { remoteAddress: '::ffff:8.8.8.8' }, headers: { 'x-forwarded-for': '1.1.1.1' } }), '8.8.8.8');
  assert.equal(direct({ socket: { remoteAddress: '127.0.0.1' }, headers: { 'x-forwarded-for': '1.1.1.1' } }), undefined);
  assert.equal(observedIp({ socket: { remoteAddress: '192.168.1.2' }, headers: { 'x-forwarded-for': '1.1.1.1' } }), undefined);
  assert.equal(observedIp({ socket: { remoteAddress: '127.0.0.1' }, headers: { 'x-forwarded-for': '1.1.1.1, unknown' } }), undefined);
  assert.equal(observedIp({ socket: { remoteAddress: '127.0.0.1' }, headers: { 'x-forwarded-for': '1.1.1.1, 10.1.1.1' } }), undefined);
  assert.equal(observedIp({ socket: { remoteAddress: '127.0.0.1' }, headers: { 'x-forwarded-for': '2001:0db8:0::1' } }), undefined);
  assert.throws(() => createObservedIpResolver({ AGENT_INSIGHT_TRUSTED_PROXY_HEADER: 'x-forwarded-for',
    AGENT_INSIGHT_TRUSTED_PROXY_ADDRESSES: 'not-a-peer' }), /Invalid AGENT_INSIGHT_TRUSTED_PROXY_ADDRESSES/);
  // A pre-existing header-only configuration does not grant trust without a proxy address.
  assert.equal(createObservedIpResolver({ AGENT_INSIGHT_TRUSTED_PROXY_HEADER: 'x-forwarded-for' })({
    socket: { remoteAddress: '127.0.0.1' }, headers: { 'x-forwarded-for': '1.1.1.1' },
  }), undefined);

  const { send } = await start(t, {
    async ingestOtlp(_context, input) { received.push([input.signal, input.observedIp]); },
  }, observedIp);
  const headers = {
    Authorization: 'Bearer agent-collector', 'Content-Type': 'application/json', 'X-Forwarded-For': '9.9.9.9, 8.8.8.8, 10.42.0.1',
  };
  assert.equal((await send('traces', { method: 'POST', body: '{}', headers })).status, 200);
  assert.equal((await send('logs', { method: 'POST', body: '{}', headers })).status, 200);
  assert.deepEqual(received, [['traces', '8.8.8.8'], ['logs', undefined]]);
});

test('OTLP HTTP returns protocol-shaped errors linked to the common reporter', async t => {
  let intakeCalls = 0;
  const { logs, send } = await start(t, {
    async ingestOtlp() {
      intakeCalls++;
      throw observationError('OBSERVATION_TELEMETRY_INVALID', 'invalid-input', 'Provide a valid OTLP payload.');
    },
  });
  const headers = { Authorization: 'Bearer agent-collector', 'Content-Type': 'application/x-protobuf', Origin: origin };
  const invalid = await send('logs', { method: 'POST', body: new Uint8Array([255]), headers });
  assert.equal(invalid.status, 400);
  assert.equal(invalid.headers.get('content-type'), 'application/x-protobuf');
  assert.equal(invalid.headers.get('access-control-allow-origin'), origin);
  assert.equal(invalid.headers.get('x-error-id'), logs[0].errorId);
  assert.equal(invalid.headers.get('x-error-code'), 'OBSERVATION_TELEMETRY_INVALID');
  assert.equal(logs[0].requestId, 'otlp-test-request');
  const status = Reader.create(new Uint8Array(await invalid.arrayBuffer()));
  assert.equal(status.uint32(), 18);
  assert.equal(status.string(), 'Provide a valid OTLP payload.');
  assert.equal(status.pos, status.len);

  const missing = await send('traces', {
    method: 'POST', body: '{}', headers: { 'Content-Type': 'application/json', Cookie: 'obs_session=agent-collector' },
  });
  assert.equal(missing.status, 401);
  assert.deepEqual(await missing.json(), { message: 'Provide an authorized capture credential.' });
  const denied = await send('metrics', { method: 'POST', body: new Uint8Array(0), headers }, 'other-team');
  assert.equal(denied.status, 403);
  const oversized = await send('metrics', { method: 'POST', body: new Uint8Array(129), headers });
  assert.equal(oversized.status, 413);
  const unsupported = await send('metrics', { method: 'POST', body: '<xml/>', headers: { ...headers, 'Content-Type': 'application/xml' } });
  assert.equal(unsupported.status, 415);
  assert.equal(intakeCalls, 1);
});

test('OTLP HTTP preflight permits configured origins and leaves other route handlers reachable', async t => {
  const { send } = await start(t, { async ingestOtlp() { assert.fail('preflight called ingestion'); } });
  const preflight = await send('logs', { method: 'OPTIONS', headers: {
    Origin: origin, 'Access-Control-Request-Method': 'POST', 'Access-Control-Request-Headers': 'content-type, authorization',
  } });
  assert.equal(preflight.status, 204);
  assert.equal(preflight.headers.get('access-control-allow-origin'), origin);
  const denied = await send('logs', { method: 'OPTIONS', headers: { Origin: 'https://unknown.example' } });
  assert.equal(denied.status, 403);
  const unrelated = await send('unknown', { method: 'POST' });
  assert.equal(unrelated.status, 404);
});
