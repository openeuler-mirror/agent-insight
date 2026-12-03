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
