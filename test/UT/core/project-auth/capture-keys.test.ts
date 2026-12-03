import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createAccountCaptureKeys } from '../../../../packages/core/project-auth/adapters/credentials/account-capture-keys';

test('personal capture keys are stable per account and stop working after account revocation', async () => {
  const accounts = new Map([['account:alice', { username: 'alice', revision: 1 }], ['account:bob', { username: 'bob', revision: 1 }]]);
  const lookup = async (id: string) => accounts.get(id);
  const keys = createAccountCaptureKeys('test-platform-only-signing-secret', 'default', lookup);
  const key = await keys.issue('account:alice');
  assert.equal(await keys.issue('account:alice'), key);
  assert.notEqual(await keys.issue('account:bob'), key);
  assert.deepEqual(await keys.verify(key), { projectId: 'default', workspaceId: 'default', principalId: 'account:alice', username: 'alice' });
  assert.equal(await keys.verify(key + 'x'), undefined);
  assert.equal(await createAccountCaptureKeys('test-platform-only-signing-secret', 'other', lookup).verify(key), undefined);
  accounts.set('account:alice', { username: 'alice', revision: 2 });
  assert.equal(await keys.verify(key), undefined);
  accounts.delete('account:alice');
  assert.equal(await keys.verify(key), undefined);
});
