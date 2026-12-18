import { setImmediate as nextTurn } from 'node:timers/promises';

export function createWorkTrigger(scan: () => Promise<void>, onError: (error: unknown) => void) {
  let pending = false;
  let closed = false;
  let active: Promise<void> | undefined;

  async function run() {
    await nextTurn();
    try {
      while (pending && !closed) {
        pending = false;
        try {
          await scan();
        } catch (error) {
          if (!closed) onError(error);
        }
      }
    } finally {
      active = undefined;
    }
  }

  return {
    wake() {
      if (closed) return;
      pending = true;
      active ??= run();
    },
    async close() {
      closed = true;
      await active;
    },
  };
}

// Keep one claim in flight per queue. Once its lease is held, the next slot
// can claim another job without waiting for execution or scoring to finish.
export function createConcurrentWorkTrigger(
  limit: number, workOnce: (onClaimed: () => void) => Promise<boolean>, onError: (error: unknown) => void,
) {
  const active = new Set<Promise<boolean | void>>();
  const dispatcher = createWorkTrigger(async () => {
    if (active.size >= limit) return;
    // Release the dispatcher at claim time, but keep the slot until completion.
    await new Promise<void>(release => {
      let claimed = false;
      const job = workOnce(() => {
        claimed = true;
        release();
        dispatcher.wake();
      }).catch(onError).finally(() => {
        active.delete(job);
        if (claimed) dispatcher.wake();
        else release();
      });
      active.add(job);
    });
  }, onError);

  return {
    wake: dispatcher.wake,
    async close() {
      await dispatcher.close();
      await Promise.all(active);
    },
  };
}
