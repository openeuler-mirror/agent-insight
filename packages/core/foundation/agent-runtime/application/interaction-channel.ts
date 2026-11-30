export function interactionChannel<T>() {
  const queued: T[] = [];
  let done = false;
  let wake: (() => void) | undefined;
  return {
    emit(value: T) {
      if (done) return;
      queued.push(value);
      wake?.();
    },
    close() { done = true; wake?.(); },
    async *[Symbol.asyncIterator]() {
      while (!done || queued.length) {
        if (queued.length) yield queued.shift()!;
        else await new Promise<void>(resolve => { wake = resolve; });
        wake = undefined;
      }
    },
  };
}
