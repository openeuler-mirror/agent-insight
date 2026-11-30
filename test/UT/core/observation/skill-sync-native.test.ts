import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, mkdir, readFile, readlink, rm, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createManagedOpenCodeSkillSync } from '../../../../packages/core/observation/adapters/managed-opencode-skill-sync';

test('publishes a complete immutable version, isolates owners and refuses an unmanaged destination', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'native-skill-sync-'));
  try {
    const context = { requestId: 'test', projectId: 'test', workspaceId: 'test', principalId: 'one' };
    const catalog = {
      async getVersion(_context: typeof context, name: string, version: number) {
        return { name, version, activeVersion: 1, skill: { id: name, digest: 'sha256:' + 'a'.repeat(64), revision: String(version) },
          content: '# Version ' + version, files: ['SKILL.md', ...(version === 1 ? ['references/build.md'] : [])],
          fileContents: { 'SKILL.md': '# Version ' + version, ...(version === 1 ? { 'references/build.md': 'details' } : {}) } };
      },
    };
    const sync = createManagedOpenCodeSkillSync(directory, catalog);
    const results = await Promise.all([1, 1].map(version => sync(context, { skillId: 'build', version: String(version) })));
    assert.deepEqual(results[0], results[1]);
    assert.deepEqual(results[0], { success: true, skillId: 'build', version: '1' });
    const ownerDirectory = (principalId: string) => join(directory,
      createHash('sha256').update(JSON.stringify([context.projectId, context.workspaceId, principalId])).digest('hex'), 'build');
    const targetDir = ownerDirectory('one');
    assert.equal(await readFile(join(targetDir, 'references/build.md'), 'utf8'), 'details');
    const originalTarget = await readlink(targetDir);
    await sync(context, { skillId: 'build', version: '2' });
    assert.notEqual(await readlink(targetDir), originalTarget);
    assert.equal(await readFile(join(targetDir, 'SKILL.md'), 'utf8'), '# Version 2');
    await assert.rejects(readFile(join(targetDir, 'references/build.md')));
    await sync({ ...context, principalId: 'two' }, { skillId: 'build', version: '1' });
    assert.equal(await readFile(join(ownerDirectory('two'), 'SKILL.md'), 'utf8'), '# Version 1');
    await assert.rejects(sync(context, { skillId: '../build', version: '1' }));
    await rm(targetDir);
    await mkdir(targetDir);
    const conflict = (error: unknown) => (error as { definition?: { code?: string } }).definition?.code === 'OPENCODE_SKILL_DESTINATION_CONFLICT';
    await assert.rejects(sync(context, { skillId: 'build', version: '2' }), conflict);
    await rm(targetDir, { recursive: true });
    await symlink(directory, targetDir);
    await assert.rejects(sync(context, { skillId: 'build', version: '2' }), conflict);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
