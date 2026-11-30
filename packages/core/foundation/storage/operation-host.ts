import { ApplicationError } from '../common/errors/runtime';
import type { RequestContext } from '../common/context/call-context';
import type { TransactionalStore } from './storage-interfaces/transactional';
import type { ReadSession, TransactionRunner, WriteSession } from './storage-interfaces/transaction-session';
import type { AnalyticalStore } from './storage-interfaces/analytical';
import type { StorageOperationRegistry } from './storage-interfaces/operation-registry';
import type { OperationArgs, OperationCatalog, OperationResult, StorageScopes } from './storage-interfaces/operations';

type AnalyticalKind = 'analytical-query' | 'analytical-append' | 'analytical-delete';
type Scope = keyof StorageScopes;
type Context = StorageScopes[Scope];
type TransactionalKind = 'snapshot' | 'transaction';
type TransactionalKeys<C> = { [K in keyof C]: C[K] extends { readonly kind: TransactionalKind } ? K : never }[keyof C];
type ScopedOperation = {
  readonly scope: Scope;
  readonly kind: TransactionalKind | AnalyticalKind;
};
type RegisteredAnalysis = ScopedOperation & {
  readonly parseInput: (value: unknown) => unknown;
  readonly handler: { run(context: Context, input: unknown): Promise<unknown> };
};
type RegisteredTransaction<C extends RequestContext> = ScopedOperation & {
  readonly parseInput: (value: unknown) => unknown;
  readonly handler: { run(context: C, session: ReadSession | WriteSession, input: unknown): Promise<unknown> };
};

function checkContext(context: Context, scope: Scope) {
  if (!context || typeof context !== 'object' || !validKey(context.principalId) || !validKey(context.requestId) ||
    (scope !== 'principal' && (!('projectId' in context) || !validKey(context.projectId))) ||
    (scope === 'workspace' && (!('workspaceId' in context) || !validKey(context.workspaceId)))) {
    throw new ApplicationError({ code: 'STORAGE_SCOPE_INVALID', category: 'forbidden',
      safeMessage: '存储操作缺少已验证的身份范围。', retryable: false });
  }
  context.signal?.throwIfAborted();
}

function validKey(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0;
}

function resolveOperation<T extends ScopedOperation>(registry: Readonly<Record<string, T>>, operation: string,
  kind: ScopedOperation['kind'], context: RequestContext): T {
  const entry = Object.hasOwn(registry, operation) ? registry[operation] : undefined;
  if (entry?.kind !== kind) {
    throw new ApplicationError({ code: 'STORAGE_OPERATION_UNREGISTERED', category: 'internal',
      safeMessage: '存储未配置此操作。', retryable: false });
  }
  checkContext(context, entry.scope);
  return entry;
}

type TransactionContext<C extends OperationCatalog<C>> = StorageScopes[C[TransactionalKeys<C>]['scope']];

export function createTransactionalStore<C extends OperationCatalog<C>>(
  runner: TransactionRunner<TransactionContext<C>>,
  registry: StorageOperationRegistry<C, TransactionalKind>,
  authorize?: (context: TransactionContext<C>) => void,
): TransactionalStore<C> {
  const registered = registry as unknown as Readonly<Record<string, RegisteredTransaction<TransactionContext<C>>>>;
  async function execute<K extends TransactionalKind, A extends OperationArgs<C, K>>(kind: K, args: A): Promise<OperationResult<C, A>> {
    const [name, scope, input] = args;
    const context = scope as TransactionContext<C>;
    const entry = resolveOperation(registered, name, kind, context);
    authorize?.(context);
    const data = entry.parseInput(input);
    const run = (session: ReadSession | WriteSession) => entry.handler.run(context, session, data);
    const value = kind === 'snapshot' ? await runner.read(context, run) : await runner.transaction(context, run);
    return value as OperationResult<C, A>;
  }
  return {
    read: (...args) => execute('snapshot', args),
    transaction: (...args) => execute('transaction', args),
  };
}

type BoundOperation<C extends RequestContext> = ScopedOperation & { run(context: C, input: readonly unknown[]): Promise<unknown> };

function bindOperations<C extends RequestContext>(scope: Scope, namespace: string) {
  const operations: Record<string, BoundOperation<C>> = Object.create(null);
  return function add<Args extends unknown[], Output>(
    kind: ScopedOperation['kind'], action: string, run: (context: C, ...args: Args) => Promise<Output>,
  ) {
    const name = namespace + '.' + action;
    if (Object.hasOwn(operations, name)) throw new Error('Storage operation is already registered: ' + name);
    operations[name] = { kind, scope, run: (context, input) => run(context, ...input as Args) };
    return async (context: C, ...input: Args): Promise<Output> => {
      const entry = resolveOperation(operations, name, kind, context);
      return await entry.run(context, input) as Output;
    };
  };
}

/** Bind existing typed adapters at assembly. SQL callbacks stay inside the registered handler. */
export function registerTransactions<C extends RequestContext>(runner: TransactionRunner<C>, scope: Scope, namespace: string) {
  const add = bindOperations<C>(scope, namespace);
  return {
    snapshot<Args extends unknown[], Output>(action: string, run: (session: ReadSession, context: C, ...args: Args) => Promise<Output>) {
      return add<Args, Output>('snapshot', action, (context, ...args) => runner.read(context, session => run(session, context, ...args)));
    },
    transaction<Args extends unknown[], Output>(action: string, run: (session: WriteSession, context: C, ...args: Args) => Promise<Output>) {
      return add<Args, Output>('transaction', action, (context, ...args) => runner.transaction(context, session => run(session, context, ...args)));
    },
  };
}

export function registerAnalyticalOperations<S extends Scope>(scope: S, namespace: string) {
  const add = bindOperations<StorageScopes[S]>(scope, namespace);
  const bind = (kind: AnalyticalKind) => <Args extends unknown[], Output>(
    action: string, run: (context: StorageScopes[S], ...args: Args) => Promise<Output>,
  ) => add<Args, Output>(kind, action, run);
  return {
    query: bind('analytical-query'),
    append: bind('analytical-append'),
    remove: bind('analytical-delete'),
  };
}

export function createAnalyticalStore<C extends OperationCatalog<C>>(
  registry: StorageOperationRegistry<C, AnalyticalKind>,
  authorize: (context: Context) => void,
): AnalyticalStore<C> {
  const registered = registry as unknown as Readonly<Record<string, RegisteredAnalysis>>;
  async function execute<K extends AnalyticalKind, A extends OperationArgs<C, K>>(kind: K, args: A): Promise<OperationResult<C, A>> {
    const [operation, context, input] = args;
    const entry = resolveOperation(registered, operation, kind, context);
    authorize(context);
    return await entry.handler.run(context, entry.parseInput(input)) as OperationResult<C, A>;
  }
  return {
    query: (...args) => execute('analytical-query', args),
    append: (...args) => execute('analytical-append', args),
    remove: (...args) => execute('analytical-delete', args),
  };
}
