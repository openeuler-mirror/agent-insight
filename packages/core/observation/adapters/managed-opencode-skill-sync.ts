import { createHash, randomUUID } from 'node:crypto';
import { lstat, mkdir, mkdtemp, readlink, realpath, rename, rm, symlink, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import type { SkillCatalogService } from '../../optimization/interfaces/skill-optimization-service';
import { observationError } from '../validation/observation-errors';
import type { OpenCodeSkillSync } from '../interfaces/collector-integration-service';

const hash = (input: unknown) => createHash('sha256').update(JSON.stringify(input)).digest('hex');
const missing = (error: unknown) => (error as NodeJS.ErrnoException)?.code === 'ENOENT';
const conflict = () => observationError('OPENCODE_SKILL_DESTINATION_CONFLICT', 'conflict',
  'The configured OpenCode directory already contains an unmanaged Skill.');
const invalid = () => observationError('OPENCODE_SKILL_SYNC_INVALID', 'invalid-input', 'Provide a valid Skill identifier, version and file bundle.');

async function directory(path: string) {
  await mkdir(path, { recursive: true, mode: 0o700 });
  const stat = await lstat(path);
  if (!stat.isDirectory() || stat.isSymbolicLink()) throw conflict();
}

export function createManagedOpenCodeSkillSync(root: string | undefined,
  catalog: Pick<SkillCatalogService, 'getVersion'>): OpenCodeSkillSync['syncVersion'] {
  if (root !== undefined && !isAbsolute(root)) throw new Error('Use an absolute path for OBSERVATION_OPENCODE_SKILL_DIRECTORY.');
  return async (context, request) => {
    if (!root) throw observationError('OPENCODE_SKILL_DIRECTORY_NOT_CONFIGURED', 'unavailable', 'Configure a managed OpenCode Skill directory.');
    const name = request.skillId;
    if (!name || name === '.' || name === '..' || /[/\\:\x00-\x1f\x7f]/.test(name)) throw invalid();
    const version = Number(request.version);
    if (!/^[1-9][0-9]{0,9}$/.test(request.version) || !Number.isSafeInteger(version) || version > 2147483647) {
      throw invalid();
    }
    const asset = await catalog.getVersion(context, name, version, true);
    if (!asset.fileContents || !Object.hasOwn(asset.fileContents, 'SKILL.md')) throw invalid();
    const files = Object.entries(asset.fileContents);
    await directory(root);
    const workspace = join(await realpath(root), hash([context.projectId, context.workspaceId, context.principalId]));
    await directory(workspace);
    const versions = join(workspace, '.versions');
    await directory(versions);
    const pinned = join(versions, hash([name, version, asset.skill.id, asset.skill.digest]));
    const targetDir = join(workspace, name);
    const assertManaged = async () => {
      const existing = await lstat(targetDir).catch((error: unknown) => { if (!missing(error)) throw error; });
      if (!existing) return;
      if (!existing.isSymbolicLink() || dirname(resolve(workspace, await readlink(targetDir))) !== versions) throw conflict();
    };
    await assertManaged();
    const stage = await mkdtemp(join(versions, 'new-'));
    const link = join(workspace, '.new-' + randomUUID());
    try {
      for (const [path, content] of files) {
        if (typeof content !== 'string' || /[\\:\x00-\x1f\x7f]/.test(path) ||
            path.split('/').some(part => !part || part === '.' || part === '..')) throw invalid();
        const destination = join(stage, path);
        await directory(dirname(destination));
        await writeFile(destination, content, { flag: 'wx', mode: 0o600 });
      }
      try {
        await rename(stage, pinned);
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code;
        if (code !== 'EEXIST' && code !== 'ENOTEMPTY') throw error;
        const present = await lstat(pinned);
        if (!present.isDirectory() || present.isSymbolicLink()) throw conflict();
      }
      await symlink(join('.versions', pinned.slice(versions.length + 1)), link);
      await assertManaged();
      await rename(link, targetDir);
      return { success: true, skillId: request.skillId, version: request.version };
    } finally {
      await rm(link, { force: true });
      await rm(stage, { recursive: true, force: true });
    }
  };
}
