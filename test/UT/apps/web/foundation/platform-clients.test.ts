import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createPlatformClientsApi } from '../../../../../apps/web/src/lib/api/modules/foundation/device-management/platform-clients';
import { ApiRequestError } from '../../../../../apps/web/src/lib/api/modules/observation/observation';

test('device list sends filters and uses the same-origin project session', async () => {
  const signal = new AbortController().signal;
  const api = createPlatformClientsApi(async (input, init) => {
    assert.equal(input, '/v1/platform/reliability/clients?keyword=lab+%231&status=offline&page=2&pageSize=20');
    assert.equal(init?.credentials, 'same-origin');
    assert.equal(init?.cache, 'no-store');
    assert.equal(init?.signal, signal);
    return Response.json({ items: [], page: 2, pageSize: 20, total: 23 });
  });
  assert.deepEqual(await api.list({ keyword: 'lab #1', status: 'offline', page: 2, pageSize: 20 }, signal),
    { items: [], page: 2, pageSize: 20, total: 23 });
});

test('device list keeps backend request and error identifiers', async () => {
  const details = { code: 'FORBIDDEN', error_id: 'error-123', request_id: 'request-abc', message: '无权限', retryable: false };
  const api = createPlatformClientsApi(async () => Response.json(details, { status: 403 }));
  await assert.rejects(api.list({ page: 1, pageSize: 20 }), error => {
    assert.ok(error instanceof ApiRequestError);
    assert.equal(error.status, 403);
    assert.deepEqual(error.details, details);
    return true;
  });
});
