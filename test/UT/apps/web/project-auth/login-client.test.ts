import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createLoginClient, formatLoginError, getSafeLoginReturnTo, loginContinuationHref, idaasCallbackError } from '../../../../../apps/web/src/lib/api/login';
import { createTranslator } from '../../../../../apps/web/src/i18n/messages';
import { ApiRequestError } from '../../../../../apps/web/src/lib/api/observation';

test('allows only in-app login continuation and starts OAuth through the same origin', () => {
  assert.equal(getSafeLoginReturnTo('/trace?page=2#selected'), '/trace?page=2#selected');
  for (const destination of ['//other.example', 'https://other.example', '/\\other.example', '/%2fother.example',
    '/%5cother.example', '/login?returnTo=/trace', '/something/../session', '/v1/auth/idaas-oauth/complete', '/\nexample']) {
    assert.equal(getSafeLoginReturnTo(destination), '/trace');
  }
  assert.equal(loginContinuationHref('idaas', '/trace/?page=2'), '/v1/auth/idaas-oauth/authorize?returnTo=%2Ftrace%2F%3Fpage%3D2');
  assert.equal(loginContinuationHref('organization', '//other.example'), '/v1/auth/organization?continue=1&returnTo=%2Ftrace');
});

test('sends local password login and IDaaS completion using cookies and discards credential fields in responses', async () => {
  const calls: string[] = [];
  const client = createLoginClient(async (path, init) => {
    const route = String(path);
    calls.push(route);
    assert.equal(init?.credentials, 'same-origin');
    assert.equal(init?.cache, 'no-store');
    assert.equal(init?.redirect, 'error');
    if (route.endsWith('apikey')) {
      assert.deepEqual(JSON.parse(String(init?.body)), { username: 'user@example.com', password: 'sample-one-time-password' });
      return Response.json({ state: 'password_setup', passwordSetupToken: 'not-a-response-field' });
    }
    assert.equal(init?.body, undefined);
    return Response.json({ state: 'authenticated', apiKey: 'not-a-response-field' });
  }, 'https:');
  assert.equal(await client.password('user@example.com', 'sample-one-time-password'), 'password_setup');
  assert.equal(await client.completeIdaas(), 'authenticated');
  assert.deepEqual(calls, ['/v1/auth/apikey', '/v1/auth/idaas-oauth/complete']);
});

test('rejects cleartext passwords before transport and only displays known coded callback errors', async () => {
  const client = createLoginClient(async () => assert.fail('cleartext transport invoked'), 'http:');
  await assert.rejects(client.password('user', 'sample'), /WEB_HTTPS_REQUIRED/);
  const callback = idaasCallbackError(new URLSearchParams('idaasError=region_restricted&errorId=e-12&requestId=r-15'));
  assert.ok(callback instanceof ApiRequestError);
  assert.equal(callback.details.code, 'REGION_RESTRICTED');
  assert.equal(callback.details.error_id, 'e-12');
  assert.equal(callback.details.request_id, 'r-15');
  assert.doesNotMatch(idaasCallbackError(new URLSearchParams('idaasError=raw-provider-text'))?.message ?? '', /raw-provider-text/);
});

test('submits standalone passwords only on HTTP loopback with explicit server approval', async () => {
  for (const hostname of ['localhost', '127.0.0.1', '[::1]']) {
    const calls: string[] = [];
    const client = createLoginClient(async (path, init) => {
      calls.push(String(path));
      if (path === '/v1/auth/login-mode') {
        assert.equal(init?.body, undefined);
        return Response.json({ mode: 'standalone', allowHttpLoopback: true });
      }
      assert.equal(path, '/v1/auth/apikey');
      assert.deepEqual(JSON.parse(String(init?.body)), { username: 'user', password: 'example-password' });
      return Response.json({ state: 'authenticated' });
    }, 'http:', hostname);
    assert.equal(await client.password('user', 'example-password'), 'authenticated');
    await assert.rejects(client.organization(), /WEB_HTTPS_REQUIRED/);
    await assert.rejects(client.completeIdaas(), /WEB_HTTPS_REQUIRED/);
    await assert.rejects(client.submitExternalFixture('fixture', 'user', 'example-password'), /WEB_HTTPS_REQUIRED/);
    assert.deepEqual(calls, ['/v1/auth/login-mode', '/v1/auth/apikey']);
  }
});

test('blocks passwords for other HTTP hosts or when standalone loopback permission is absent', async () => {
  for (const hostname of ['localhost.example', '127.0.0.2', '192.168.0.1']) {
    const client = createLoginClient(async () => assert.fail('non-loopback request'), 'http:', hostname);
    await assert.rejects(client.password('user', 'example-password'), /WEB_HTTPS_REQUIRED/);
  }
  for (const mode of [{ mode: 'standalone' }, { mode: 'standalone', allowHttpLoopback: 'true' },
    { mode: 'organization', allowHttpLoopback: true }, { mode: 'project', allowHttpLoopback: true }]) {
    const client = createLoginClient(async (path, init) => {
      assert.equal(path, '/v1/auth/login-mode');
      assert.equal(init?.body, undefined);
      return Response.json(mode);
    }, 'http:', 'localhost');
    await assert.rejects(client.password('user', 'example-password'), /WEB_HTTPS_REQUIRED/);
  }
});

test('submits offline fixture credentials only over HTTPS and accepts only platform callbacks', async () => {
  const client = createLoginClient(async (path, init) => {
    assert.equal(path, '/v1/auth/external-login-fixture');
    assert.deepEqual(JSON.parse(String(init?.body)), { state: 'test-state', username: 'fixture', password: 'test-credential' });
    return Response.json({ callback: '/v1/auth/idaas-oauth/callback?state=test-state&code=test-code' });
  }, 'https:');
  assert.equal(await client.submitExternalFixture('test-state', 'fixture', 'test-credential'),
    '/v1/auth/idaas-oauth/callback?state=test-state&code=test-code');

  const unexpected = createLoginClient(async () => Response.json({ callback: '//outside.example' }), 'https:');
  await assert.rejects(unexpected.submitExternalFixture('test-state', 'fixture', 'test-credential'), /WEB_API_RESPONSE_ERROR/);
  const cleartext = createLoginClient(async () => assert.fail('cleartext transport invoked'), 'http:');
  await assert.rejects(cleartext.submitExternalFixture('test-state', 'fixture', 'test-credential'), /WEB_HTTPS_REQUIRED/);
});


test('login errors follow the selected mode and language and retain identifiers', () => {
  const error = new ApiRequestError(401, {
    code: 'AUTH_REQUIRED', message: '访问凭据无效，请重新连接项目。', error_id: 'login-error-1',
    request_id: 'login-request-1', retryable: false,
  });
  const english = formatLoginError(error, createTranslator('en'));
  assert.match(english, /The credentials are invalid/);
  assert.match(english, /AUTH_REQUIRED.*login-error-1.*login-request-1/);
  assert.doesNotMatch(english, /访问凭据/);
  assert.match(formatLoginError(error, createTranslator('zh')), /凭据无效或登录会话已过期/);
  const account = formatLoginError(error, createTranslator('zh'), 'standalone');
  assert.match(account, /^用户名或密码错误/);
  assert.match(account, /AUTH_REQUIRED.*login-error-1.*login-request-1/);
  assert.match(formatLoginError(error, createTranslator('en'), 'standalone'), /^Invalid username or password/);
  const limited = new ApiRequestError(429, { ...error.details, code: 'RATE_LIMITED' });
  assert.match(formatLoginError(limited, createTranslator('zh'), 'standalone'), /^登录失败次数过多/);
});
