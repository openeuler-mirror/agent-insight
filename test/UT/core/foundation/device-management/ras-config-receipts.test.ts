import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { createStoredDeviceConfiguration } from '../../../../../packages/core/foundation/device-management/adapters/ras/device-configuration-storage';
import { ApplicationError } from '../../../../../packages/core/foundation/common/errors/runtime';
import { migrateSqlite } from '../../../../../packages/core/foundation/storage/adapters/transactional/sqlite/maintenance';
import { createSqliteRunner } from '../../../../../packages/core/foundation/storage/adapters/transactional/sqlite/session';
import { readSchemaPlan } from '../../../../../packages/core/foundation/storage/schema/schema-plan';

test('accepts loading a verified written revision after download expiry, but rejects expired unwritten and superseded revisions', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'insight-ras-receipts-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const file = join(directory, 'platform.sqlite3');
  const plan = readSchemaPlan(resolve('packages/core/foundation/storage/schema/transactional/sqlite/upgrades'));
  await migrateSqlite(file, plan);
  const runner = createSqliteRunner(file, plan);
  t.after(() => runner.close());

  const context = { projectId: 'default', workspaceId: 'default', principalId: 'owner', requestId: 'test' };
  const clientId = 'opencode-test-client', platform = 'opencode';
  let now = Date.now();
  const service = createStoredDeviceConfiguration(runner, async () => [{ id: clientId, name: clientId,
    hostname: null, status: 'online', lastSeenAt: new Date(now).toISOString(), platforms: [{ id: platform }] }], () => now);
  const first = await service.saveConfig(context, clientId, platform, { expectedRevision: 0, overrideDiff: {}, sync: true });
  assert.deepEqual(await service.pendingClients!(context, [{ clientId, ownerId: 'owner' }]), [clientId]);
  assert.deepEqual(await service.pendingClients!(context, [{ clientId, ownerId: 'another-owner' }]), []);
  const { configVersion, checksum } = await service.readSnapshot(context, clientId, first.configRef);
  const mismatch = (error: unknown) => error instanceof ApplicationError && error.definition.code === 'DEVICE_CONFIG_VERSION_MISMATCH';
  await assert.rejects(service.recordConfigLoad(context, clientId, platform, { configRef: first.configRef, configVersion, checksum, status: 'loaded' }), mismatch);
  await assert.rejects(service.recordConfigLoad(context, clientId, platform, { configRef: 'wrong-ref', configVersion, checksum, status: 'written' }), mismatch);
  await service.recordConfigLoad(context, clientId, platform, { configVersion, checksum, status: 'written' });
  assert.deepEqual(await service.pendingClients!(context, [{ clientId, ownerId: 'owner' }]), []);
  now += 600_001;
  assert.equal((await service.pendingConfigs!(context, clientId)).length, 0);
  await assert.rejects(service.readSnapshot(context, clientId, first.configRef));
  await assert.rejects(service.recordConfigLoad(context, clientId, platform, { configVersion, status: 'loaded' }), mismatch);
  assert.equal((await service.recordConfigLoad(context, clientId, platform, { configVersion, checksum, status: 'loaded' })).deliveryStatus, 'ras_loaded');
  assert.equal((await service.recordConfigLoad(context, clientId, platform, { configVersion, checksum, status: 'loaded' })).deliveryStatus, 'ras_loaded');

  const next = await service.saveConfig(context, clientId, platform, { expectedRevision: first.revision, overrideDiff: {}, sync: true });
  const snapshot = await service.readSnapshot(context, clientId, next.configRef);
  await assert.rejects(service.recordConfigLoad(context, clientId, platform, { configVersion, checksum, status: 'loaded' }), mismatch);
  now += 600_001;
  await assert.rejects(service.recordConfigLoad(context, clientId, platform, { configVersion: snapshot.configVersion,
    checksum: snapshot.checksum, status: 'loaded' }), mismatch);
});
