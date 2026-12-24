import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createFaultHistoryClient } from '../../../../../apps/web/src/lib/api/modules/observation/fault-history';
import { ApiRequestError } from '../../../../../apps/web/src/lib/api/modules/observation/observation';

test('reads observation lists, single executions and diagnosis sessions within the project', async () => {
  const paths: string[] = [];
  const signal = new AbortController().signal;
  const api = createFaultHistoryClient(async (path, init) => {
    paths.push(String(path));
    assert.equal(init?.credentials, 'same-origin');
    assert.equal(init?.signal, signal);
    return paths.length < 3 ? Response.json({ items: [], nextCursor: 'next' })
      : Response.json({ session: null, messages: [] });
  });
  await api.list('project/1', 'page/2', signal);
  await api.detail('project/1', { executionId: 'execution/1' }, signal);
  await api.session('project/1', 'execution/1', signal);
  assert.deepEqual(paths, [
    '/v1/projects/project%2F1/observation/observation-data?fields=light&cursor=page%2F2',
    '/v1/projects/project%2F1/observation/observation-data?executionId=execution%2F1',
    '/v1/projects/project%2F1/diagnosis/sessions?executionId=execution%2F1',
  ]);
});

test('propagates a rejected history read with platform error IDs', async () => {
  const api = createFaultHistoryClient(async () => Response.json({
    code: 'DIAGNOSIS_FORBIDDEN', error_id: 'error-1', request_id: 'request-1', message: '权限不足。', retryable: false,
  }, { status: 403 }));
  await assert.rejects(api.session('project', 'execution'), (err: unknown) =>
    err instanceof ApiRequestError && err.details.error_id === 'error-1');
});

test('establishes diagnosis sessions by execution ID without browser-supplied owner', async () => {
  const api = createFaultHistoryClient(async (path, init) => {
    assert.equal(String(path), '/v1/projects/project%2F1/diagnosis/sessions');
    assert.equal(init?.method, 'POST');
    assert.deepEqual(JSON.parse(String(init?.body)), { executionId: 'run' });
    return Response.json({ session: { id: 'stable-session', executionId: 'run', createdAt: 'today', updatedAt: 'today' } }, { status: 201 });
  });
  assert.equal((await api.ensureSession('project/1', 'run')).id, 'stable-session');
});

test('follows all execution cursors to produce totals for the diagnosis table', async () => {
  const urls: string[] = [];
  const api = createFaultHistoryClient(async url => {
    const path = new URL(String(url), 'http://localhost');
    urls.push(path.search);
    return path.searchParams.has('cursor') ? Response.json({ items: [{ executionId: 'second' }] })
      : Response.json({ items: [{ executionId: 'first' }], nextCursor: 'page/2' });
  });
  const records = await api.listAll('project');
  assert.deepEqual(records.map(record => record.executionId), ['first', 'second']);
  assert.deepEqual(urls, ['?fields=light&limit=200', '?fields=light&limit=200&cursor=page%2F2']);
});

test('rejects a repeated observation cursor instead of re-reading a diagnosis page indefinitely', async () => {
  const api = createFaultHistoryClient(async () => Response.json({ items: [], nextCursor: 'repeated' }));
  await assert.rejects(() => api.listAll('project'), /WEB_API_RESPONSE_ERROR/);
});
