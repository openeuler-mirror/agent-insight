import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ApiRequestError } from '../../../../../apps/web/src/lib/api/observation';
import { createAccountSettingsClient } from '../../../../../apps/web/src/lib/api/account-settings';

test('changes a password through the HTTPS session without a user or token in the request', async () => {
  const client = createAccountSettingsClient(async (path, init) => {
    assert.equal(path, '/v1/auth/password');
    assert.equal(init?.credentials, 'same-origin');
    assert.equal(init?.redirect, 'error');
    assert.equal(init?.cache, 'no-store');
    assert.equal(init?.method, 'POST');
    assert.equal(new Headers(init?.headers).has('authorization'), false);
    assert.deepEqual(JSON.parse(String(init?.body)), { newPassword: 'example-password' });
    return new Response(null, { status: 204 });
  }, 'https:');
  assert.equal(await client.changePassword('example-password'), undefined);
});

test('rejects cleartext submission before the credential leaves the browser', async () => {
  const client = createAccountSettingsClient(async () => {
    assert.fail('unexpected cleartext request');
  }, 'http:');
  await assert.rejects(client.changePassword('example-password'), /WEB_HTTPS_REQUIRED/);
});

test('sets and changes the signed-in password on approved HTTP loopback', async () => {
  const passwords: unknown[] = [];
  const client = createAccountSettingsClient(async (path, init) => {
    if (path === '/v1/auth/login-mode') {
      assert.equal(init?.body, undefined);
      return Response.json({ mode: 'standalone', allowHttpLoopback: true });
    }
    assert.equal(path, '/v1/auth/password');
    assert.equal(init?.credentials, 'same-origin');
    passwords.push(JSON.parse(String(init?.body)));
    return new Response(null, { status: 204 });
  }, 'http:', '127.0.0.1');
  await client.changePassword('example-password');
  await client.changePassword('updated-password', 'example-password');
  await assert.rejects(client.createAccount('user', false), /WEB_HTTPS_REQUIRED/);
  assert.deepEqual(passwords, [
    { newPassword: 'example-password' },
    { newPassword: 'updated-password', currentPassword: 'example-password' },
  ]);
});

test('preserves diagnostic identifiers and discards a password endpoint’s message', async () => {
  const client = createAccountSettingsClient(async () => Response.json({
    code: 'CURRENT_PASSWORD_INVALID', message: 'echo-example',
    request_id: 'request-1', error_id: 'error-1', retryable: false,
  }, { status: 400 }), 'https:');
  await assert.rejects(client.changePassword('example-password', 'old-example-password'), (error: unknown) => {
    assert.ok(error instanceof ApiRequestError);
    assert.equal(error.details.code, 'CURRENT_PASSWORD_INVALID');
    assert.equal(error.details.error_id, 'error-1');
    assert.equal(error.details.request_id, 'request-1');
    assert.doesNotMatch(error.message, /echo-example/);
    return true;
  });
});

test('submits account activation and batch creation under the HTTPS administrator session', async () => {
  const credential = { username: 'alice@example.test', initialPassword: 'example-one-time-value' };
  const client = createAccountSettingsClient(async (path, init) => {
    assert.equal(init?.method, 'POST');
    assert.equal(init?.cache, 'no-store');
    const input = JSON.parse(String(init?.body));
    if (String(path).endsWith('/batch')) {
      assert.deepEqual(input, { usernames: ['alice@example.test', 'bob@example.test'] });
      return Response.json({ created: [credential], skipped: [{ username: 'bob@example.test', reason: 'exists' }] });
    }
    assert.equal(path, '/v1/access/admin/accounts');
    assert.deepEqual(input, { username: 'alice@example.test', acknowledgeAdmin: true });
    return Response.json({ ...credential, adminGranted: true, apiKey: 'not-a-response-field' }, { status: 201 });
  }, 'https:');
  assert.deepEqual(await client.createAccount('alice@example.test', true), { ...credential, adminGranted: true });
  assert.deepEqual(await client.importAccounts(['alice@example.test', 'bob@example.test']), {
    created: [credential], skipped: [{ username: 'bob@example.test', reason: 'exists' }],
  });
});
