import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { test } from 'node:test';
import { clearSession, exchangeSession, pageLoginRedirect } from '../../../../../apps/web/src/lib/api/modules/project-auth/session';

const request = (origin = 'http://localhost:4311') => new Request('http://localhost:4311/session', { method: 'POST', headers: { origin, 'content-type': 'application/json' }, body: JSON.stringify({ token: 'onboarding-token-private' }) });

test('the Web proxy uses the runtime API URL before checking page sessions', async t => {
  const requireWeb = createRequire(new URL('../../../../../apps/web/package.json', import.meta.url));
  const { NextRequest } = requireWeb('next/server');
  const { unstable_doesMiddlewareMatch: matches, getRewrittenUrl } = requireWeb('next/experimental/testing/server');
  const { config, proxy } = await import('../../../../../apps/web/src/proxy');
  const previous = process.env.AGENT_INSIGHT_API_URL;
  t.after(() => {
    if (previous === undefined) delete process.env.AGENT_INSIGHT_API_URL;
    else process.env.AGENT_INSIGHT_API_URL = previous;
  });
  const web = 'https://web.example.com';
  const forward = async (path: string) => {
    const url = web + path;
    assert.ok(matches({ config, url }), path);
    return getRewrittenUrl(await proxy(new NextRequest(url)));
  };

  delete process.env.AGENT_INSIGHT_API_URL;
  assert.equal(await forward('/v1/auth/login-mode'), 'http://127.0.0.1:4310/v1/auth/login-mode');
  process.env.AGENT_INSIGHT_API_URL = 'http://api:4310/';
  assert.equal(await forward('/v1'), 'http://api:4310/v1');
  assert.equal(await forward('/v1/traces?key=a%2Fb&id=1&id=2'), 'http://api:4310/v1/traces?key=a%2Fb&id=1&id=2');
  assert.equal(await forward('/install?os=linux'), 'http://api:4310/install?os=linux');
  process.env.AGENT_INSIGHT_API_URL = 'https://api.example.com/base';
  assert.equal(await forward('/v1/auth/login-mode'), 'https://api.example.com/base/v1/auth/login-mode');
  for (const path of ['/v10', '/install/other', '/session']) {
    assert.equal(matches({ config, url: web + path }), false, path);
  }
  const page = await proxy(new NextRequest(web + '/accessconfig/install'));
  assert.equal(page.headers.get('location'), web + '/login?returnTo=%2Faccessconfig%2Finstall');

  for (const invalid of ['file:///tmp', 'https://user:password@api', 'http://api?key=value', 'bad-url']) {
    process.env.AGENT_INSIGHT_API_URL = invalid;
    await assert.rejects(forward('/install'), /AGENT_INSIGHT_API_URL/);
  }
});

test('redirects signed-out page visits to login while preserving the original link and query', async () => {
  const options = { apiUrl: 'http://127.0.0.1:4310', projectId: 'default', transport: async () => assert.fail('No session to check') };
  for (const href of [
    '/trace/abc?spanId=0123456789abcdef',
    '/experiments?page=2',
    '/diagnosis/debug?returnTo=%2Ffault%3Fstatus%3Dfailed',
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

test('clears account session and password setup cookies on same-origin HTTP sign-out by server IP', () => {
  const browserHost = '192.0.2.40:4311';
  const incoming = new Request('http://localhost:4311/session', {
    method: 'DELETE', headers: { host: browserHost, origin: `http://${browserHost}` },
  });
  const result = clearSession(incoming);
  assert.equal(result.status, 204);
  const cookies = result.headers.getSetCookie();
  assert.deepEqual(cookies.map(cookie => cookie.split('=', 1)[0]), ['obs_session', 'ai_account_session', 'ai_password_setup']);
  assert(cookies.every(cookie => cookie.includes('Max-Age=0') && cookie.includes('HttpOnly') && !cookie.includes('Secure')));
  assert.match(cookies[2], /Path=\/v1\/auth\/password;/);

});

test('only a live request rejected for missing platform authentication notifies the workspace', async t => {
  const { requestResponse } = await import('../../../../../apps/web/src/lib/api/shared/json-request');
  const { createObservationClient } = await import('../../../../../apps/web/src/lib/api/modules/observation/observation');
  const events = new EventTarget();
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'window');
  Object.defineProperty(globalThis, 'window', { configurable: true, value: events });
  t.after(() => previous ? Object.defineProperty(globalThis, 'window', previous) : Reflect.deleteProperty(globalThis, 'window'));
  let notifications = 0;
  events.addEventListener('platform-session-expired', () => notifications++);
  const failure = (status: number, code: string) => async () => Response.json({
    code, message: 'fixture', request_id: 'req', error_id: 'err', retryable: false,
  }, { status });
  const path = '/v1/projects/default/access/identity';
  for (const [status, code] of [[401, 'CURRENT_PASSWORD_INVALID'], [401, 'DEVICE_AUTH_REQUIRED'],
    [403, 'PROJECT_FORBIDDEN'], [503, 'AUTH_REQUIRED']] as const) {
    await assert.rejects(requestResponse(failure(status, code), path));
  }
  const unauthorized = failure(401, 'AUTH_REQUIRED');
  await assert.rejects(requestResponse(unauthorized, path, AbortSignal.abort()));
  assert.equal(notifications, 0);
  await assert.rejects(requestResponse(unauthorized, path));
  assert.equal(notifications, 1);
  await assert.rejects(createObservationClient(unauthorized).list('default'));
  assert.equal(notifications, 2);
});

test('session checks confirm expiry with the server and only trusted user actions extend the session', async t => {
  const { monitorAccountSession } = await import('../../../../../apps/web/src/lib/api/modules/project-auth/account-session');
  const events = new EventTarget();
  const methods: string[] = [];
  let expired = 0;
  const statuses = [200, 200, 503, 200, 401];
  const monitor = monitorAccountSession(events, () => expired++, async (path, init) => {
    assert.equal(path, '/v1/auth/session');
    methods.push(init?.method ?? 'GET');
    const status = statuses.shift();
    return Response.json(status === 401 ? { code: 'AUTH_REQUIRED' } : { remainingMs: 60_000, idleSeconds: 90 }, { status });
  });
  t.after(() => monitor.stop());
  const settle = () => new Promise(resolve => setImmediate(resolve));
  await settle();
  events.dispatchEvent(new Event('pointerdown'));
  assert.deepEqual(methods, ['GET']);
  monitor.activity({ isTrusted: true });
  monitor.activity({ isTrusted: true });
  await settle();
  assert.deepEqual(methods, ['GET', 'POST']);
  await monitor.check();
  await monitor.check();
  assert.equal(expired, 0);
  await monitor.check();
  events.dispatchEvent(new Event('platform-session-expired'));
  assert.equal(expired, 1);
  assert.deepEqual(methods, ['GET', 'POST', 'GET', 'GET', 'GET']);
});
