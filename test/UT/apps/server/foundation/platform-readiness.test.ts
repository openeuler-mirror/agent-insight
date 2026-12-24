import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { test } from 'node:test';
import { createReadinessController } from '../../../../../apps/server/src/controllers/foundation/storage/readiness';
import { createErrorReporter } from '../../../../../packages/core/foundation/common/errors/runtime';
import { json } from '../../../../../apps/server/src/http/shared/project-request';

test('dependency probe coalesces schema checks, reports bounded failures and exposes recovery', async () => {
  let now = 0;
  let transactional = true;
  let analytical = false;
  let pgChecks = 0;
  let chChecks = 0;
  const logs: string[] = [];
  const check = createReadinessController({
    instanceId: 'test-replica',
    reporter: createErrorReporter({ log: (_level, _message, fields) => { logs.push(fields?.errorId ?? ''); } }),
    transactional: async () => { pgChecks++; if (!transactional) throw new Error('test transactional schema missing'); },
    analytical: async () => { chChecks++; if (!analytical) throw new Error('test analytical schema missing'); },
    now: () => now,
  });
  const server = createServer((req, res) => {
    const requestId = randomUUID();
    res.setHeader('X-Request-Id', requestId);
    const path = new URL(req.url ?? '/', 'http://localhost').pathname;
    if (path === '/health') return json(res, 200, { status: 'ok' });
    void check(req, res, path, requestId).then(handled => {
      if (!handled) json(res, 404, {});
    }).catch(() => json(res, 500, {}));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  const call = (path: string, method = 'GET') => fetch('http://127.0.0.1:' + address.port + path, { method });
  try {
    assert.equal((await call('/health')).status, 200);
    assert.equal((await call('/ready', 'POST')).status, 404);
    assert.equal(pgChecks, 0);
    const initial = await Promise.all([call('/ready'), call('/ready'), call('/ready')]);
    const failures = await Promise.all(initial.map(async response => {
      assert.equal(response.status, 503);
      assert.equal(response.headers.get('cache-control'), 'no-store');
      const data = await response.json();
      assert.equal(response.headers.get('x-request-id'), data.request_id);
      assert.equal(data.code, 'PLATFORM_ANALYTICAL_NOT_READY');
      assert.equal(data.retryable, true);
      return data;
    }));
    assert.deepEqual(failures, Array(3).fill(failures[0]));
    assert.deepEqual(logs, [failures[0].error_id]);
    assert.deepEqual([pgChecks, chChecks], [1, 1]);

    now = 2000;
    const stillFailed = await (await call('/ready')).json();
    assert.deepEqual(stillFailed, failures[0]);
    assert.deepEqual([pgChecks, chChecks], [2, 2]);
    assert.equal(logs.length, 1);

    now = 4000;
    transactional = false;
    const bothUnavailable = await call('/ready');
    assert.equal(bothUnavailable.status, 503);
    assert.equal((await bothUnavailable.json()).code, 'PLATFORM_STORAGE_NOT_READY');
    assert.equal(logs.length, 2);

    now = 6000;
    analytical = true;
    const pgUnavailable = await call('/ready');
    assert.equal(pgUnavailable.status, 503);
    assert.equal((await pgUnavailable.json()).code, 'PLATFORM_TRANSACTIONAL_NOT_READY');
    assert.equal(logs.length, 3);

    now = 8000;
    transactional = true;
    const ready = await call('/ready');
    assert.equal(ready.status, 200);
    assert.deepEqual(await ready.json(), { status: 'ready', instanceId: 'test-replica' });

    now = 10000;
    transactional = false;
    assert.equal((await call('/ready')).status, 503);
    assert.equal(logs.length, 4);
  } finally {
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  }
});
