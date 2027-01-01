/**
 * Defines the registry that binds every catalog entry to its scope, input parser, and handler at assembly time.
 *
 * @packageDocumentation
 */
import type { AnalyticalHandlers } from './analytical/store';
import type { OperationCatalog, StorageOperationKind } from './operations';
import type { SnapshotHandlers, TransactionHandlers } from './transactional/session';

type OperationHandlers<C extends OperationCatalog<C>> =
  SnapshotHandlers<C> & TransactionHandlers<C> & AnalyticalHandlers<C>;

/**
 * 宿主以操作名查找登记项，校验输入和可信身份范围，再调用对应处理器。
 *
 * @typeParam C - the operation catalog that names the registered operations
 * @typeParam Kind - the kinds of operations to include; defaults to every kind
 * @remarks
 * A call whose operation is missing from the registry, or whose kind differs from the one used to call, rejects with `STORAGE_OPERATION_UNREGISTERED`. A context that lacks the identifiers of the declared scope rejects with `STORAGE_SCOPE_INVALID`.
 * Caller: `packages/core/observation/adapters/transactions.ts`, `packages/core/observation/adapters/clickhouse-projection.ts`, `packages/core/evaluation/adapters/dataset-transactions.ts`.
 */
export type StorageOperationRegistry<C extends OperationCatalog<C>, Kind extends StorageOperationKind = StorageOperationKind> = {
  readonly [K in keyof C as C[K]['kind'] extends Kind ? K : never]: {
    /** Kind declared by the catalog entry; a call through another kind is rejected. */
    readonly kind: C[K]['kind'];
    /** Scope declared by the catalog entry; the host checks the context against it before parsing the input. */
    readonly scope: C[K]['scope'];
    /** Parses and validates the raw input; the handler only receives the return value. */
    readonly parseInput: (input: unknown) => C[K]['input'];
    /** Handler of the operation; a snapshot, transaction, or analytical handler depending on `kind`. */
    readonly handler: OperationHandlers<C>[K & keyof OperationHandlers<C>];
  };
};
