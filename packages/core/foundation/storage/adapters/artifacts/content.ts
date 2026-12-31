import { createHash } from 'node:crypto';
import type { FileHandle } from 'node:fs/promises';
import type { WorkspaceContext } from '../../../common/context/call-context';
import type { ArtifactRef } from '../../../common/shared-interfaces/artifact-ref';

function sha256(text: string): string {
  return createHash('sha256').update(text).digest('hex');
}

export function workspaceKey(context: WorkspaceContext): string {
  if (!context.projectId || !context.workspaceId) throw new Error('Artifact workspace scope is required');
  return sha256(JSON.stringify([context.projectId, context.workspaceId]));
}

export function artifactKey(context: WorkspaceContext, ref: ArtifactRef): string {
  const scope = workspaceKey(context);
  if (ref.projectId !== context.projectId || !/^[a-f0-9]{64}$/u.test(ref.revision) ||
      ref.digest !== `sha256:${ref.revision}` || ref.id !== sha256(`${scope}:${ref.revision}`) ||
      !Number.isSafeInteger(ref.sizeBytes) || ref.sizeBytes < 0) {
    throw new Error('Artifact reference does not match its scope or format');
  }
  return `${scope}/${ref.id}`;
}

export async function stageContent(context: WorkspaceContext, content: AsyncIterable<Uint8Array>,
  file: FileHandle): Promise<ArtifactRef> {
  const scope = workspaceKey(context);
  const hash = createHash('sha256');
  let sizeBytes = 0;
  for await (const chunk of content) {
    context.signal?.throwIfAborted();
    const bytes = Buffer.from(chunk);
    sizeBytes += bytes.byteLength;
    if (!Number.isSafeInteger(sizeBytes)) throw new Error('Artifact size exceeds safe range');
    hash.update(bytes);
    await file.writeFile(bytes);
  }
  context.signal?.throwIfAborted();
  const revision = hash.digest('hex');
  const id = sha256(`${scope}:${revision}`);
  return { projectId: context.projectId, id, revision, digest: `sha256:${revision}`, sizeBytes };
}

export async function* verifiedContent(source: AsyncIterable<Uint8Array>, ref: ArtifactRef): AsyncIterable<Uint8Array> {
  const digest = createHash('sha256');
  let size = 0;
  for await (const chunk of source) {
    size += chunk.byteLength;
    if (size > ref.sizeBytes) throw new Error('Artifact size does not match reference');
    digest.update(chunk);
    yield chunk;
  }
  if (size !== ref.sizeBytes || `sha256:${digest.digest('hex')}` !== ref.digest) {
    throw new Error('Artifact digest or size does not match reference');
  }
}
