const components = ['transactional', 'analytical', 'artifacts', 'cache'] as const;
type StorageComponent = typeof components[number];
type Slots = Record<StorageComponent, unknown>;

export interface StorageRuntimeAdapter<T> {
  readonly store: T;
  close?(): Promise<void>;
}

type Registry<Stores extends Slots, Config extends Slots> = {
  readonly [K in StorageComponent]: Readonly<Record<string, (config: Config[K]) => StorageRuntimeAdapter<Stores[K]>>>;
};

type Selection<Config extends Slots> = {
  readonly [K in StorageComponent]: { readonly adapter: string; readonly config: Config[K] };
};

export function createStorageRuntime<Stores extends Slots, Config extends Slots>(
  registry: Registry<Stores, Config>, selection: Selection<Config>,
): Stores & { close(): Promise<void> } {
  for (const component of components) {
    const adapter = selection[component].adapter;
    if (!Object.hasOwn(registry[component], adapter)) throw new Error('Unsupported ' + component + ' adapter');
  }
  const opened: StorageRuntimeAdapter<unknown>[] = [];
  let closing: Promise<void> | undefined;
  const close = () => closing ??= Promise.allSettled(opened.map(adapter => Promise.resolve().then(() => adapter.close?.())))
    .then(results => {
      const failures = results.flatMap(result => result.status === 'rejected' ? [result.reason] : []);
      if (failures.length) throw new AggregateError(failures, 'Storage shutdown failed');
    });
  function open<K extends StorageComponent>(component: K): Stores[K] {
    const { adapter, config } = selection[component];
    const instance = registry[component][adapter](config);
    opened.push(instance);
    return instance.store;
  }
  try {
    const stores = { transactional: open('transactional'), analytical: open('analytical'), artifacts: open('artifacts'), cache: open('cache') };
    return Object.assign(stores as unknown as Stores, { close });
  } catch (error) {
    void close().catch(() => undefined);
    throw error;
  }
}
