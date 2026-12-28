import { randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, mkdir, open, rename, unlink } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import type { WorkspaceContext } from '../../../../common/context/call-context';
import type { ArtifactRef } from '../../../../common/shared-interfaces/artifact-ref';
import type { ArtifactStore } from '../../../interfaces/artifacts/store';
import { artifactKey, stageContent, verifiedContent, workspaceKey } from '../content';

async function syncDirectory(path: string): Promise<void> {
  // Windows cannot fsync a directory handle; rename durability is left to the filesystem there.
  if (process.platform === 'win32') return;
  const handle = await open(path, 'r');
  try {
    await handle.sync();
  } finally {
    await handle.close();
  }
}

async function* readVerified(path: string, ref: ArtifactRef, signal?: AbortSignal): AsyncIterable<Uint8Array> {
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    yield* verifiedContent(file.createReadStream({ signal, autoClose: false }), ref);
  } finally {
    await file.close();
  }
}

export function createFilesystemArtifactStore(directory: string): ArtifactStore {
  if (!directory) throw new Error('Artifact directory is required');
  const root = resolve(directory);

  return {
    async put(context, content) {
      context.signal?.throwIfAborted();
      const scope = workspaceKey(context);
      const scopeDirectory = join(root, scope);
      const firstCreated = await mkdir(scopeDirectory, { recursive: true, mode: 0o700 });
      const temporary = join(scopeDirectory, `.${randomUUID()}.tmp`);
      try {
        const handle = await open(temporary, 'wx', 0o600);
        let ref: ArtifactRef;
        try {
          ref = await stageContent(context, content, handle);
          await handle.sync();
        } finally {
          await handle.close();
        }

        context.signal?.throwIfAborted();
        await rename(temporary, join(scopeDirectory, ref.id));
        const lastDirectory = firstCreated && firstCreated !== scopeDirectory ? dirname(firstCreated) : dirname(root);
        for (let current = scopeDirectory; ; current = dirname(current)) {
          await syncDirectory(current);
          if (current === lastDirectory) break;
        }
        return ref;
      } catch (error) {
        await unlink(temporary).catch(() => undefined);
        throw error;
      }
    },
    async read(context, ref) {
      context.signal?.throwIfAborted();
      const path = join(root, artifactKey(context, ref));
      const stat = await lstat(path);
      if (!stat.isFile() || stat.size !== ref.sizeBytes) throw new Error('Artifact file or size does not match reference');
      return readVerified(path, ref, context.signal);
    },
    async remove(context, ref) {
      context.signal?.throwIfAborted();
      const path = join(root, artifactKey(context, ref));
      try {
        await unlink(path);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
        throw error;
      }
      await syncDirectory(dirname(path));
    },
  };
}
