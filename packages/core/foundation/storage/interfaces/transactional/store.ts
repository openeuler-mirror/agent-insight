/**
 * Defines the transactional store that runs registered snapshot and transaction operations, and the failure shape that reports their outcome.
 *
 * @packageDocumentation
 */
import type { OperationArgs, OperationCatalog, OperationResult } from '../operations';

/**
 * 事务存储对失败结果的统一表示。调用方还需按具体操作的幂等约定处理重试。
 *
 * @remarks
 * `code` is the discriminant. `STORAGE_WRITE_CONFLICT` reports a violated unique or exclusion constraint with `reason` `conflicting-identity`; `stale-version` is reserved for optimistic version checks and is not produced by the bundled adapters. `STORAGE_TRANSACTION_NOT_COMMITTED` reports a rolled-back transaction and `reason` says why. `STORAGE_COMMIT_UNKNOWN` reports a commit whose outcome could not be confirmed; verify the persisted state with the original operation identifier before retrying.
 * The bundled adapters throw `ApplicationError` values, so `retryable` and the error `definition` are available at run time. A rolled-back transaction is retryable unless the reason is `schema-incompatible`, `cancelled`, or `storage-error`.
 */
export type StorageTransactionFailure = Error & (
  | {
      /** Reports a write that conflicts with existing data; nothing was committed. */
      readonly code: 'STORAGE_WRITE_CONFLICT';
      /** Whether the transaction was committed; always `not-committed` unless unknown. */
      readonly outcome: 'not-committed';
      /** `conflicting-identity` when a unique or exclusion constraint was violated, or `stale-version` when an optimistic version check failed. */
      readonly reason: 'stale-version' | 'conflicting-identity';
    }
  | {
      /** Reports a transaction that was not committed. */
      readonly code: 'STORAGE_TRANSACTION_NOT_COMMITTED';
      /** Whether the transaction was committed; always `not-committed` unless unknown. */
      readonly outcome: 'not-committed';
      /** Why the transaction rolled back: `deadlock`, `serialization`, `lock-timeout`, and `timeout` come from the database, `cancelled` from the caller's signal, `unavailable` from a failed connection, `schema-incompatible` from a migration mismatch, and `storage-error` from any other statement failure. */
      readonly reason: 'deadlock' | 'serialization' | 'lock-timeout' | 'timeout' | 'unavailable'
        | 'cancelled' | 'schema-incompatible' | 'storage-error';
    }
  | {
      /** Reports a commit that was sent but whose outcome could not be confirmed. */
      readonly code: 'STORAGE_COMMIT_UNKNOWN';
      /** Whether the transaction was committed; `unknown` until the persisted state is checked. */
      readonly outcome: 'unknown';
    }
);

/**
 * 业务层入口。一个注册操作在存储宿主的一条连接内完成，不传递 SQL 或远程回调。
 *
 * @typeParam C - the operation catalog that names the registered operations
 * @remarks
 * Scope: the context must carry the identifiers required by the scope of the named operation; the operation's `parseInput` and handler then run inside one connection.
 * Caller: `packages/core/observation/adapters/transactions.ts` builds one from a registry; business modules such as `packages/core/observation/application/observation.ts` call it.
 */
export interface TransactionalStore<C extends OperationCatalog<C>> {
  /**
   * 同一次操作的所有读取观察同一份已提交快照。
   *
   * @typeParam A - the arguments tuple of one snapshot operation call
   * @param args - the operation name, the call context, and the input declared by the catalog
   * @returns the output of the registered snapshot handler
   * @throws {AppError} STORAGE_OPERATION_UNREGISTERED - no snapshot operation with this name is registered
   * @throws {AppError} STORAGE_SCOPE_INVALID - the context lacks an identifier required by the scope of the operation
   */
  read<A extends OperationArgs<C, 'snapshot'>>(...args: A): Promise<OperationResult<C, A>>;
  /**
   * 确认完整提交后才返回成功。业务保护范围和幂等约定由具体操作声明。
   * 事务失败按 StorageTransactionFailure 区分结果。提交结果未知时，
   * 先用原操作标识核对回执或持久状态，确认可以重放后再重试。
   *
   * @typeParam A - the arguments tuple of one transaction operation call
   * @param args - the operation name, the call context, and the input declared by the catalog
   * @returns the output of the registered transaction handler, returned only after the commit was confirmed
   * @throws {AppError} STORAGE_OPERATION_UNREGISTERED - no transaction operation with this name is registered
   * @throws {AppError} STORAGE_SCOPE_INVALID - the context lacks an identifier required by the scope of the operation
   * @throws {AppError} STORAGE_WRITE_CONFLICT - a statement violated a unique or exclusion constraint and the transaction rolled back
   * @throws {AppError} STORAGE_TRANSACTION_NOT_COMMITTED - the transaction rolled back; `reason` distinguishes deadlocks, serialization failures, lock timeouts, cancellation, schema mismatch, and unavailable storage
   * @throws {AppError} STORAGE_COMMIT_UNKNOWN - the commit was sent but its outcome could not be confirmed
   * @remarks
   * Idempotency: retries follow the idempotency rule of the named operation; after `STORAGE_COMMIT_UNKNOWN`, verify the persisted state with the original operation identifier first.
   * Cancellation: an abort observed during the transaction rejects with reason `cancelled`; a context that is already aborted rejects with the abort reason before any statement runs.
   * @example
   * ```ts
   * import type { TransactionalStore } from './store';
   * import type { StorageOperation } from '../operations';
   * import type { WorkspaceContext } from '../../../common/context/call-context';
   *
   * type Catalog = { 'dataset.save': StorageOperation<'transaction', 'workspace', { name: string }, { id: string }> };
   *
   * declare const store: TransactionalStore<Catalog>;
   * declare const context: WorkspaceContext;
   *
   * const saved = await store.transaction('dataset.save', context, { name: 'Cases' });
   * ```
   */
  transaction<A extends OperationArgs<C, 'transaction'>>(...args: A): Promise<OperationResult<C, A>>;
}
