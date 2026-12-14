import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createBootstrapAccess } from '../../../../packages/core/project-auth/adapters/credentials/bootstrap-token';

const config = { projectId: 'project-a', principalId: 'project-operator', token: 'local-fixture-token-only' };
const access = createBootstrapAccess(config);

test('binds the authenticated project and principal to the request', async () => {
  const context = await access.authenticate({ credential: config.token, projectId: 'project-a', requestId: 'request-1' });
  assert.deepEqual(context, {
    projectId: 'project-a', workspaceId: 'project-a', principalId: 'project-operator', requestId: 'request-1',
  });
  assert.deepEqual(access.getIdentity(context), {
    projectId: 'project-a', workspaceId: 'project-a', principalId: 'project-operator',
  });
});

test('rejects invalid credentials and denies access to a different project', async () => {
  await assert.rejects(
    () => access.authenticate({ credential: 'wrong', projectId: 'project-b', requestId: 'request-2' }),
    { definition: { code: 'AUTH_REQUIRED', category: 'unauthenticated', safeMessage: '访问凭据无效，请重新连接项目。', retryable: false } },
  );
  await assert.rejects(
    () => access.authenticate({ credential: config.token, projectId: 'project-b', requestId: 'request-3' }),
    { definition: { code: 'PROJECT_FORBIDDEN', category: 'forbidden', safeMessage: '没有该项目的访问权限。', retryable: false } },
  );
});
