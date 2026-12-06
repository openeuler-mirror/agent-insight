import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createStoredDeviceLifecycle } from '../../../../../packages/core/foundation/device-management/adapters/device-lifecycle-storage';
import { migrateSqlite } from '../../../../../packages/core/foundation/storage/adapters/transactional/sqlite/maintenance';
import { createSqliteRunner } from '../../../../../packages/core/foundation/storage/adapters/transactional/sqlite/session';
import { ApplicationError } from '../../../../../packages/core/foundation/common/errors/runtime';

test('reinstall preserves the registered device, while a different owner cannot consume their token against it', async t => {
  const area = await mkdtemp(join(tmpdir(), 'device-install-storage-'));
  const filename = join(area, 'platform.sqlite3');
  const schema = await readFile(new URL('../../../../../packages/core/foundation/storage/schema/transactional/sqlite/upgrades/001-platform.sql',
    import.meta.url), 'utf8');
  const plan = [{ version: '001-platform.sql', checksum: 'device-install-reuse', sql: schema }];
  await migrateSqlite(filename, plan);
  const runner = createSqliteRunner(filename, plan);
  t.after(async () => { await runner.close(); await rm(area, { recursive: true, force: true }); });
  const lifecycle = createStoredDeviceLifecycle(runner);
  const owner = { projectId: 'default', principalId: 'one', requestId: 'test' };
  const neighbor = { ...owner, principalId: 'two' };
  const original = await lifecycle.issueInstallToken(owner, 'linux', { installCollectors: true });
  assert.match(original.installToken, /^device-install\.collectors\./);
  assert.equal(await lifecycle.resolveInstallTokenOwner('default', original.installToken), owner.principalId);
  const enrollment = await lifecycle.registerDevice('default', original.installToken, { hostname: 'one' }, []);
  assert.equal(await lifecycle.resolveInstallTokenOwner('default', original.installToken), undefined);
  const existing = { clientId: enrollment.clientId, credential: enrollment.deviceCredential };
  const foreignTicket = await lifecycle.issueInstallToken(neighbor, 'linux', { installCollectors: true });
  await assert.rejects(lifecycle.registerDevice('default', foreignTicket.installToken, {}, [], existing),
    (error: unknown) => error instanceof ApplicationError && error.definition.category === 'forbidden');
  assert.equal(await lifecycle.resolveInstallTokenOwner('default', foreignTicket.installToken), neighbor.principalId);
  assert.equal(await lifecycle.resolveInstallTokenOwner('other', foreignTicket.installToken), undefined);
  const renewed = await lifecycle.issueInstallToken(owner, 'macos', { installCollectors: true });
  const reinstalled = await lifecycle.registerDevice('default', renewed.installToken, { hostname: 'reinstall' }, [], existing);
  assert.deepEqual([reinstalled.clientId, reinstalled.deviceCredential, reinstalled.reused], [existing.clientId, existing.credential, true]);
  assert.equal(await lifecycle.resolveInstallTokenOwner('default', renewed.installToken), undefined);
  assert.deepEqual((await lifecycle.listRegistered(owner)).map(device => device.id), [existing.clientId]);
});
