import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createAccountCaptureKeys, createAccountDeviceInstallKeys } from '../../../../packages/core/project-auth/adapters/credentials/account-capture-keys';

test('personal capture keys are stable per account and stop working after account revocation', async () => {
  const accounts = new Map([['account:alice', { username: 'alice', revision: 1 }], ['account:bob', { username: 'bob', revision: 1 }]]);
  const lookup = async (id: string) => accounts.get(id);
  const keys = createAccountCaptureKeys('test-platform-only-signing-secret', 'default', lookup);
  const key = await keys.issue('account:alice');
  const installKeys = createAccountDeviceInstallKeys('test-platform-only-signing-secret', 'default', lookup);
  const installKey = await installKeys.issue('account:alice');
  assert.match(installKey!, /^aii1_/);
  assert.equal(await installKeys.issue('account:alice'), installKey);
  assert.notEqual(await installKeys.issue('account:bob'), installKey);
  assert.deepEqual(await installKeys.verify(installKey), { projectId: 'default', workspaceId: 'default', principalId: 'account:alice', username: 'alice' });
  assert.equal(await installKeys.verify(key), undefined);
  assert.equal(await keys.verify(installKey), undefined);
  assert.equal(await createAccountDeviceInstallKeys('test-platform-only-signing-secret', 'other', lookup).verify(installKey), undefined);
  assert.equal(await keys.issue('account:alice'), key);
  assert.notEqual(await keys.issue('account:bob'), key);
  assert.deepEqual(await keys.verify(key), { projectId: 'default', workspaceId: 'default', principalId: 'account:alice', username: 'alice' });
  assert.equal(await keys.verify(key + 'x'), undefined);
  assert.equal(await createAccountCaptureKeys('test-platform-only-signing-secret', 'other', lookup).verify(key), undefined);
  accounts.set('account:alice', { username: 'alice', revision: 2 });
  assert.equal(await keys.verify(key), undefined);
  assert.equal(await installKeys.verify(installKey), undefined);
  accounts.delete('account:alice');
  assert.equal(await keys.verify(key), undefined);
});
