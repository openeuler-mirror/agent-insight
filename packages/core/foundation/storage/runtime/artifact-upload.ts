import { createHash } from 'node:crypto';
import { ApplicationError } from '../../common/errors/runtime';
import type { ArtifactStore } from '../interfaces/artifacts/store';
import type { ArtifactUploadMetadata, ArtifactUploadTarget } from '../interfaces/artifacts/upload';

export async function persistArtifactUpload(
  store: ArtifactStore, target: ArtifactUploadTarget, file: ArtifactUploadMetadata, content: AsyncIterable<Uint8Array>,
) {
  const mismatch = () => new ApplicationError({ code: 'ARTIFACT_CONTENT_MISMATCH', category: 'invalid-content',
    safeMessage: 'The uploaded bytes do not match the declared size or SHA-256 digest.', retryable: false });
  if (!Number.isSafeInteger(file.sizeBytes) || file.sizeBytes < 1 || !/^sha256:[0-9a-f]{64}$/.test(file.sha256)) throw mismatch();

  async function* verified() {
    const hash = createHash('sha256');
    let size = 0;
    for await (const chunk of content) {
      size += chunk.byteLength;
      if (size > file.sizeBytes) throw mismatch();
      hash.update(chunk);
      yield chunk;
    }
    if (size !== file.sizeBytes || 'sha256:' + hash.digest('hex') !== file.sha256) throw mismatch();
  }

  if (target.previous) {
    for await (const _ of verified()) { /* Drain and validate the retry before returning its receipt. */ }
    return target.previous;
  }

  let reservation: Awaited<ReturnType<ArtifactUploadTarget['reserve']>> | undefined;
  async function* reserveAfterVerification() {
    yield* verified();
    // A truncated or corrupt upload must not reserve the business filename.
    reservation = await target.reserve();
  }

  const ref = await store.put(target.context, reserveAfterVerification());
  if (!reservation || ref.sizeBytes !== file.sizeBytes || ref.digest !== file.sha256) throw mismatch();
  return reservation.associate(ref);
}
