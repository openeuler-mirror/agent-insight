import assert from 'node:assert/strict';
import { test } from 'node:test';
import { clearSession, exchangeSession, pageLoginRedirect } from '../../../../../apps/web/src/lib/api/session';

const request = (origin = 'http://localhost:4311') => new Request('http://localhost:4311/session', { method: 'POST', headers: { origin, 'content-type': 'application/json' }, body: JSON.stringify({ token: 'onboarding-token-private' }) });

test('redirects signed-out page visits to login while preserving the original link and query', async () => {
  const options = { apiUrl: 'http://127.0.0.1:4310', projectId: 'default', transport: async () => assert.fail('No session to check') };
  for (const href of [
    '/trace/abc?spanId=0123456789abcdef',
    '/experiments?page=2',
    '/diagnosis-runs/debug?returnTo=%2Ffault%3Fstatus%3Dfailed',
  ]) {
    const target = new URL(href, 'http://localhost:43953');
    const login = new URL((await pageLoginRedirect(target, undefined, options))!, target);
    assert.equal(login.pathname, '/login');
    assert.equal(login.searchParams.get('returnTo'), href);
  }
});

test('requests sign-in for an expired session and leaves permission or service errors to the page', async () => {
  const target = new URL('http://localhost:43953/experiments');
  const options = (status: number) => ({
    apiUrl: 'http://127.0.0.1:4310', projectId: 'default', transport: async (url: RequestInfo | URL, init?: RequestInit) => {
      assert.equal(url, 'http://127.0.0.1:4310/v1/projects/default/access/identity');
      assert.equal(new Headers(init?.headers).get('authorization'), 'Bearer fixture-session');
      assert.equal(init?.cache, 'no-store');
      return new Response(null, { status });
    },
  });
  assert.equal(await pageLoginRedirect(target, 'fixture-session', options(401)), '/login?returnTo=%2Fexperiments');
  assert.equal(await pageLoginRedirect(target, 'fixture-session', options(200)), undefined);
  assert.equal(await pageLoginRedirect(target, 'fixture-session', options(403)), undefined);
  assert.equal(await pageLoginRedirect(target, 'fixture-session', options(503)), undefined);
});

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

test('clears the private browser credentials only on same-origin sign-out', async () => {
  const endpoint = 'https://insight.example/session';
  const submit = (origin: string) => clearSession(new Request(endpoint, { method: 'DELETE', headers: { origin } }));
  const foreign = submit('https://different.example');
  assert.equal(foreign.status, 403);
  assert.equal(foreign.headers.has('set-cookie'), false);

  const local = submit('https://insight.example');
  assert.equal(local.status, 204);
  const cookies = local.headers.getSetCookie();
  assert.deepEqual(cookies.map(cookie => cookie.split('=', 1)[0]),
    ['obs_session', 'ai_account_session', 'ai_password_setup']);
  assert(cookies.every(cookie => cookie.includes('Max-Age=0') && cookie.includes('HttpOnly') && cookie.includes('Secure')));
  assert.match(cookies[2], /Path=\/v1\/auth\/password;/);
});

test('clears account session and password setup cookies on same-origin HTTP loopback sign-out', () => {
  const browserHost = '127.0.0.1:4311';
  const incoming = new Request('http://localhost:4311/session', {
    method: 'DELETE', headers: { host: browserHost, origin: `http://${browserHost}` },
  });
  const result = clearSession(incoming);
  assert.equal(result.status, 204);
  const cookies = result.headers.getSetCookie();
  assert.deepEqual(cookies.map(cookie => cookie.split('=', 1)[0]), ['obs_session', 'ai_account_session', 'ai_password_setup']);
  assert(cookies.every(cookie => cookie.includes('Max-Age=0') && cookie.includes('HttpOnly') && !cookie.includes('Secure')));
  assert.match(cookies[2], /Path=\/v1\/auth\/password;/);

  const remote = clearSession(new Request('http://insight.example/session', {
    method: 'DELETE', headers: { origin: 'http://insight.example' },
  }));
  assert(remote.headers.getSetCookie().slice(1).every(cookie => cookie.includes('Secure')));
});
