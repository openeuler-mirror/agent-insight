import assert from 'node:assert/strict';
import { once } from 'node:events';
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { SpoolReader } from '../../../../../extensions/observation/agent-runtimes/trae/src/uploader/spool';
import { UploadEngine } from '../../../../../extensions/observation/agent-runtimes/trae/src/uploader/upload-engine';
import { parseOtlp } from '../../../../../packages/core/observation/application/trace-input';

test('Trae queues retry without new writes, acknowledge once, and upload appended events', async t => {
  const root = mkdtempSync(join(tmpdir(), 'trae-uploader-test-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const queue = join(root, 'queue');
  mkdirSync(queue);
  const file = join(queue, 'a'.repeat(64) + '.jsonl');
  const prompt = JSON.stringify({ t: '2026-11-30T08:49:05.3NZ', sessionID: 'test', kind: 'agent.prompt', payload: { query: 'a prompt' } });
  writeFileSync(file, prompt + '\n');
  const requests: { path?: string; key?: string | string[]; payload: unknown }[] = [];
  const server = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    requests.push({ path: req.url, key: req.headers['idempotency-key'], payload: JSON.parse(Buffer.concat(chunks).toString('utf8')) });
    if (requests.length === 1) { req.socket.destroy(); return; }
    res.writeHead(200).end('{}');
  });
  server.listen(0, '127.0.0.1');
  t.after(() => server.close());
  await once(server, 'listening');
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  const reader = new SpoolReader(root);
  const starts: number[] = [];
  const original = reader.readNewEvents.bind(reader);
  reader.readNewEvents = async (filename, offset, end) => {
    starts.push(offset);
    return original(filename, offset, end);
  };
  const config = () => ({ host: 'http://127.0.0.1:' + address.port, apiKey: 'fake-capture-key',
    enabled: true, uploadIntervalMs: 30000, requestTimeoutMs: 1000, maxRetries: 1, retryBaseDelayMs: 1,
    llmEnabled: true, llmPollIntervalMs: 30000, logLevel: 'warn', spoolDir: root, heartbeatEnabled: true,
    heartbeatIntervalMs: 30000, modelName: '' });
  const engine = new UploadEngine(reader, () => {}, config);
  t.after(() => engine.dispose());
  await Promise.all([engine.uploadAll(), engine.uploadAll()]);
  assert.equal(requests.length, 1);
  await engine.uploadAll();
  assert.equal(requests.length, 2);
  assert.equal(requests[1].path, '/v1/projects/default/observation/otlp/v1/traces');
  assert.match(String(requests[1].key), /^[a-f0-9]{64}$/);
  assert.deepEqual(requests[1], requests[0]);
  const before = parseOtlp(requests[1].payload).find(span => !span.parentSpanId)!;
  assert.equal(before.startTimeUnixNano, String(BigInt(Date.parse('2026-11-30T08:49:05Z')) * 1_000_000n));
  assert.match(readFileSync(file.replace('.jsonl', '.ack'), 'utf8'), /^\d+:\d+$/);
  await new UploadEngine(new SpoolReader(root), () => {}, config).uploadAll();
  assert.equal(requests.length, 2);
  const done = JSON.stringify({ t: '2026-11-30T08:49:06.000Z', sessionID: 'test', kind: 'agent.response', payload: { finalResult: 'finished' } });
  appendFileSync(file, done.slice(0, 21));
  await engine.uploadAll();
  assert.equal(requests.length, 2);
  appendFileSync(file, done.slice(21) + '\n');
  await engine.uploadAll();
  assert.equal(requests.length, 3);
  assert.deepEqual(starts, [0, Buffer.byteLength(prompt + '\n'), Buffer.byteLength(prompt + '\n')]);
  const after = parseOtlp(requests[2].payload).find(span => !span.parentSpanId)!;
  assert.equal(after.attributes.output, 'finished');
  assert.equal(after.traceId, before.traceId);
  assert.equal(after.spanId, before.spanId);
  assert.notEqual(requests[2].key, requests[1].key);
});

test('Trae OTLP uses the selected project Bearer and skips a queue from another connection', async t => {
  const root = mkdtempSync(join(tmpdir(), 'trae-native-uploader-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const queue = join(root, 'queue');
  mkdirSync(queue);
  const file = join(queue, 'b'.repeat(64) + '.jsonl');
  writeFileSync(file, JSON.stringify({ t: '2026-12-02T08:00:00.000Z', sessionID: 'native', kind: 'agent.prompt',
    payload: { query: 'native test request' } }) + '\n');
  const received: { path?: string; auth?: string; legacy: unknown; body: unknown }[] = [];
  const endpointPath = '/v1/projects/fixture/observation/otlp/v1/traces';
  const server = createServer(async (req, res) => {
    if (req.url === '/redirect-target') throw new Error('capture credential redirected');
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    received.push({ path: req.url, auth: req.headers.authorization, legacy: req.headers['x-witty-api-key'],
      body: JSON.parse(Buffer.concat(chunks).toString('utf8')) });
    if (received.length === 1) res.writeHead(307, { Location: '/redirect-target' }).end();
    else res.writeHead(200).end('{}');
  });
  server.listen(0, '127.0.0.1');
  t.after(() => server.close());
  await once(server, 'listening');
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  const host = 'http://127.0.0.1:' + address.port;
  let spoolDir = join(root, 'other-account');
  const config = () => ({ host, endpoint: host + endpointPath, apiKey: 'native-capture-fixture', enabled: true,
    uploadIntervalMs: 30000, requestTimeoutMs: 500, maxRetries: 1, retryBaseDelayMs: 1,
    llmEnabled: true, llmPollIntervalMs: 30000, logLevel: 'warn', spoolDir, heartbeatEnabled: true,
    heartbeatIntervalMs: 30000, modelName: '' });
  const engine = new UploadEngine(new SpoolReader(root), () => {}, config);
  t.after(() => engine.dispose());
  await engine.uploadAll();
  assert.equal(received.length, 0);
  spoolDir = root;
  await engine.uploadAll();
  await engine.uploadAll();
  assert.equal(received.length, 2);
  for (const request of received) {
    assert.equal(request.path, endpointPath);
    assert.equal(request.auth, 'Bearer native-capture-fixture');
    assert.equal(request.legacy, undefined);
    const rootSpan = parseOtlp(request.body).find(span => !span.parentSpanId)!;
    assert.equal(rootSpan.attributes['agent_insight.framework'], 'trae');
    assert.equal(rootSpan.attributes.input, 'native test request');
  }
  assert.match(readFileSync(file.replace('.jsonl', '.ack'), 'utf8'), /^\d+:\d+$/);
});

test('Trae confirms a split Trace only after every OTLP batch has been accepted', async t => {
  const root = mkdtempSync(join(tmpdir(), 'trae-otlp-split-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const queue = join(root, 'queue');
  mkdirSync(queue);
  const file = join(queue, 'c'.repeat(64) + '.jsonl');
  const ack = file.replace('.jsonl', '.ack');
  const clock = Date.parse('2026-12-06T08:00:00Z');
  const lines = Array.from({ length: 501 }, (_, index) => JSON.stringify({
    t: new Date(clock + index).toISOString(), sessionID: 'long-session', kind: 'agent.prompt', payload: { query: 'turn ' + index },
  }));
  writeFileSync(file, lines.join('\n') + '\n');
  const received: { key?: string | string[]; spans: ReturnType<typeof parseOtlp> }[] = [];
  const server = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    received.push({ key: req.headers['idempotency-key'], spans: parseOtlp(JSON.parse(Buffer.concat(chunks).toString())) });
    if (received.length === 2) req.socket.destroy();
    else res.writeHead(200).end('{}');
  });
  server.listen(0, '127.0.0.1');
  t.after(() => server.close());
  await once(server, 'listening');
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  const config = () => ({ host: 'http://127.0.0.1:' + address.port, apiKey: 'split-trace-fixture',
    enabled: true, uploadIntervalMs: 30_000, requestTimeoutMs: 1000, maxRetries: 1, retryBaseDelayMs: 1,
    llmEnabled: false, llmPollIntervalMs: 30_000, logLevel: 'warn', spoolDir: root, heartbeatEnabled: false,
    heartbeatIntervalMs: 30_000, modelName: '' });
  await new UploadEngine(new SpoolReader(root), () => {}, config).uploadAll();
  assert.throws(() => readFileSync(ack), { code: 'ENOENT' });
  await new UploadEngine(new SpoolReader(root), () => {}, config).uploadAll();
  await new UploadEngine(new SpoolReader(root), () => {}, config).uploadAll();
  assert.deepEqual(received.slice(0, 2), received.slice(2));
  const allSpans = received.slice(0, 2).flatMap(batch => batch.spans);
  assert.equal(new Set(allSpans.map(span => span.traceId)).size, 1);
  assert.equal(new Set(allSpans.map(span => span.spanId)).size, 502);
  assert.match(readFileSync(ack, 'utf8'), /^\d+:\d+$/);
});
