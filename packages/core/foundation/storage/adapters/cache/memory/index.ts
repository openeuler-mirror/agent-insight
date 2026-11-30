import type { WorkspaceContext } from '../../../../common/context/call-context';
import type { CacheStore } from '../../../storage-interfaces/cache';

interface Options {
  maxEntries: number;
  maxBytes: number;
  now?: () => number;
}

export function createMemoryCache({ maxEntries, maxBytes, now = Date.now }: Options): CacheStore {
  if (!Number.isSafeInteger(maxEntries) || maxEntries < 1 || !Number.isSafeInteger(maxBytes) || maxBytes < 1) {
    throw new RangeError('Invalid cache limits');
  }
  const values = new Map<string, { value: Uint8Array; expires: number; bytes: number }>();
  let usedBytes = 0;

  function scoped(context: WorkspaceContext, key: string) {
    context.signal?.throwIfAborted();
    if (!context.projectId || !context.workspaceId || !key || key.length > 512) {
      throw new Error('Cache scope and key are required');
    }
    return JSON.stringify([context.projectId, context.workspaceId, key]);
  }

  function remove(key: string) {
    const item = values.get(key);
    if (!item) return;
    usedBytes -= item.bytes;
    values.delete(key);
  }

  return {
    async get(context, key) {
      const identity = scoped(context, key);
      const item = values.get(identity);
      if (!item) return;
      if (item.expires <= now()) {
        remove(identity);
        return;
      }
      values.delete(identity);
      values.set(identity, item);
      return Uint8Array.from(item.value);
    },
    async set(context, key, value, ttlSeconds) {
      const identity = scoped(context, key);
      const current = now();
      const expires = current + ttlSeconds * 1000;
      if (!Number.isFinite(ttlSeconds) || ttlSeconds <= 0 || !Number.isSafeInteger(Math.ceil(expires))) {
        throw new RangeError('Invalid cache TTL');
      }
      const bytes = Buffer.byteLength(identity) + value.byteLength;
      remove(identity);
      if (bytes > maxBytes) return;
      for (const [entry, item] of values) if (item.expires <= current) remove(entry);
      while (usedBytes + bytes > maxBytes || values.size >= maxEntries) {
        remove(values.keys().next().value!);
      }
      values.set(identity, { value: Uint8Array.from(value), expires, bytes });
      usedBytes += bytes;
    },
    async delete(context, key) { remove(scoped(context, key)); },
  };
}
