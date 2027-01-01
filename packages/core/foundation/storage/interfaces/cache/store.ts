/**
 * Defines the cache for rebuildable byte values that business modules share within one process.
 *
 * @packageDocumentation
 */
import type { WorkspaceContext } from '../../../common/context/call-context';

/**
 * 键按授权工作区隔离。未命中时调用者应能重建数据。
 *
 * @remarks
 * The bundled memory cache evicts the least recently used entries once the entry or byte limit is reached, and does not store a value that alone exceeds the byte limit.
 * Caller: `apps/server/src/controllers/foundation/storage/readiness.ts`.
 */
export interface CacheStore {
  /**
   * Reads a cached value.
   *
   * @param context - the workspace that owns the key
   * @param key - the cache key within the workspace; non-empty and at most 512 characters
   * @returns a copy of the stored value, or `undefined` when the key is absent or its time to live has elapsed
   * @remarks
   * Cancellation: rejects immediately when `context.signal` is already aborted.
   */
  get(context: WorkspaceContext, key: string): Promise<Uint8Array | undefined>;
  /**
   * Stores a value until its time to live elapses.
   *
   * @param context - the workspace that owns the key
   * @param key - the cache key within the workspace; non-empty and at most 512 characters
   * @param value - the bytes to store; a copy is kept
   * @param ttlSeconds - how long the value stays readable, in seconds; a positive number
   * @remarks
   * Cancellation: rejects immediately when `context.signal` is already aborted.
   */
  set(context: WorkspaceContext, key: string, value: Uint8Array, ttlSeconds: number): Promise<void>;
  /**
   * Drops a cached value.
   *
   * @param context - the workspace that owns the key
   * @param key - the cache key within the workspace
   * @remarks
   * Deleting an absent key succeeds.
   */
  delete(context: WorkspaceContext, key: string): Promise<void>;
}
