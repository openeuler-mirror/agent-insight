/**
 * Defines the content-addressed store for file artifacts that business modules persist and read by reference.
 *
 * @packageDocumentation
 */
import type { WorkspaceContext } from '../../../common/context/call-context';
import type { ArtifactRef } from '../../../common/shared-interfaces/artifact-ref';

/**
 * Stores artifact content by SHA-256 digest; the same content in one workspace is stored once.
 *
 * @remarks
 * Scope: every call requires a `WorkspaceContext`; a reference can only be read or removed with a context of the same workspace.
 * Caller: `packages/core/evaluation/application/harbor-native-jobs.ts`, `packages/core/observation/adapters/telemetry-archive.ts`, `packages/core/optimization/application/skill-generator.ts`, `packages/core/foundation/storage/runtime/artifact-upload.ts`, `extensions/evaluation/benchmarks/harbor/index.ts`.
 */
export interface ArtifactStore {
  /**
   * 成功返回的引用可从同一部署的其他实例读取。
   *
   * @param context - the workspace that owns the artifact
   * @param content - the content in chunks; it is streamed and hashed while it is written
   * @returns the reference of the stored content; `revision` is its SHA-256 hex digest and `digest` the same value with the `sha256:` prefix
   * @remarks
   * Cancellation: honors `context.signal` while streaming; an aborted or failed upload leaves no file behind.
   */
  put(context: WorkspaceContext, content: AsyncIterable<Uint8Array>): Promise<ArtifactRef>;
  /**
   * Streams the content of an artifact.
   *
   * @param context - the workspace that owns the artifact
   * @param ref - the reference returned by `put`
   * @returns the content in chunks; the store verifies the size and the digest while streaming and rejects on a mismatch
   * @remarks
   * Cancellation: honors `context.signal` while streaming.
   */
  read(context: WorkspaceContext, ref: ArtifactRef): Promise<AsyncIterable<Uint8Array>>;
  /**
   * Deletes an artifact.
   *
   * @param context - the workspace that owns the artifact
   * @param ref - the reference returned by `put`
   * @returns a promise that settles after the file has been unlinked
   * @remarks
   * Removing an artifact that no longer exists succeeds.
   */
  remove(context: WorkspaceContext, ref: ArtifactRef): Promise<void>;
}
