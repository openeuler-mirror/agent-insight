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

test('only user activity extends a live session, bounded by the original sign-in deadline', async t => {
  let now = Date.now();
  t.mock.method(Date, 'now', () => now);
  const service = createAccountSessionMock({ projectId: 'fixture', administrator: 'admin', password: 'initial-fixture-admin',
    sessionPolicy: { idleSeconds: 60, maxSeconds: 100 } });
  const { session } = await service.login('admin', 'initial-fixture-admin');
  const idle = await service.login('admin', 'initial-fixture-admin');
  const created = service.createAccount(session, { username: 'alice' });
  const setup = await service.login(created.username, created.initialPassword);
  now += 40_000;
  service.authenticate(idle.session, 'fixture');
  assert.equal(service.sessionRemainingMs(idle.session, false), 20_000);
  assert.equal(service.sessionRemainingMs(session, true), 60_000);
  assert.throws(() => service.sessionRemainingMs(setup.session, true), /credentials/i);
  now += 20_000;
  assert.throws(() => service.sessionRemainingMs(idle.session, true), /credentials/i);
  assert.equal(service.sessionRemainingMs(session, true), 40_000);
  now += 40_000;
  assert.throws(() => service.sessionRemainingMs(session, true), /credentials/i);
  assert.throws(() => service.authenticate(session, 'fixture'), /credentials/i);
  assert.equal(service.passwordMode(setup.session), 'setup');
});

test('persistent local and external sessions share deadlines across instances without renewing on reads', async t => {
  const { mkdtemp, rm } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const { join, resolve } = await import('node:path');
  const { readSchemaPlan } = await import('../../../../packages/core/foundation/storage/schema/schema-plan');
  const { migrateSqlite } = await import('../../../../packages/core/foundation/storage/adapters/transactional/sqlite/maintenance');
  const { createSqliteRunner } = await import('../../../../packages/core/foundation/storage/adapters/transactional/sqlite/session');
  const { createPostgresAccountSessions } = await import('../../../../packages/core/project-auth/adapters/credentials/postgres-account-sessions');
  const { createPostgresExternalIdentity } = await import('../../../../packages/core/project-auth/adapters/credentials/postgres-external-identity');
  const directory = await mkdtemp(join(tmpdir(), 'insight-session-'));
  const file = join(directory, 'sessions.db');
  const schema = readSchemaPlan(resolve('packages/core/foundation/storage/schema/transactional/sqlite/upgrades'));
  await migrateSqlite(file, schema);
  const first = createSqliteRunner(file, schema);
  const second = createSqliteRunner(file, schema);
  t.after(async () => {
    await first.close();
    await second.close();
    await rm(directory, { recursive: true, force: true });
  });
  let now = Date.now();
  t.mock.method(Date, 'now', () => now);
  const settings = { projectId: 'fixture', administrator: 'admin', password: 'initial-fixture-admin',
    sessionPolicy: { idleSeconds: 60, maxSeconds: 100 } };
  const local = createPostgresAccountSessions(first, settings);
  const organization = { ...settings, origin: 'https://org.example', provider: {
    mode: 'organization' as const, namespace: 'test', cookieName: 'org', loginUrl: () => '', identify: async () => 'member',
  } };
  const external = createPostgresExternalIdentity(first, organization);
  const localLogin = await local.login(settings.administrator, settings.password);
  const externalLogin = await external.identifyOrganization('example');
  const idle = await local.login(settings.administrator, settings.password);
  const services = [
    [local, createPostgresAccountSessions(second, settings), localLogin.session],
    [external, createPostgresExternalIdentity(second, organization), externalLogin.session],
  ] as const;
  now += 45_000;
  await local.authenticate(idle.session, settings.projectId);
  for (const [owner, peer, session] of services) {
    assert.equal(await owner.sessionRemainingMs(session, false), 15_000);
    assert.equal(await peer.sessionRemainingMs(session, true), 55_000);
  }
  now += 15_000;
  await assert.rejects(async () => local.sessionRemainingMs(idle.session, true), /credentials/i);
  for (const [owner, , session] of services) {
    assert.equal(await owner.sessionRemainingMs(session, false), 40_000);
  }
  now += 40_000;
  for (const [owner, peer, session] of services) {
    await assert.rejects(async () => peer.sessionRemainingMs(session, true), /credentials|sign-in/i);
    await assert.rejects(async () => owner.authenticate(session, settings.projectId), /credentials|sign-in/i);
  }
});
