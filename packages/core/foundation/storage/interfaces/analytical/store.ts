/**
 * Defines the analytical store that runs query, append, and delete operations on the analytical database, the client that adapters use to reach it, and the guarantees that each operation declares.
 *
 * @packageDocumentation
 */
import type { OperationArgs, OperationCatalog, OperationResult, StorageScopes } from '../operations';

/**
 * A small table that is sent together with a query and joined inside the analytical database.
 */
export interface AnalyticalExternalTable {
  /** Column definitions in the structure format of the backend, for example `id UInt64, name String`. */
  readonly structure: string;
  /** Rows of the table, sent as JSON lines. */
  readonly rows: readonly object[];
}

/**
 * Sends one SQL statement to the analytical database; the bundled implementation talks to ClickHouse over HTTP.
 *
 * @remarks
 * Caller: `packages/core/observation/adapters/clickhouse-projection.ts`, `packages/core/observation/adapters/clickhouse-browser-index.ts`, `packages/core/observation/adapters/clickhouse-trace-summaries.ts`, `packages/core/observation/adapters/trace-visibility-projection.ts`, `packages/core/observation/adapters/trace-deletion-records.ts`.
 * Timeout: the bundled client aborts a request after 10 seconds by default.
 */
export interface AnalyticalQueryClient {
  /**
   * Executes one statement and returns the raw response.
   *
   * @param sql - the statement; with `rows` the rows follow it in the request body, and with `external` the statement travels as a query parameter
   * @param parameters - query parameters, each sent as a `param_<name>` query parameter of the backend
   * @param rows - rows to insert, appended after the statement as JSON lines
   * @param external - external tables by name; cannot be combined with `rows`
   * @returns the response body as text; the caller parses the format that the statement requested
   * @example
   * ```ts
   * import type { AnalyticalQueryClient } from './store';
   *
   * declare const client: AnalyticalQueryClient;
   *
   * const lines = await client.execute('SELECT count() AS n FROM events WHERE project = {project:String} FORMAT JSONEachRow', { project: 'default' });
   * ```
   */
  execute(sql: string, parameters?: Record<string, string>, rows?: readonly unknown[],
    external?: Readonly<Record<string, AnalyticalExternalTable>>): Promise<string>;
}

/**
 * Declares the consistency that a query operation provides.
 *
 * @remarks
 * `consistency` is the discriminant: `latest` reads the currently published data, and `stable` lets later reads reuse the same published revision through `binding`.
 */
export type AnalyticalQueryContract =
  | { readonly consistency: 'latest' }
  | {
      /** Reads the currently published data. */
      readonly consistency: 'stable';
      /** 后续读使用同一授权范围、筛选、排序和已发布版本。版本失效时显式返回错误。 */
      readonly binding: 'revision' | 'cursor';
    };

/**
 * Identifies one logical append so that a retry is recognized as a replay.
 */
export interface AnalyticalReplayIdentity {
  /** Stable key of the appended logical record within its authorization scope. */
  readonly key: string;
  /** Version of the record; a retry with the same key and version but a different digest is a conflict. */
  readonly revision?: string;
  /** Digest of the appended content. */
  readonly digest: string;
}

/**
 * Declares how an append operation identifies replays and when appended data becomes visible.
 *
 * @typeParam Input - the parsed input of the operation
 */
export interface AnalyticalAppendContract<Input> {
  /**
   * 同一授权范围、键、版本和摘要的重试只产生一份逻辑数据。同键同版本改内容返回冲突。
   *
   * @param input - the parsed input of the append
   * @returns the identity that later retries must reproduce to be treated as a replay
   */
  readonly identifyReplay: (input: Input) => AnalyticalReplayIdentity;
  /** 允许查询的条件。显式发布的操作在外部完成标记确认后才可查询。 */
  readonly publication: 'at-append' | 'explicit';
}

/**
 * Declares when a delete operation reports completion.
 */
export type AnalyticalDeleteContract =
  /** 受理后可用操作约定的标识查询删除进度。 */
  | { readonly completion: 'accepted' }
  /** 后端确认在约定范围内生效后返回，可重放且旧版本的迟到写回不会恢复已删除对象。 */
  | { readonly completion: 'confirmed' };

type AnalyticalOperationKind = 'analytical-query' | 'analytical-append' | 'analytical-delete';

type AnalyticalContract<Kind, Input> =
  Kind extends 'analytical-query' ? AnalyticalQueryContract :
    Kind extends 'analytical-append' ? AnalyticalAppendContract<Input> :
      Kind extends 'analytical-delete' ? AnalyticalDeleteContract : never;

/**
 * 按已登记的分析操作名绑定处理器和读写保证。
 *
 * @typeParam C - the operation catalog that names the registered operations
 */
export type AnalyticalHandlers<C extends OperationCatalog<C>> = {
  readonly [K in keyof C as C[K]['kind'] extends AnalyticalOperationKind ? K : never]: {
    /** Consistency, replay, or completion guarantee that the handler provides. */
    readonly contract: AnalyticalContract<C[K]['kind'], C[K]['input']>;
    /** Runs the operation; receives the context required by the declared scope and the parsed input. */
    readonly run: (context: StorageScopes[C[K]['scope']], input: C[K]['input']) => Promise<C[K]['output']>;
  };
};

/**
 * Runs the registered analytical operations against the analytical database.
 *
 * @typeParam C - the operation catalog that names the registered operations
 * @remarks
 * Scope: the context must carry the identifiers required by the scope of the named operation; the operation's `parseInput` and handler then run with the context and the parsed input.
 * Caller: `packages/core/observation/application/observation.ts`; the store is created by `createAnalyticalStore` in `packages/core/foundation/storage/runtime/operation-host.ts`.
 */
export interface AnalyticalStore<C extends OperationCatalog<C>> {
  /**
   * 按登记的可见性与一致性规则读取。查询操作声明筛选、排序、分页或聚合。
   *
   * @typeParam A - the arguments tuple of one query operation call
   * @param args - the operation name, the call context, and the input declared by the catalog
   * @returns the output of the registered query handler
   * @throws {AppError} STORAGE_OPERATION_UNREGISTERED - no query operation with this name is registered
   * @throws {AppError} STORAGE_SCOPE_INVALID - the context lacks an identifier required by the scope of the operation
   * @example
   * ```ts
   * import type { AnalyticalStore } from './store';
   * import type { StorageOperation } from '../operations';
   * import type { WorkspaceContext } from '../../../common/context/call-context';
   *
   * type Catalog = { 'trace.page': StorageOperation<'analytical-query', 'workspace', { limit: number }, { id: string }[]> };
   *
   * declare const store: AnalyticalStore<Catalog>;
   * declare const context: WorkspaceContext;
   *
   * const page = await store.query('trace.page', context, { limit: 50 });
   * ```
   */
  query<A extends OperationArgs<C, 'analytical-query'>>(...args: A): Promise<OperationResult<C, A>>;
  /**
   * 整批持久化后返回成功。分块中断时用原标识重放，完整前不能发布。
   *
   * @typeParam A - the arguments tuple of one append operation call
   * @param args - the operation name, the call context, and the input declared by the catalog
   * @returns the output of the registered append handler
   * @throws {AppError} STORAGE_OPERATION_UNREGISTERED - no append operation with this name is registered
   * @throws {AppError} STORAGE_SCOPE_INVALID - the context lacks an identifier required by the scope of the operation
   * @remarks
   * Idempotency: a retry that reproduces the identity from the operation's `identifyReplay` produces no second logical copy.
   */
  append<A extends OperationArgs<C, 'analytical-append'>>(...args: A): Promise<OperationResult<C, A>>;
  /**
   * 在已授权的范围内按登记规则返回受理或生效结果。
   *
   * @typeParam A - the arguments tuple of one delete operation call
   * @param args - the operation name, the call context, and the input declared by the catalog
   * @returns the output of the registered delete handler, reporting acceptance or confirmation as the contract declares
   * @throws {AppError} STORAGE_OPERATION_UNREGISTERED - no delete operation with this name is registered
   * @throws {AppError} STORAGE_SCOPE_INVALID - the context lacks an identifier required by the scope of the operation
   */
  remove<A extends OperationArgs<C, 'analytical-delete'>>(...args: A): Promise<OperationResult<C, A>>;
}
