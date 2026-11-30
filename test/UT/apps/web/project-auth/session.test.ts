import assert from 'node:assert/strict';
import { test } from 'node:test';
import { exchangeSession } from '../../../../../apps/web/src/lib/api/session';

const request = (origin = 'http://localhost:4311') => new Request('http://localhost:4311/session', { method: 'POST', headers: { origin, 'content-type': 'application/json' }, body: JSON.stringify({ token: 'onboarding-token-private' }) });

test('rejects cross-origin session exchange before checking a token', async () => {
  let called = false;
  const response = await exchangeSession(request('http://evil.test'), { apiUrl: 'http://127.0.0.1:4310', projectId: 'acceptance', transport: async () => { called = true; return new Response('{}'); } });
  assert.equal(response.status, 403);
  assert.equal(called, false);
  assert.equal(response.headers.has('set-cookie'), false);
});

test('verifies constrained project access and sets private same-origin session cookie', async () => {
  let target = '', auth = '';
  const response = await exchangeSession(request(), { apiUrl: 'http://127.0.0.1:4310', projectId: 'acceptance', transport: async (url, init) => {
    target = String(url); auth = new Headers(init?.headers).get('authorization') ?? '';
    return new Response('{"items":[]}');
  } });
  assert.equal(response.status, 200);
  assert.equal(target, 'http://127.0.0.1:4310/v1/projects/acceptance/access/identity');
  assert.equal(auth, 'Bearer onboarding-token-private');
  const cookie = response.headers.get('set-cookie')!;
  assert.match(cookie, /^obs_session=onboarding-token-private;/);
  assert.match(cookie, /HttpOnly/); assert.match(cookie, /SameSite=Strict/); assert.match(cookie, /Path=\//);
  assert.equal(cookie.includes('Secure'), false);
  assert.equal((await response.text()).includes('onboarding-token-private'), false);
});

test('preserves upstream error envelope and never sets cookie when access is rejected', async () => {
  const error = { code: 'UNAUTHENTICATED', error_id: 'err-1', request_id: 'req-1', message: '请检查凭据', retryable: false };
  const response = await exchangeSession(request(), { apiUrl: 'http://127.0.0.1:4310', projectId: 'acceptance', transport: async () => new Response(JSON.stringify(error), { status: 401 }) });
  assert.equal(response.status, 401); assert.equal(response.headers.has('set-cookie'), false);
  assert.deepEqual(await response.json(), error);
});

test('uses the incoming Host when Next normalizes its internal URL to localhost', async () => {
  const incoming = new Request('http://localhost:4311/session', { method: 'POST', headers: { host: '127.0.0.1:4311', origin: 'http://127.0.0.1:4311', 'content-type': 'application/json' }, body: JSON.stringify({ token: 'onboarding-token-private' }) });
  const response = await exchangeSession(incoming, { apiUrl: 'http://127.0.0.1:4310', projectId: 'acceptance', transport: async () => new Response('{"items":[]}') });
  assert.equal(response.status, 200);
});

test('marks HTTPS session cookies Secure', async () => {
  const incoming = new Request('https://insight.example/session', { method: 'POST', headers: { origin: 'https://insight.example', 'content-type': 'application/json' }, body: JSON.stringify({ token: 'onboarding-token-private' }) });
  const response = await exchangeSession(incoming, { apiUrl: 'http://127.0.0.1:4310', projectId: 'acceptance', transport: async () => new Response('{"items":[]}') });
  assert.match(response.headers.get('set-cookie')!, /; Secure$/);
});
