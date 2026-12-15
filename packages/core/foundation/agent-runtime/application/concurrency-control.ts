import type { CallContext } from '../../common/context/call-context';
import { ApplicationError } from '../../common/errors/runtime';
import type { RuntimeCapacity } from '../interfaces/internal/runtime-provider';

export const defaultRuntimeConcurrency = 2;
export const cancelled = () => new ApplicationError({
  code: 'AGENT_RUNTIME_CANCELLED', category: 'conflict', safeMessage: 'Agent execution stopped.', retryable: false,
});

export function createRuntimeCapacity(limit = defaultRuntimeConcurrency): RuntimeCapacity {
  if (!Number.isSafeInteger(limit) || limit < 1) throw new ApplicationError({
    code: 'AGENT_RUNTIME_CONFIG_INVALID', category: 'unavailable', safeMessage: 'Invalid runtime concurrency.', retryable: false,
  });
  let active = 0;
  const waiting = new Set<() => void>();

  async function run<T>({ signal }: CallContext, execute: () => Promise<T>): Promise<T> {
    if (signal?.aborted) throw cancelled();
    if (active < limit) {
      active++;
    } else {
      await new Promise<void>((resolve, reject) => {
        const grant = () => {
          waiting.delete(grant);
          signal?.removeEventListener('abort', abort);
          resolve();
        };
        const abort = () => {
          waiting.delete(grant);
          reject(cancelled());
        };
        waiting.add(grant);
        signal?.addEventListener('abort', abort, { once: true });
      });
    }
    try {
      if (signal?.aborted) throw cancelled();
      return await execute();
    } finally {
      // Transfer the slot directly so a new call cannot overtake a woken waiter.
      const next = waiting.values().next().value;
      if (next) next();
      else active--;
    }
  }

  return run;
}
