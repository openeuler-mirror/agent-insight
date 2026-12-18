import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createDeviceManagementMock } from '../../../../../packages/core/foundation/device-management/adapters/device-management-mock';

test('admin can filter devices and publish, reload and reset revisioned configuration', async () => {
  let now = 1_700_000_000_000;
  const service = createDeviceManagementMock(() => now);
  const context = { projectId: 'project', principalId: 'operator', requestId: 'test-request' };
  const list = await service.listClients(context, { page: 1, pageSize: 20, status: 'online' });
  assert.equal(list.total, 1);
  const id = list.items[0].id;
  assert.equal((await service.listClients(context, { page: 1, pageSize: 20, keyword: 'absent' })).total, 0);
  const initial = await service.readConfig(context, id, 'opencode');
  assert.equal(initial.revision, 0);
  const result = await service.saveConfig(context, id, 'opencode', {
    expectedRevision: 0, overrideDiff: { enabled: false }, sync: true,
  });
  assert.equal(result.revision, 1);
  await assert.rejects(service.resetConfig(context, id, 'opencode', 0), /changed/i);
  let current = await service.readConfig(context, id, 'opencode');
  assert.equal(current.effectiveConfig.enabled, false);
  assert.equal(current.fieldSources.enabled, 'client_override');
  assert.equal(current.delivery.status, 'sync_notified');
  now += 4_000;
  current = await service.readConfig(context, id, 'opencode');
  assert.equal(current.delivery.status, 'ras_loaded');
  assert.equal((await service.readConfig({ ...context, projectId: 'other' }, id, 'opencode')).effectiveConfig.enabled, true);
  assert.equal((await service.resetConfig(context, id, 'opencode', 1)).revision, 2);
  assert.equal((await service.readConfig(context, id, 'opencode')).effectiveConfig.enabled, true);
});
