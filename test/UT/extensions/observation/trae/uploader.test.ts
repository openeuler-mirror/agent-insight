import assert from 'node:assert/strict';
import { once } from 'node:events';
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { SpoolReader } from '../../../../../extensions/observation/agent-runtimes/trae/src/uploader/spool';
import { UploadEngine } from '../../../../../extensions/observation/agent-runtimes/trae/src/uploader/upload-engine';
import { parseFrameworkUpload } from '../../../../../packages/core/observation/validation/observation-framework-input';

test('Trae queues retry without new writes, acknowledge once, and upload appended events', async t => {
  const root = mkdtempSync(join(tmpdir(), 'trae-uploader-test-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const queue = join(root, 'queue');
  mkdirSync(queue);
  const file = join(queue, 'a'.repeat(64) + '.jsonl');
  const prompt = JSON.stringify({ t: '2026-11-30T08:49:05.3NZ', sessionID: 'test', kind: 'agent.prompt', payload: { query: 'a prompt' } });
  writeFileSync(file, prompt + '\n');
  const requests: Record<string, unknown>[] = [];
  const server = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    requests.push(JSON.parse(Buffer.concat(chunks).toString('utf8')));
    res.writeHead(requests.length === 1 ? 503 : 200).end('{}');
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
  const interaction = (requests[1].interactions as { timestamp: string }[])[0];
  assert.equal(new Date(interaction.timestamp).toISOString(), '2026-11-30T08:49:05.000Z');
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
  assert.equal(requests[2].final_result, 'finished');
});

test('Trae native snapshots use the selected project Bearer and skip a queue from another connection', async t => {
  const root = mkdtempSync(join(tmpdir(), 'trae-native-uploader-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const queue = join(root, 'queue');
  mkdirSync(queue);
  const file = join(queue, 'b'.repeat(64) + '.jsonl');
  writeFileSync(file, JSON.stringify({ t: '2026-12-02T08:00:00.000Z', sessionID: 'native', kind: 'agent.prompt',
    payload: { query: 'native test request' } }) + '\n');
  const received: { path?: string; auth?: string; legacy: unknown; body: ReturnType<typeof parseFrameworkUpload> }[] = [];
  const endpointPath = '/v1/projects/fixture/observation/ingest/upload';
  const server = createServer(async (req, res) => {
    if (req.url === '/redirect-target') throw new Error('capture credential redirected');
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    received.push({ path: req.url, auth: req.headers.authorization, legacy: req.headers['x-witty-api-key'],
      body: parseFrameworkUpload(JSON.parse(Buffer.concat(chunks).toString('utf8'))) });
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
    assert.equal(request.body.framework, 'trae');
    assert.equal(request.body.query, 'native test request');
  }
  assert.match(readFileSync(file.replace('.jsonl', '.ack'), 'utf8'), /^\d+:\d+$/);
});
