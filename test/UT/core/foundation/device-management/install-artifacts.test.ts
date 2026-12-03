import assert from 'node:assert/strict';
import { mkdtemp, mkdir, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createFilesystemInstallDownloads } from '../../../../../packages/core/foundation/device-management/adapters/install-artifacts';
import { ApplicationError } from '../../../../../packages/core/foundation/common/errors/runtime';

const context = { projectId: 'test', principalId: 'user', requestId: 'req' };

test('downloads only explicitly configured distribution files and their exact published bytes', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'agent-insight-installer-test-'));
  const bundle = Buffer.from('published bytes');
  await mkdir(join(directory, 'release'));
  await writeFile(join(directory, 'release', 'client.tar.gz'), bundle);
  await writeFile(join(directory, 'release', 'opencode.sh'), '#!/bin/sh\nexit 0\n');
  const external = await mkdtemp(join(tmpdir(), 'agent-insight-installer-external-'));
  await writeFile(join(external, 'secret.txt'), 'external');
  await symlink(join(external, 'secret.txt'), join(directory, 'release', 'link.txt'));
  await writeFile(join(directory, 'manifest.json'), JSON.stringify({
    version: 1,
    installers: [
      { variant: 'standard', platform: 'linux', frameworks: ['opencode'], path: 'release/opencode.sh' },
      { variant: 'standard', platform: 'linux', frameworks: ['claude'], path: 'release/missing.sh' },
      { variant: 'codex', platform: 'linux', frameworks: [], path: 'release/opencode.sh' },
    ],
    assets: [{ key: 'bundle', file: 'client', path: 'release/client.tar.gz' },
      { key: 'untrusted', path: 'release/link.txt' }],
  }));
  const artifacts = createFilesystemInstallDownloads(directory);
  assert.deepEqual(await artifacts.listFrameworks?.('linux'), ['opencode', 'codex']);
  assert.deepEqual(await artifacts.listFrameworks?.('windows'), []);
  assert.equal((await artifacts.getInstaller(context, { variant: 'standard', platform: 'linux', frameworks: ['opencode'] })).filename, 'opencode.sh');
  assert.deepEqual((await artifacts.getAsset(context, { key: 'bundle', file: 'client' })).bytes, bundle);
  const unavailable = (error: unknown) => error instanceof ApplicationError && error.definition.code === 'INSTALL_ARTIFACT_NOT_AVAILABLE';
  await assert.rejects(artifacts.getAsset(context, { key: 'untrusted' }), unavailable);
  await assert.rejects(artifacts.getInstaller(context, { variant: 'standard', platform: 'macos', frameworks: ['opencode'] }), unavailable);
});
