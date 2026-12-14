import type { OperationArgs, OperationCatalog, OperationResult } from '../operations';

/** 事务存储对失败结果的统一表示。调用方还需按具体操作的幂等约定处理重试。 */
export type StorageTransactionFailure = Error & (
  | {
      readonly code: 'STORAGE_WRITE_CONFLICT';
      readonly outcome: 'not-committed';
      readonly reason: 'stale-version' | 'conflicting-identity';
    }
  | {
      readonly code: 'STORAGE_TRANSACTION_NOT_COMMITTED';
      readonly outcome: 'not-committed';
      readonly reason: 'deadlock' | 'serialization' | 'lock-timeout' | 'timeout' | 'unavailable'
        | 'cancelled' | 'schema-incompatible' | 'storage-error';
    }
  | {
      readonly code: 'STORAGE_COMMIT_UNKNOWN';
      readonly outcome: 'unknown';
    }
);

/** 业务层入口。一个注册操作在存储宿主的一条连接内完成，不传递 SQL 或远程回调。 */
export interface TransactionalStore<C extends OperationCatalog<C>> {
  /** 同一次操作的所有读取观察同一份已提交快照。 */
  read<A extends OperationArgs<C, 'snapshot'>>(...args: A): Promise<OperationResult<C, A>>;
  /**
   * 确认完整提交后才返回成功。业务保护范围和幂等约定由具体操作声明。
   * 事务失败按 StorageTransactionFailure 区分结果。提交结果未知时，
   * 先用原操作标识核对回执或持久状态，确认可以重放后再重试。
   */
  transaction<A extends OperationArgs<C, 'transaction'>>(...args: A): Promise<OperationResult<C, A>>;
}
