import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { test } from 'node:test';
import { createAccountsController } from '../../../../apps/server/src/controllers/project-auth/accounts';
import { ApplicationError } from '../../../../packages/core/foundation/common/errors/runtime';
import { createAccountSessionMock } from '../../../../packages/core/project-auth/adapters/credentials/account-session-mock';
import { createExternalLoginFixture } from '../../../../packages/core/project-auth/adapters/credentials/external-login-mock';

const origin = 'https://login.example.test';
const project = 'fixture';
const username = 'fixture-admin';
const password = 'fixture-administrator-secret';

function cookie(response: Response, name: string) {
  const value = response.headers.getSetCookie().find(field => field.startsWith(name + '='));
  assert.ok(value, name);
  assert.match(value, /Secure; HttpOnly; SameSite=(?:Lax|Strict)/);
  return value.split(';')[0];
}

async function run(mode: 'organization' | 'idaas_oauth', scenario: (api: typeof fetch, accounts: ReturnType<typeof createAccountSessionMock>) => Promise<void>) {
  const accounts = createAccountSessionMock({ projectId: project, administrator: username, password });
  const controller = createAccountsController(accounts, 4096, origin, { mode, service: createExternalLoginFixture(accounts, project) });
  const server = createServer(async (req, res) => {
    try {
      if (!await controller(req, res, new URL(req.url ?? '/', origin))) res.writeHead(404).end();
    } catch (failure) {
      assert.ok(failure instanceof ApplicationError, String(failure));
      const statuses = { unauthenticated: 401, forbidden: 403, 'invalid-input': 400 };
      const status = statuses[failure.definition.category as keyof typeof statuses] ?? 500;
      res.writeHead(status).end(JSON.stringify({ code: failure.definition.code }));
    }
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  const api = (input: string | URL | Request, init?: RequestInit) => fetch('http://127.0.0.1:' + address.port + input, { redirect: 'manual', ...init });
  try { await scenario(api, accounts); } finally { await new Promise<void>(resolve => server.close(() => resolve())); }
}

function credentials(state: string, cookie: string, value = password): RequestInit {
  return { method: 'POST', headers: { origin, cookie, 'content-type': 'application/json' },
    body: JSON.stringify({ state, username, password: value }) };
}

test('IDaaS binds the authorization to the browser and redeems the completion once', () => run('idaas_oauth', async (api, accounts) => {
  assert.deepEqual(await (await api('/v1/auth/login-mode')).json(), { mode: 'idaas_oauth' });
  assert.equal((await api('/v1/auth/organization?continue=1')).status, 404);
  const begin = await api('/v1/auth/idaas-oauth/authorize?returnTo=%2Ftrace%3Fpage%3D2');
  assert.equal(begin.status, 302);
  const prompt = new URL(begin.headers.get('location') ?? '', origin);
  assert.equal(prompt.origin, origin);
  const state = prompt.searchParams.get('externalFixture');
  assert.ok(state);
  const provider = cookie(begin, 'ai_external_fixture');
  const binder = cookie(begin, 'ai_idaas_state');
  assert.equal((await api('/v1/auth/external-login-fixture', credentials(state, provider, 'wrong'))).status, 401);
  const forged = credentials(state, provider);
  forged.headers = { ...forged.headers, origin: 'https://other.example' };
  assert.equal((await api('/v1/auth/external-login-fixture', forged)).status, 403);
  const proof = await api('/v1/auth/external-login-fixture', credentials(state, provider));
  assert.equal(proof.status, 200);
  const { callback } = await proof.json();
  assert.equal(typeof callback, 'string');
  const denied = await api(callback);
  assert.equal(denied.status, 303);
  assert.equal(new URL(denied.headers.get('location') ?? '', origin).searchParams.get('idaasError'), 'invalid_state');
  const accepted = await api(callback, { headers: { cookie: binder } });
  assert.equal(accepted.status, 303);
  const continuation = new URL(accepted.headers.get('location') ?? '', origin);
  assert.equal(continuation.pathname, '/login');
  assert.equal(continuation.searchParams.get('idaas'), 'complete');
  assert.equal(continuation.searchParams.get('returnTo'), '/trace?page=2');
  assert.equal(continuation.searchParams.has('code'), false);
  const ticket = cookie(accepted, 'ai_idaas_completion');
  assert.equal(new URL((await api(callback, { headers: { cookie: binder } })).headers.get('location') ?? '', origin).searchParams.get('idaasError'), 'invalid_state');
  assert.equal((await api('/v1/auth/idaas-oauth/complete', { method: 'POST', headers: { cookie: ticket, origin: 'https://other.example' } })).status, 403);
  const completed = await api('/v1/auth/idaas-oauth/complete', { method: 'POST', headers: { cookie: ticket, origin } });
  assert.deepEqual(await completed.json(), { state: 'authenticated' });
  const app = cookie(completed, 'ai_account_session').split('=')[1];
  assert.equal(accounts.authenticate(app, project).principalId, 'account:' + username);
  assert.equal((await api('/v1/auth/idaas-oauth/complete', { method: 'POST', headers: { cookie: ticket, origin } })).status, 401);
}));

test('organization navigation requires local fixture authentication and returns only to a safe platform path', () => run('organization', async (api, accounts) => {
  assert.equal((await api('/v1/auth/organization')).status, 401);
  assert.equal((await api('/v1/auth/idaas-oauth/authorize')).status, 404);
  const begin = await api('/v1/auth/organization?continue=1&returnTo=%2F%2Foutside.example');
  assert.equal(begin.status, 302);
  const state = new URL(begin.headers.get('location') ?? '', origin).searchParams.get('externalFixture');
  assert.ok(state);
  const proof = await api('/v1/auth/external-login-fixture', credentials(state, cookie(begin, 'ai_external_fixture')));
  const { callback } = await proof.json();
  const accepted = await api(callback, { headers: { cookie: cookie(begin, 'ai_organization_state') } });
  assert.equal(accepted.status, 303);
  assert.equal(accepted.headers.get('location'), '/trace');
  const appCookie = cookie(accepted, 'ai_account_session');
  assert.equal(accounts.authenticate(appCookie.split('=')[1], project).principalId, 'account:' + username);
  assert.deepEqual(await (await api('/v1/auth/organization', { headers: { cookie: appCookie } })).json(), { state: 'authenticated' });
  assert.equal((await api(callback, { headers: { cookie: cookie(begin, 'ai_organization_state') } })).status, 401);
}));

test('fixture attempts and completion tickets expire independently', async () => {
  let now = 1_000_000;
  const accounts = createAccountSessionMock({ projectId: project, administrator: username, password });
  const fixture = createExternalLoginFixture(accounts, project, () => now);
  const attempt = fixture.begin('idaas_oauth', '/trace');
  const code = await fixture.identify('idaas_oauth', { ...attempt, username, password });
  const { completion } = fixture.acceptCallback('idaas_oauth', { ...attempt, code });
  assert.ok(completion);
  const delayed = fixture.begin('idaas_oauth', '/trace');
  now += 60_000;
  assert.throws(() => fixture.complete(completion), /expired/);
  now += 240_000;
  await assert.rejects(fixture.identify('idaas_oauth', { ...delayed, username, password }), /expired/);
});

test('account activity requires a same-origin request and never replaces the login cookie', () => run('organization', async (api, accounts) => {
  const { session } = await accounts.login(username, password);
  const path = '/v1/auth/session';
  const headers = { cookie: 'ai_account_session=' + session, origin };
  const status = await api(path, { headers });
  assert.equal(status.status, 200);
  assert.ok((await status.json()).remainingMs > 0);
  assert.equal((await api(path, { method: 'POST', headers: { ...headers, origin: 'https://other.example' } })).status, 403);
  assert.equal((await api(path, { method: 'POST', headers: { origin } })).status, 401);
  assert.equal((await api(path, { headers: { cookie: 'obs_session=project-token' } })).status, 204);
  const renewed = await api(path, { method: 'POST', headers });
  assert.equal(renewed.status, 200);
  assert.equal(renewed.headers.has('set-cookie'), false);
  const data = await renewed.json();
  assert.ok(data.remainingMs <= 28_800_000 && data.remainingMs > 28_790_000);
  assert.equal(data.idleSeconds, 28_800);
}));
