import { createHash, randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, mkdir, open, rename, unlink } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import type { WorkspaceContext } from '../../../../common/context/call-context';
import type { ArtifactRef } from '../../../../common/shared-interfaces/artifact-ref';
import type { ArtifactStore } from '../../../interfaces/artifacts/store';

function sha256(text: string): string {
  return createHash('sha256').update(text).digest('hex');
}

function workspaceKey(context: WorkspaceContext): string {
  if (!context.projectId || !context.workspaceId) throw new Error('Artifact workspace scope is required');
  return sha256(JSON.stringify([context.projectId, context.workspaceId]));
}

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
  const digest = createHash('sha256');
  let size = 0;
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    for await (const chunk of file.createReadStream({ signal, autoClose: false })) {
      size += chunk.byteLength;
      if (size > ref.sizeBytes) throw new Error('Artifact size does not match reference');
      digest.update(chunk);
      yield chunk;
    }
  } finally {
    await file.close();
  }
  if (size !== ref.sizeBytes || `sha256:${digest.digest('hex')}` !== ref.digest) {
    throw new Error('Artifact digest or size does not match reference');
  }
}

export function createFilesystemArtifactStore(directory: string): ArtifactStore {
  if (!directory) throw new Error('Artifact directory is required');
  const root = resolve(directory);

  function referencePath(context: WorkspaceContext, ref: ArtifactRef) {
    const scope = workspaceKey(context);
    if (ref.projectId !== context.projectId || !/^[a-f0-9]{64}$/u.test(ref.revision) ||
        ref.digest !== `sha256:${ref.revision}` || ref.id !== sha256(`${scope}:${ref.revision}`) ||
        !Number.isSafeInteger(ref.sizeBytes) || ref.sizeBytes < 0) {
      throw new Error('Artifact reference does not match its scope or format');
    }
    return join(root, scope, ref.id);
  }

  return {
    async put(context, content) {
      context.signal?.throwIfAborted();
      const scope = workspaceKey(context);
      const scopeDirectory = join(root, scope);
      const firstCreated = await mkdir(scopeDirectory, { recursive: true, mode: 0o700 });
      const temporary = join(scopeDirectory, `.${randomUUID()}.tmp`);
      const hash = createHash('sha256');
      let sizeBytes = 0;
      try {
        const handle = await open(temporary, 'wx', 0o600);
        try {
          for await (const chunk of content) {
            context.signal?.throwIfAborted();
            const bytes = Buffer.from(chunk);
            sizeBytes += bytes.byteLength;
            if (!Number.isSafeInteger(sizeBytes)) throw new Error('Artifact size exceeds safe range');
            hash.update(bytes);
            await handle.writeFile(bytes);
          }
          await handle.sync();
        } finally {
          await handle.close();
        }

        context.signal?.throwIfAborted();
        const revision = hash.digest('hex');
        const id = sha256(`${scope}:${revision}`);
        await rename(temporary, join(scopeDirectory, id));
        const lastDirectory = firstCreated && firstCreated !== scopeDirectory ? dirname(firstCreated) : dirname(root);
        for (let current = scopeDirectory; ; current = dirname(current)) {
          await syncDirectory(current);
          if (current === lastDirectory) break;
        }
        return { projectId: context.projectId, id, revision, digest: `sha256:${revision}`, sizeBytes };
      } catch (error) {
        await unlink(temporary).catch(() => undefined);
        throw error;
      }
    },
    async read(context, ref) {
      context.signal?.throwIfAborted();
      const path = referencePath(context, ref);
      const stat = await lstat(path);
      if (!stat.isFile() || stat.size !== ref.sizeBytes) throw new Error('Artifact file or size does not match reference');
      return readVerified(path, ref, context.signal);
    },
    async remove(context, ref) {
      context.signal?.throwIfAborted();
      const path = referencePath(context, ref);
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
