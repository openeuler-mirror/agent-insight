/**
 * Defines the host-internal contract for running SQL statements inside read and write transactions, and the handler shapes that a transactional adapter registers.
 *
 * @packageDocumentation
 */
import type { RequestContext } from '../../../common/context/call-context';
import type { OperationCatalog, StorageScopes } from '../operations';

/** 存储宿主内部契约。语句由可信适配器登记并按数据库绑定参数。 */
declare const statementTypes: unique symbol;

/**
 * A SQL statement that a trusted adapter registers; the host binds its parameters and business code never passes raw SQL.
 *
 * @typeParam Kind - whether the statement reads, locks rows, or writes
 * @typeParam Params - the input from which the parameter values are derived
 * @typeParam Row - the shape of one returned row
 * @remarks
 * Create statements with `defineStatement` from `packages/core/foundation/storage/runtime/statements.ts`.
 */
export interface Statement<Kind extends 'read' | 'lock' | 'write', Params, Row> {
  /** Stable statement name, prefixed with the adapter namespace; used for diagnostics and dialect rewriting. */
  readonly name: string;
  /** Statement kind; a `write` or `lock` statement cannot run in a read session and a `read` statement cannot run through `execute`. */
  readonly kind: Kind;
  /** Phantom field that carries the parameter and row types; never present at run time. */
  readonly [statementTypes]: { readonly params: Params; readonly row: Row };
}

/**
 * Runs read statements inside one snapshot; every query of the callback observes the same committed state.
 *
 * @remarks
 * Caller: the transaction runner passes it to the `read` callback and to the `transaction` callback, where it is a `WriteSession`.
 */
export interface ReadSession {
  /**
   * Runs one read statement.
   *
   * @typeParam P - the input from which the parameter values are derived
   * @typeParam R - the shape of one returned row
   * @param statement - the registered read statement
   * @param params - the input that the statement's parameter function maps to bound values
   * @returns every row that the statement returned
   */
  query<P, R>(statement: Statement<'read', P, R>, params: NoInfer<P>): Promise<readonly R[]>;
}

/**
 * Describes the outcome of one write statement.
 *
 * @typeParam R - the shape of one returned row
 */
export interface WriteResult<R> {
  /** Number of rows that the statement inserted, updated, or deleted. */
  readonly affectedRows: number;
  /** Rows that the statement returned, for example through a `RETURNING` clause. */
  readonly rows: readonly R[];
}

/**
 * Runs read, lock, and write statements inside the open transaction of the callback.
 *
 * @remarks
 * The session is valid only inside the callback that received it; statements issued afterwards reject.
 */
export interface WriteSession extends ReadSession {
  /**
   * 同一连接上的已存在行。空结果不能保护首次创建。锁在提交或回滚时释放。
   *
   * @typeParam P - the input from which the parameter values are derived
   * @typeParam R - the shape of one returned row
   * @param statement - the registered lock statement, which selects the rows to protect
   * @param params - the input that the statement's parameter function maps to bound values
   * @param mode - `exclusive` blocks other lockers, `shared` allows other shared lockers; the PostgreSQL wire uses `FOR UPDATE` and `FOR SHARE`
   * @returns the locked rows; an empty result means that the rows do not exist yet
   */
  lockRows<P, R>(statement: Statement<'lock', P, R>, params: NoInfer<P>, mode: 'shared' | 'exclusive'): Promise<readonly R[]>;
  /**
   * Runs one write statement.
   *
   * @typeParam P - the input from which the parameter values are derived
   * @typeParam R - the shape of one returned row
   * @param statement - the registered write statement
   * @param params - the input that the statement's parameter function maps to bound values
   * @returns the number of affected rows and the rows that the statement returned
   */
  execute<P, R>(statement: Statement<'write', P, R>, params: NoInfer<P>): Promise<WriteResult<R>>;
  /**
   * 整批在当前事务内执行。任一条失败时，该事务不能提交部分写入。
   *
   * @typeParam P - the input from which the parameter values are derived
   * @typeParam R - the shape of one returned row
   * @param statement - the registered write statement
   * @param params - one input per execution
   * @returns the rows of all executions and the total number of affected rows
   */
  executeMany<P, R>(statement: Statement<'write', P, R>, params: readonly NoInfer<P>[]): Promise<WriteResult<R>>;
}

/**
 * 仅用于拥有数据库连接的宿主。事务回调不得跨 RPC、返回会话或触发不可回滚的外部动作。
 *
 * @typeParam C - the call context that the host passes to every operation
 * @remarks
 * Caller: hosts that own a database connection, for example `apps/server/src/bootstrap/http.ts` and `apps/server/src/bootstrap/diagnosis-copilot.ts` through `registerTransactions`.
 * Errors thrown by the callback propagate unchanged; failures of the database itself reject with a `StorageTransactionFailure`.
 */
export interface TransactionRunner<C extends RequestContext> {
  /**
   * 回调内的查询共享一个只读快照。
   *
   * @typeParam T - the value that the callback returns
   * @param context - call context; an abort signal stops the statement that observes it
   * @param work - the callback that reads through the session
   * @returns the value that the callback returned
   */
  read<T>(context: C, work: (session: ReadSession) => Promise<T>): Promise<T>;
  /**
   * 写入前取得同一数据库各实例共享的迁移保护，在保护内复核 schema 版本，持有至提交或回滚。
   * PostgreSQL/openGauss 的普通写入共享同一迁移保护，业务冲突在对应记录上处理。
   * SQLite 由宿主保留单写行为。提交结果不明时遵循 TransactionalStore 的失败约定。
   *
   * @typeParam T - the value that the callback returns
   * @param context - call context; an abort signal observed during the transaction rolls it back
   * @param work - the callback that reads, locks, and writes through the session
   * @returns the value that the callback returned, after the commit was confirmed
   * @throws {StorageTransactionFailure} STORAGE_WRITE_CONFLICT - a statement violated a unique or exclusion constraint and the transaction rolled back
   * @throws {StorageTransactionFailure} STORAGE_TRANSACTION_NOT_COMMITTED - the transaction rolled back; `reason` distinguishes deadlocks, serialization failures, lock timeouts, cancellation, schema mismatch, and unavailable storage
   * @throws {StorageTransactionFailure} STORAGE_COMMIT_UNKNOWN - the commit was sent but its outcome could not be confirmed
   * @remarks
   * Schema: the PostgreSQL and openGauss runner verifies the migration history under a shared migration lock before writing; a mismatch rejects with reason `schema-incompatible`.
   * Cancellation: an abort observed during the transaction rejects with reason `cancelled`.
   * @example
   * ```ts
   * import type { TransactionRunner } from './session';
   * import type { WorkspaceContext } from '../../../common/context/call-context';
   * import { defineStatement } from '../../runtime/statements';
   *
   * declare const runner: TransactionRunner<WorkspaceContext>;
   * declare const context: WorkspaceContext;
   *
   * const count = defineStatement<'read', Record<string, never>, { n: number }>('read', 'example.count', 'SELECT count(*) AS n FROM example', () => []);
   * const [{ n }] = await runner.read(context, async session => session.query(count, {}));
   * ```
   */
  transaction<T>(context: C, work: (session: WriteSession) => Promise<T>): Promise<T>;
}

/**
 * Handler of a snapshot operation; it reads through the session and returns the output.
 *
 * @typeParam Context - the call context required by the scope of the operation
 * @typeParam Input - the parsed input of the operation
 * @typeParam Output - the result of the operation
 */
export interface SnapshotHandler<Context extends RequestContext, Input, Output> {
  /**
   * Reads the output inside one snapshot.
   *
   * @param context - the call context of the operation
   * @param session - the read session of the snapshot
   * @param input - the parsed input of the operation
   * @returns the output of the operation
   */
  readonly run: (context: Context, session: ReadSession, input: Input) => Promise<Output>;
}

/**
 * Maps every snapshot operation of the catalog to its handler.
 *
 * @typeParam C - the operation catalog that names the registered operations
 */
export type SnapshotHandlers<C extends OperationCatalog<C>> = {
  readonly [K in keyof C as C[K]['kind'] extends 'snapshot' ? K : never]:
    SnapshotHandler<StorageScopes[C[K]['scope']], C[K]['input'], C[K]['output']>;
};

/**
 * 每个写入口在宿主登记自己的保护依据，便于审查同一对象的其他写者。
 */
export interface WriteGuard {
  /** Name of the table that holds the protected rows. */
  readonly resource: string;
  /** Column names whose values identify the protected rows. */
  readonly keyFields: readonly [string, ...string[]];
  /** `unique-key` relies on a unique constraint, `conditional-write` on a predicate in the statement, and `row-lock` on locking the rows first. */
  readonly strategy: 'unique-key' | 'conditional-write' | 'row-lock';
}

/**
 * Handler of a transaction operation; it declares how it protects concurrent writers and performs the write in one transaction.
 *
 * @typeParam Context - the call context required by the scope of the operation
 * @typeParam Input - the parsed input of the operation
 * @typeParam Output - the result of the operation
 */
export interface TransactionHandler<Context extends RequestContext, Input, Output> {
  /** 同一规则的写者使用一致的保护键和加锁顺序。 */
  readonly guards: readonly [WriteGuard, ...WriteGuard[]];
  /**
   * 在同一事务内复核写入权限。
   *
   * @param context - the call context of the operation
   * @param session - the write session of the open transaction
   * @param input - the parsed input of the operation
   * @returns the output of the operation
   */
  run(context: Context, session: WriteSession, input: Input): Promise<Output>;
}

/**
 * 进程内适配时，每个已登记写操作必须提供对应范围、输入和结果的处理器。
 *
 * @typeParam C - the operation catalog that names the registered operations
 */
export type TransactionHandlers<C extends OperationCatalog<C>> = {
  readonly [K in keyof C as C[K]['kind'] extends 'transaction' ? K : never]:
    TransactionHandler<StorageScopes[C[K]['scope']], C[K]['input'], C[K]['output']>;
};
