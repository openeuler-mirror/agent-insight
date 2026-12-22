import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createUsageClient } from '../../../../../apps/web/src/lib/api/modules/foundation/usage/usage';
import { ApiRequestError } from '../../../../../apps/web/src/lib/api/modules/observation/observation';

test('usage reads access, summary and encoded feature through the same-origin project session', async () => {
  const urls: string[] = [];
  const api = createUsageClient(async (path, init) => {
    urls.push(String(path));
    assert.equal(init?.credentials, 'same-origin');
    const url = String(path);
    const kpis = { users: 0, uses: 0 };
    if (url.endsWith('/access')) return Response.json({ enabled: true, isAdmin: true });
    if (url.includes('/summary')) return Response.json({ range: '30', from: null, to: '2026-11-28', kpis, trend: [], features: [] });
    return Response.json({ featureKey: 'feature/1', label: '功能', range: 'all', kpis, trend: [], behaviorBreakdown: [] });
  });
  await api.access();
  await api.summary('30');
  await api.detail('feature/1', 'all');
  assert.deepEqual(urls, [
    '/v1/access/admin/usage/access',
    '/v1/access/admin/usage/summary?range=30',
    '/v1/access/admin/usage/features/feature%2F1?range=all',
  ]);
});

test('usage preserves the response status and both diagnostic identifiers', async () => {
  const error = { code: 'ACCESS_FORBIDDEN', error_id: 'err-42', request_id: 'req-43', message: '禁止访问。', retryable: false };
  const signal = new AbortController().signal;
  const usage = createUsageClient(async (_path, init) => {
    assert.equal(init?.signal, signal);
    return Response.json(error, { status: 403 });
  });
  function matches(failure: unknown) {
    return failure instanceof ApiRequestError && failure.status === 403 &&
      failure.details.error_id === error.error_id && failure.details.request_id === error.request_id;
  }
  await assert.rejects(usage.access(signal), matches);
});
