/** Keep a claimed operation alive while its external process is running. */
export async function runWithHarborLease<T>(leaseMs: number, parent: AbortSignal | undefined,
  renew: () => Promise<boolean>, operation: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const ownership = new AbortController();
  const signal = parent ? AbortSignal.any([parent, ownership.signal]) : ownership.signal;
  let renewal: Promise<void> | undefined;
  const timer = setInterval(() => {
    if (renewal || signal.aborted) return;
    renewal = renew().then(active => { if (!active) ownership.abort(); }, error => ownership.abort(error))
      .finally(() => { renewal = undefined; });
  }, Math.max(1, Math.floor(leaseMs / 3))).unref();
  try {
    signal.throwIfAborted();
    return await operation(signal);
  } finally {
    clearInterval(timer);
    await renewal;
  }
}
