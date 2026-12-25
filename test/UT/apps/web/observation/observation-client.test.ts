import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createObservationClient, ApiRequestError } from '../../../../../apps/web/src/lib/api/modules/observation/observation';

test('scopes requests and preserves import bytes and session credentials', async () => {
  const calls: { path: string; init?: RequestInit }[] = [];
  const client = createObservationClient(async (path, init) => {
    calls.push({ path: String(path), init });
    return new Response(JSON.stringify(String(path).endsWith('/imports')
      ? { rootExecutionId: 'trace-1', executionCount: 1, subagentCount: 0 }
      : { items: [{ traceId: 'trace-1', startedAt: '2026-11-27T00:00:00Z', spanCount: 2, name: 'Imported trace' }] }));
  });
  assert.equal((await client.list('project /one')).items[0].traceId, 'trace-1');
  const raw = '{ "traceId": "trace-1" }';
  assert.equal((await client.importTrace('project /one', raw)).rootExecutionId, 'trace-1');
  assert.equal(calls[0].path, '/v1/projects/project%20%2Fone/observation/traces');
  assert.equal(calls[1].init?.body, raw);
  assert.equal(calls[1].init?.credentials, 'same-origin');
  assert.equal(new Headers(calls[1].init?.headers).has('authorization'), false);
});

test('keeps backend error identifiers for visible diagnostics', async () => {
  const envelope = { code: 'TRACE_FORBIDDEN', error_id: 'error-123', request_id: 'request-456', message: '没有项目权限', retryable: false };
  const client = createObservationClient(async () => new Response(JSON.stringify(envelope), { status: 403 }));
  await assert.rejects(client.list('acceptance'), (error: unknown) => {
    assert.ok(error instanceof ApiRequestError);
    assert.equal(error.status, 403);
    assert.deepEqual(error.details, envelope);
    return true;
  });
});

test('forwards abort and cursor while escaping trace identifiers', async () => {
  const controller = new AbortController();
  const calls: { path: string; init?: RequestInit }[] = [];
  const client = createObservationClient(async (path, init) => {
    calls.push({ path: String(path), init });
    return new Response(JSON.stringify({ traceId: 'trace/1', spans: [] }));
  });
  await client.detail('acceptance', 'trace/1', controller.signal);
  assert.equal(calls[0].path, '/v1/projects/acceptance/observation/traces/trace%2F1');
  assert.equal(calls[0].init?.signal, controller.signal);
  await client.list('acceptance', controller.signal, 'cursor/next');
  assert.equal(calls[1].path, '/v1/projects/acceptance/observation/traces?cursor=cursor%2Fnext');
  await client.teamView('acceptance', 'trace/1', controller.signal);
  assert.equal(calls[2].path, '/v1/projects/acceptance/observation/traces/trace%2F1/team-view');
  assert.equal(calls[2].init?.signal?.aborted, false);
  controller.abort();
  assert.equal(calls[2].init?.signal?.aborted, true);
  assert.equal(calls[2].init?.cache, 'no-store');
});

test('retries only a temporary team view failure once and never retries after navigation', async () => {
  const signal = new AbortController().signal;
  const envelope = { code: 'TRACE_READ_FAILED', error_id: 'error', request_id: 'request', message: 'failed' };
  await Promise.all(['unavailable', 'offline', '503', 'conflict', 'pending', 'history', '403', 'persistent'].map(async state => {
    let reads = 0;
    const client = createObservationClient(async () => {
      reads++;
      if (state === 'persistent') return Response.json({ state: 'unavailable' });
      if (reads > 1) return Response.json({ state: 'native' });
      if (state === 'offline') throw new TypeError('offline');
      if (state === '403' || state === '503') return Response.json(envelope, { status: Number(state) });
      return Response.json({ state });
    });
    const view = client.teamView('project', 'trace', signal);
    const retry = ['unavailable', 'offline', '503', 'persistent'].includes(state);
    if (state === '403') await assert.rejects(view, ApiRequestError);
    else assert.equal((await view).state, state === 'persistent' ? 'unavailable' : retry ? 'native' : state);
    assert.equal(reads, retry ? 2 : 1);
  }));
  const navigation = new AbortController();
  let attempts = 0;
  const cancelled = createObservationClient(async () => {
    attempts++;
    navigation.abort();
    throw navigation.signal.reason;
  });
  await assert.rejects(cancelled.teamView('project', 'trace', navigation.signal), { name: 'AbortError' });
  assert.equal(attempts, 1);
});

test('shows stable diagnostics when the API or network sends no error envelope', async () => {
  const offline = createObservationClient(async () => { throw new TypeError('network failure from browser'); });
  await assert.rejects(offline.list('acceptance'), /WEB_NETWORK_UNAVAILABLE/);
  const gateway = createObservationClient(async () => new Response('Bad Gateway', { status: 502 }));
  await assert.rejects(gateway.list('acceptance'), /WEB_API_RESPONSE_ERROR/);
});

test('downloads export bytes with same-origin credentials and preserves export error codes', async () => {
  const data = '{ "format":"agent-insight.trace-bundle" }';
  const client = createObservationClient(async (path, init) => {
    assert.equal(path, '/v1/projects/project%20one/observation/traces/trace%2F1/export');
    assert.equal(init?.credentials, 'same-origin');
    return new Response(data, { headers: { 'content-type': 'application/json' } });
  });
  assert.equal(await (await client.exportTrace('project one', 'trace/1')).text(), data);
  const envelope = { code: 'TRACE_EXPORT_UNAVAILABLE', error_id: 'error', request_id: 'request', message: '无法导出', retryable: true };
  const unavailable = createObservationClient(async () => Response.json(envelope, { status: 503 }));
  await assert.rejects(unavailable.exportTrace('project', 'trace'), (error: unknown) =>
    error instanceof ApiRequestError && error.details.code === envelope.code);
});
