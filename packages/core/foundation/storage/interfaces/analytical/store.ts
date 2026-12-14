import type { OperationArgs, OperationCatalog, OperationResult, StorageScopes } from '../operations';

export interface AnalyticalExternalTable {
  readonly structure: string;
  readonly rows: readonly object[];
}

export interface AnalyticalQueryClient {
  execute(sql: string, parameters?: Record<string, string>, rows?: readonly unknown[],
    external?: Readonly<Record<string, AnalyticalExternalTable>>): Promise<string>;
}

export type AnalyticalQueryContract =
  | { readonly consistency: 'latest' }
  | {
      readonly consistency: 'stable';
      /** 后续读使用同一授权范围、筛选、排序和已发布版本。版本失效时显式返回错误。 */
      readonly binding: 'revision' | 'cursor';
    };

export interface AnalyticalReplayIdentity {
  readonly key: string;
  readonly revision?: string;
  readonly digest: string;
}

export interface AnalyticalAppendContract<Input> {
  /** 同一授权范围、键、版本和摘要的重试只产生一份逻辑数据。同键同版本改内容返回冲突。 */
  readonly identifyReplay: (input: Input) => AnalyticalReplayIdentity;
  /** 允许查询的条件。显式发布的操作在外部完成标记确认后才可查询。 */
  readonly publication: 'at-append' | 'explicit';
}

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

/** 按已登记的分析操作名绑定处理器和读写保证。 */
export type AnalyticalHandlers<C extends OperationCatalog<C>> = {
  readonly [K in keyof C as C[K]['kind'] extends AnalyticalOperationKind ? K : never]: {
    readonly contract: AnalyticalContract<C[K]['kind'], C[K]['input']>;
    readonly run: (context: StorageScopes[C[K]['scope']], input: C[K]['input']) => Promise<C[K]['output']>;
  };
};

export interface AnalyticalStore<C extends OperationCatalog<C>> {
  /** 按登记的可见性与一致性规则读取。查询操作声明筛选、排序、分页或聚合。 */
  query<A extends OperationArgs<C, 'analytical-query'>>(...args: A): Promise<OperationResult<C, A>>;
  /** 整批持久化后返回成功。分块中断时用原标识重放，完整前不能发布。 */
  append<A extends OperationArgs<C, 'analytical-append'>>(...args: A): Promise<OperationResult<C, A>>;
  /** 在已授权的范围内按登记规则返回受理或生效结果。 */
  remove<A extends OperationArgs<C, 'analytical-delete'>>(...args: A): Promise<OperationResult<C, A>>;
}
