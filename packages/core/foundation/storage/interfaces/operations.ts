/**
 * Defines how business modules name storage operations, declare the identity scope that each one requires, and derive typed arguments and results.
 *
 * @packageDocumentation
 */
import type { CallContext, RequestContext, WorkspaceContext } from '../../common/context/call-context';

/**
 * 绑定到已验证的身份。适配器按操作重新检查授权，禁止从 HTTP body 构造。
 *
 * @remarks
 * `principal` is the narrowest scope and `workspace` the widest. The host rejects a call whose context lacks the identifiers of the declared scope with `STORAGE_SCOPE_INVALID`.
 */
export interface StorageScopes {
  /** Request-scoped identity; carries `principalId` and `requestId` and may carry an abort signal. */
  readonly principal: RequestContext;
  /** Project-scoped identity; additionally carries `projectId`. */
  readonly project: CallContext;
  /** Workspace-scoped identity; additionally carries `workspaceId`. */
  readonly workspace: WorkspaceContext;
}

/**
 * Kinds of storage operations; the kind selects the store method and the guarantees that the host provides.
 *
 * @remarks
 * `snapshot` and `transaction` run through `TransactionalStore`; `snapshot` reads one committed snapshot and `transaction` writes atomically. `analytical-query`, `analytical-append`, and `analytical-delete` run through `AnalyticalStore`.
 */
export type StorageOperationKind = 'snapshot' | 'transaction' | 'analytical-query' | 'analytical-append' | 'analytical-delete';

/**
 * 类型目录由调用模块提供。宿主把固定操作名绑定到参数校验、授权和对应后端操作。
 *
 * @typeParam Kind - the kind of the operation
 * @typeParam Scope - the identity scope that callers must pass
 * @typeParam Input - the input that the host parses before the handler runs
 * @typeParam Output - the result that the handler returns
 */
export interface StorageOperation<Kind extends StorageOperationKind, Scope extends keyof StorageScopes, Input, Output> {
  /** Operation kind; decides which store method runs the operation. */
  readonly kind: Kind;
  /** Identity scope of the operation; the host checks the context against it before the handler runs. */
  readonly scope: Scope;
  /** Operation input; the host parses it with the registered `parseInput` before the handler runs. */
  readonly input: Input;
  /** Result that the handler returns to the caller. */
  readonly output: Output;
}

/**
 * Maps stable operation names to their declarations; modules pass it as `C` to the store and registry types.
 *
 * @typeParam C - the module's own object type that declares every operation
 */
export type OperationCatalog<C> = {
  readonly [K in keyof C]: StorageOperation<StorageOperationKind, keyof StorageScopes, unknown, unknown>;
};

type OperationNames<C, Kind> = Extract<{
  [K in keyof C]: C[K] extends { readonly kind: Kind } ? K : never
}[keyof C], string>;

/**
 * 每一组参数由同一个操作名决定，操作名为联合类型时也不能混搭输入和身份。
 *
 * @typeParam C - the operation catalog that names the registered operations
 * @typeParam Kind - the kind of the operations whose arguments are described
 */
export type OperationArgs<C extends OperationCatalog<C>, Kind extends StorageOperationKind> = {
  [K in OperationNames<C, Kind>]: [
    /** Name of the operation; selects the catalog entry. */
    operation: K,
    /** Call context that carries the identifiers required by the declared scope. */
    context: StorageScopes[C[K]['scope']],
    /** Input of the operation; the host parses it before the handler runs. */
    input: C[K]['input'],
  ]
}[OperationNames<C, Kind>];

/**
 * Extracts the output type of an operation from its arguments tuple.
 *
 * @typeParam C - the operation catalog that names the registered operations
 * @typeParam Args - the arguments tuple of one operation call
 */
export type OperationResult<C, Args> = Args extends readonly [infer K extends keyof C, ...unknown[]]
  ? C[K] extends { readonly output: infer Output } ? Output : never
  : never;
