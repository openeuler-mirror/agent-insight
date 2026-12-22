import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import test, { type TestContext } from 'node:test';
import { createClientInstallDownloadController } from '../../../../../apps/server/src/controllers/foundation/device-management/client-install-download';
import { json, type ProjectRequest } from '../../../../../apps/server/src/http/shared/project-request';
import { ApplicationError, httpStatusForError } from '../../../../../packages/core/foundation/common/errors/runtime';
import { createClientInstallDownloadMock } from '../../../../../packages/core/foundation/device-management/adapters/client-install-download-mock';
import { createPersonalInstallers } from '../../../../../packages/core/foundation/device-management/adapters/personal-installers';
import { createAccountCaptureKeys, createAccountDeviceInstallKeys } from '../../../../../packages/core/project-auth/adapters/credentials/account-capture-keys';
import { createInstallationAccountService } from '../../../../../packages/core/project-auth/application/installation-account';
import type { IntegrationAccount } from '../../../../../packages/core/project-auth/interfaces/integration-account-service';

const prefix = '/v1/platform';
const platformToken = 'username-install-platform-credential';
const platformOrigin = 'https://platform.example';

function accountFixture() {
  const accounts = new Map<string, IntegrationAccount>();
  const resolveOrCreate = async (rawUsername: string): Promise<IntegrationAccount> => {
    const username = rawUsername.trim().toLowerCase();
    if (!/^[a-z0-9][a-z0-9._+@-]{0,127}$/.test(username)) {
      throw new ApplicationError({
        code: 'ACCOUNT_USERNAME_INVALID', category: 'invalid-input', safeMessage: 'Invalid account username.', retryable: false,
      });
    }
    const existing = accounts.get(username);
    if (existing) return existing;
    const created = { username, principalId: 'account:' + username, admin: false, disabled: false };
    accounts.set(username, created);
    return created;
  };
  const lookup = async (principalId: string) => {
    const account = [...accounts.values()].find(item => item.principalId === principalId);
    return account ? { username: account.username, revision: 1 } : undefined;
  };
  return { accounts, resolveOrCreate, lookup };
}

async function setup(t: TestContext, personal = true) {
  const authorize: ProjectRequest = async (req, projectId, requestId) => {
    if (req.headers.authorization !== 'Bearer ' + platformToken) {
      throw new ApplicationError({
        code: 'PROJECT_SESSION_REQUIRED', category: 'unauthenticated', safeMessage: 'Sign in to continue.', retryable: false,
      });
    }
    return { projectId, workspaceId: projectId, requestId, principalId: 'fixture' };
  };
  const distribution = createClientInstallDownloadMock();
  const fixture = accountFixture();
  const captureKeys = createAccountCaptureKeys('username-install-signing-secret', 'mock-project', fixture.lookup);
  const installKeys = createAccountDeviceInstallKeys('username-install-signing-secret', 'mock-project', fixture.lookup);
  const controller = createClientInstallDownloadController(distribution, authorize, 'mock-project', personal ? {
    keys: captureKeys, installKeys,
    installers: origin => createPersonalInstallers(distribution, origin),
    installation: createInstallationAccountService({ resolveOrCreate: fixture.resolveOrCreate }, captureKeys),
  } : undefined, platformOrigin);
  const server = createServer((req, res) => {
    const url = new URL(req.url!, 'http://local');
    void controller(req, res, url, 'username-install-test').then(handled => {
      if (!handled) json(res, 404, { code: 'ROUTE_NOT_FOUND' });
    }).catch(error => {
      if (error instanceof ApplicationError) json(res, httpStatusForError(error.definition.category), {
        code: error.definition.code, message: error.definition.safeMessage, request_id: 'username-install-test',
      });
      else json(res, 500, { code: 'TEST_ERROR', message: (error as Error).message });
    });
  }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { server.close(); server.closeAllConnections(); });
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  return { origin: 'http://127.0.0.1:' + address.port, fixture, captureKeys };
}

test('a username installs the collectors with the capture key of its own account', async t => {
  const { origin, fixture, captureKeys } = await setup(t);
  const path = origin + prefix + '/installers/standard?platform=linux&frameworks=opencode&username=ZhangSan';
  const response = await fetch(path);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  assert.equal(response.headers.get('content-disposition'), 'attachment; filename="agent-insight-standard-setup.sh"');
  const script = await response.text();
  assert.ok(script.includes('AGENT_INSIGHT_API_KEY:'));
  assert.ok(!script.includes(platformToken));
  const key = /"key":"([^"]+)"/.exec(script)?.[1] ?? '';
  assert.match(key, /^aic1_[A-Za-z0-9_-]+\.[A-Za-z0-9_-]{43}$/);
  const identity = await captureKeys.verify(key);
  assert.equal(identity?.username, 'zhangsan');
  assert.equal(identity?.principalId, 'account:zhangsan');
  assert.equal(fixture.accounts.get('zhangsan')?.principalId, 'account:zhangsan');
  const repeated = await fetch(path);
  const repeatedKey = /"key":"([^"]+)"/.exec(await repeated.text())?.[1];
  assert.equal(repeatedKey, key);
});

test('windows username installations return a PowerShell script for the same account', async t => {
  const { origin, captureKeys } = await setup(t);
  const response = await fetch(origin + prefix + '/installers/standard?platform=windows&frameworks=opencode&username=lisi');
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('content-disposition'), 'attachment; filename="agent-insight-standard-setup.ps1"');
  const script = await response.text();
  const key = /"key":"([^"]+)"/.exec(script)?.[1] ?? '';
  assert.equal((await captureKeys.verify(key))?.username, 'lisi');
});

test('disabled and administrator accounts are refused without issuing a key', async t => {
  const { origin, fixture } = await setup(t);
  fixture.accounts.set('blocked', { username: 'blocked', principalId: 'account:blocked', admin: false, disabled: true });
  fixture.accounts.set('root', { username: 'root', principalId: 'account:root', admin: true, disabled: false });
  const disabled = await fetch(origin + prefix + '/installers/standard?platform=linux&frameworks=opencode&username=blocked');
  assert.equal(disabled.status, 403);
  assert.equal((await disabled.json()).code, 'INSTALL_ACCOUNT_DISABLED');
  const admin = await fetch(origin + prefix + '/installers/standard?platform=linux&frameworks=opencode&username=root');
  assert.equal(admin.status, 409);
  assert.equal((await admin.json()).code, 'INSTALL_ACCOUNT_FORBIDDEN');
});

test('username installation stays unavailable outside standalone account mode', async t => {
  const { origin } = await setup(t, false);
  const response = await fetch(origin + prefix + '/installers/standard?platform=linux&frameworks=opencode&username=wangwu');
  assert.equal(response.status, 503);
  assert.equal((await response.json()).code, 'INSTALL_ACCOUNT_UNAVAILABLE');
});

test('a bearer credential takes precedence over the username parameter', async t => {
  const { origin, fixture } = await setup(t);
  fixture.accounts.set('blocked', { username: 'blocked', principalId: 'account:blocked', admin: false, disabled: true });
  const response = await fetch(origin + prefix + '/installers/standard?platform=linux&frameworks=opencode&username=blocked',
    { headers: { Authorization: 'Bearer ' + platformToken } });
  assert.equal(response.status, 200);
  assert.match(await response.text(), /Agent Insight Mock/);
});

test('username installation rejects unsupported installers and malformed usernames', async t => {
  const { origin, fixture } = await setup(t);
  const unsupported = await fetch(origin + prefix + '/installers/ras-client?platform=linux&frameworks=opencode&username=zhangsan');
  assert.equal(unsupported.status, 400);
  assert.equal((await unsupported.json()).code, 'INSTALL_ACCOUNT_VARIANT_UNSUPPORTED');
  const malformed = await fetch(origin + prefix + '/installers/standard?platform=linux&frameworks=opencode&username=bad%20name');
  assert.equal(malformed.status, 400);
  assert.equal((await malformed.json()).code, 'ACCOUNT_USERNAME_INVALID');
  const platforms = await fetch(origin + prefix + '/installers/standard?frameworks=opencode&username=zhangsan');
  assert.equal(platforms.status, 400);
  assert.equal((await platforms.json()).code, 'INSTALLER_UNSUPPORTED');
  const major = await fetch(origin + prefix + '/installers/standard?platform=linux&frameworks=opencode&opencode-major=3&username=zhangsan');
  assert.equal(major.status, 400);
  assert.equal((await major.json()).code, 'INSTALLER_OPENCODE_MAJOR_INVALID');
  assert.equal(fixture.accounts.size, 0);
});

test('a username installation carries the requested OpenCode major version into the collector script', async t => {
  const { origin } = await setup(t);
  const response = await fetch(origin + prefix + '/installers/standard?platform=windows&frameworks=opencode&opencode-major=1&username=sunqi');
  assert.equal(response.status, 200);
  const script = await response.text();
  const install = JSON.parse(/const install = (\{.*?\});/s.exec(script)?.[1] ?? '{}') as {
    opencodeMajor?: string;
    steps?: { framework: string; artifact?: string }[];
  };
  assert.equal(install.opencodeMajor, '1');
  const artifact = install.steps?.find(item => item.framework === 'opencode')?.artifact ?? '';
  assert.match(Buffer.from(artifact, 'base64').toString('utf8'), /"opencodeMajor":"1"/);
});

test('a username installation carries the model gateway switch and rejects other values', async t => {
  const { origin } = await setup(t);
  const enabled = await fetch(origin + prefix + '/installers/standard?platform=windows&frameworks=opencode&model-proxy=enable&username=sunqi');
  assert.equal(enabled.status, 200);
  const install = JSON.parse(/const install = (\{.*?\});/s.exec(await enabled.text())?.[1] ?? '{}') as { modelProxy?: string };
  assert.equal(install.modelProxy, 'enable');
  const ignored = await fetch(origin + prefix + '/installers/standard?platform=windows&frameworks=claude&model-proxy=enable&username=sunqi');
  assert.equal(ignored.status, 200);
  assert.equal(JSON.parse(/const install = (\{.*?\});/s.exec(await ignored.text())?.[1] ?? '{}').modelProxy, undefined);
  const rejected = await fetch(origin + prefix + '/installers/standard?platform=windows&frameworks=opencode&model-proxy=true&username=sunqi');
  assert.equal(rejected.status, 400);
  assert.equal((await rejected.json()).code, 'INSTALLER_MODEL_PROXY_INVALID');
});

test('only a GET download accepts a username, the POST authorization still needs a session', async t => {
  const { origin, fixture } = await setup(t);
  const response = await fetch(origin + prefix + '/installers/standard?platform=linux&frameworks=opencode&username=zhangsan',
    { method: 'POST' });
  assert.equal(response.status, 401);
  assert.equal(fixture.accounts.size, 0);
});
