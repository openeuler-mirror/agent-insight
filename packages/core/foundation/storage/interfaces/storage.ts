import type { AnalyticalStore } from './analytical/store';
import type { ArtifactStore } from './artifacts/store';
import type { CacheStore } from './cache/store';
import type { StorageMaintenance } from './maintenance';
import type { OperationCatalog } from './operations';
import type { TransactionalStore } from './transactional/store';

export type { AnalyticalStore, ArtifactStore, CacheStore, StorageMaintenance, TransactionalStore };
export type { StorageOperationRegistry } from './operation-registry';
export type { StorageTransactionFailure } from './transactional/store';
export type { StorageOperation, StorageScopes } from './operations';

export interface Storage<C extends OperationCatalog<C>> {
  readonly transactional: TransactionalStore<C>;
  readonly analytical: AnalyticalStore<C>;
  readonly artifacts: ArtifactStore;
  readonly cache: CacheStore;
}

/** 配置由 bootstrap 注入。连接和驱动的生命周期归宿主。 */
export interface StorageProvider<C extends OperationCatalog<C>, Config> {
  createStorage(config: Config): Promise<Storage<C>>;
  close(): Promise<void>;
}

/** 一个适配器只装配自己的存储组件。宿主管理生命周期并关闭已经装配的组件。 */
export interface StorageAdapterProvider<Store, Config> {
  createStore(config: Config): Promise<Store>;
  close(): Promise<void>;
}

export interface DatabaseStorageAdapterProvider<Store, Config> extends StorageAdapterProvider<Store, Config> {
  /** 使用与该数据存储一致的后端和迁移协调范围，独立注入部署进程。 */
  createMaintenance(config: Config): Promise<StorageMaintenance>;
}

/** 宿主选择各组件的提供者，业务模块继续依赖 Storage 中的接口。 */
export type StorageAdapterProviders<
  C extends OperationCatalog<C>,
  Config extends Record<keyof Storage<C>, unknown>,
> = {
  readonly [K in keyof Storage<C>]: K extends 'transactional' | 'analytical'
    ? DatabaseStorageAdapterProvider<Storage<C>[K], Config[K]>
    : StorageAdapterProvider<Storage<C>[K], Config[K]>;
};
