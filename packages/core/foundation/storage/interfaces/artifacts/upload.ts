/**
 * Defines the metadata of an admitted upload and the target through which it reserves a business identity and associates it with stored artifact content.
 *
 * @packageDocumentation
 */
import type { WorkspaceContext } from '../../../common/context/call-context';
import type { ArtifactRef } from '../../../common/shared-interfaces/artifact-ref';

/**
 * Describes one upload as declared by the client; the host verifies the content against it.
 */
export interface ArtifactUploadMetadata {
  /** File name; starts with a letter or digit, may contain `.`, `_`, `-`, and `/`, and is at most 128 characters long. */
  readonly name: string;
  /** Media type of the content; at most 128 characters. */
  readonly mediaType: string;
  /** Declared digest of the content, in the form `sha256:` followed by 64 lowercase hex digits. */
  readonly sha256: string;
  /** Declared size of the content in bytes; a positive safe integer. */
  readonly sizeBytes: number;
}

/**
 * Receipt that binds a stored artifact to the business identity that the reserving module holds for it.
 */
export interface ArtifactUploadReceipt {
  /** Business identifier of the uploaded artifact, assigned by the reserving module. */
  readonly artifactId: string;
  /** Digest of the stored content, in the form `sha256:<hex>`. */
  readonly sha256: string;
  /** Size of the stored content in bytes. */
  readonly size: number;
}

/**
 * Binds an admitted upload to a workspace and to the reservation that the business module holds for it.
 *
 * @remarks
 * Caller: `persistArtifactUpload` in `packages/core/foundation/storage/runtime/artifact-upload.ts`; targets are produced by `apps/server/src/controllers/foundation/storage/artifact-upload.ts` and `packages/core/evaluation/application/benchmark-native-callbacks.ts`.
 */
export interface ArtifactUploadTarget {
  /** Workspace that owns the uploaded artifact. */
  readonly context: WorkspaceContext;
  /** Receipt of an earlier identical upload; when present the content is verified again and this receipt is returned without storing anything. */
  readonly previous?: ArtifactUploadReceipt;
  /**
   * Reserves the business identity of the upload.
   *
   * @returns an object whose `associate` turns the stored reference into a receipt
   * @remarks
   * Called only after the whole content passed verification, so that a truncated or corrupt upload reserves nothing.
   */
  reserve(): Promise<{
    /**
     * Binds the stored artifact to the reservation.
     *
     * @param ref - the reference that `ArtifactStore.put` returned
     * @returns the receipt to return to the uploader
     */
    associate(ref: ArtifactRef): Promise<ArtifactUploadReceipt>;
  }>;
}
