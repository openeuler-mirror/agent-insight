import type { AnalyticalHandlers } from './analytical/store';
import type { OperationCatalog, StorageOperationKind } from './operations';
import type { SnapshotHandlers, TransactionHandlers } from './transactional/session';

type OperationHandlers<C extends OperationCatalog<C>> =
  SnapshotHandlers<C> & TransactionHandlers<C> & AnalyticalHandlers<C>;

/** 宿主以操作名查找登记项，校验输入和可信身份范围，再调用对应处理器。 */
export type StorageOperationRegistry<C extends OperationCatalog<C>, Kind extends StorageOperationKind = StorageOperationKind> = {
  readonly [K in keyof C as C[K]['kind'] extends Kind ? K : never]: {
    readonly kind: C[K]['kind'];
    readonly scope: C[K]['scope'];
    readonly parseInput: (input: unknown) => C[K]['input'];
    readonly handler: OperationHandlers<C>[K & keyof OperationHandlers<C>];
  };
};
