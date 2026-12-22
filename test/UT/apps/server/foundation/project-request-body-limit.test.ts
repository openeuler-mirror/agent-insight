import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { test } from 'node:test';
import { readJsonBody } from '../../../../../apps/server/src/http/shared/project-request';
import { modelRequestByteLimit } from '../../../../../packages/core/foundation/model-config/model-configuration-input';

test('diagnosis entry accepts exactly 2 MiB and reports the actual size above the limit', async () => {
  const server = createServer(async (req, res) => {
    try {
      const body = await readJsonBody(req, modelRequestByteLimit('diagnosis'), 'DIAGNOSIS_MODEL');
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ messages: (body as { messages: unknown[] }).messages.length }));
    } catch (error) {
      const definition = (error as { definition: { code: string; safeMessage: string } }).definition;
      res.writeHead(413, { 'content-type': 'application/json' });
      res.end(JSON.stringify(definition));
    }
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  const base = JSON.stringify({ messages: [{ role: 'user', content: '' }] });
  const payload = (bytes: number) => JSON.stringify({
    messages: [{ role: 'user', content: 'a'.repeat(bytes - Buffer.byteLength(base)) }],
  });
  const post = (body: string) => fetch('http://127.0.0.1:' + address.port + '/', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body,
  });
  try {
    const limit = modelRequestByteLimit('diagnosis');
    assert.equal(limit, 2 * 1024 * 1024);
    const accepted = await post(payload(limit));
    assert.equal(accepted.status, 200);
    assert.deepEqual(await accepted.json(), { messages: 1 });
    const rejected = await post(payload(limit + 1));
    assert.equal(rejected.status, 413);
    const detail = await rejected.json() as { code: string; safeMessage: string };
    assert.equal(detail.code, 'DIAGNOSIS_MODEL_PAYLOAD_TOO_LARGE');
    assert.match(detail.safeMessage, new RegExp(`${limit + 1} bytes`));
    assert.match(detail.safeMessage, new RegExp(`${limit}-byte limit`));
    assert.match(detail.safeMessage, /retry/i);
  } finally {
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
});
