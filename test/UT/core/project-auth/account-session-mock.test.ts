import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createAccountSessionMock } from '../../../../packages/core/project-auth/adapters/credentials/account-session-mock';

test('account provisioning, initial password and password rotation preserve distinct session scopes', async () => {
  const service = createAccountSessionMock({ projectId: 'fixture', administrator: 'admin', password: 'initial-fixture-admin' });
  const admin = await service.login('admin', 'initial-fixture-admin');
  assert.equal(admin.state, 'authenticated');
  const created = service.createAccount(admin.session, { username: 'alice@example.com' });
  const setup = await service.login(created.username, created.initialPassword);
  assert.equal(setup.state, 'password_setup');
  assert.equal(service.passwordMode(setup.session), 'setup');
  assert.throws(() => service.authenticate(setup.session, 'fixture'), /credentials/i);
  assert.throws(() => service.listAccounts(setup.session), /credentials/i);
  const authenticated = await service.changePassword(setup.session, 'changed-fixture-password');
  assert.equal(service.authenticate(authenticated.session, 'fixture').principalId, 'account:alice@example.com');
  assert.equal(service.passwordMode(authenticated.session), 'change');
  assert.throws(() => service.authenticate(authenticated.session, 'other'), /access/i);
  await assert.rejects(service.login(created.username, created.initialPassword), /credentials/i);
  assert.equal(service.listAccounts(admin.session).accounts.length, 2);
  const summary = service.listAccounts(admin.session);
  assert.doesNotMatch(JSON.stringify(summary), /changed-fixture-password|initial-fixture-admin/);
  service.disableAccount(admin.session, created.username);
  assert.throws(() => service.authenticate(authenticated.session, 'fixture'), /credentials/i);
});
