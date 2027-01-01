/**
 * Defines the storage contracts that business modules depend on: the four store components, the provider contracts the host assembles, and the re-exported operation types.
 *
 * @packageDocumentation
 */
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

/**
 * Aggregates the four storage components that business modules call through named operations.
 *
 * @typeParam C - the operation catalog that names the registered operations
 * @remarks
 * Scope: every method receives a call context; the transactional and analytical components check that it carries the identifiers required by the scope of the operation.
 * Caller: business modules receive the components through dependency injection; `apps/server/src/bootstrap/http.ts` assembles the platform components through `createPlatformStorage` in `packages/core/foundation/storage/runtime/platform-runtime.ts`.
 */
export interface Storage<C extends OperationCatalog<C>> {
  /** Runs the registered snapshot and transaction operations of the catalog. */
  readonly transactional: TransactionalStore<C>;
  /** Runs the registered analytical query, append, and delete operations of the catalog. */
  readonly analytical: AnalyticalStore<C>;
  /** Stores file artifacts by content digest. */
  readonly artifacts: ArtifactStore;
  /** Stores rebuildable byte values that expire after a time to live. */
  readonly cache: CacheStore;
}

/**
 * 配置由 bootstrap 注入。连接和驱动的生命周期归宿主。
 *
 * @typeParam C - the operation catalog that names the registered operations
 * @typeParam Config - the configuration that the host passes at assembly
 * @remarks
 * Caller: the host bootstrap. No implementation of this contract exists in this repository yet; it is referenced by `test/UT/core/foundation/storage/storage-registration.types.ts` and the platform SDK declaration.
 */
export interface StorageProvider<C extends OperationCatalog<C>, Config> {
  /**
   * Opens the four storage components.
   *
   * @param config - the deployment configuration of this provider
   * @returns the storage; every component is ready to accept calls
   */
  createStorage(config: Config): Promise<Storage<C>>;
  /**
   * Releases the connections and driver resources of every component.
   *
   * @returns a promise that settles after every component has been closed
   */
  close(): Promise<void>;
}

/**
 * 一个适配器只装配自己的存储组件。宿主管理生命周期并关闭已经装配的组件。
 *
 * @typeParam Store - the store component that this adapter assembles
 * @typeParam Config - the configuration that the host passes at assembly
 * @remarks
 * Caller: the host bootstrap. No implementation of this contract exists in this repository yet.
 */
export interface StorageAdapterProvider<Store, Config> {
  /**
   * Opens the component of this adapter.
   *
   * @param config - the deployment configuration of this adapter
   * @returns the component, ready to accept calls
   */
  createStore(config: Config): Promise<Store>;
  /**
   * Releases the connections and driver resources of the component.
   *
   * @returns a promise that settles after the component has been closed
   */
  close(): Promise<void>;
}

/**
 * A `StorageAdapterProvider` for a database component that also exposes schema maintenance to the deployment process.
 *
 * @typeParam Store - the database component that this adapter assembles
 * @typeParam Config - the configuration that the host passes at assembly
 * @remarks
 * Caller: the deployment process that runs migrations. No implementation of this contract exists in this module yet.
 */
export interface DatabaseStorageAdapterProvider<Store, Config> extends StorageAdapterProvider<Store, Config> {
  /**
   * 使用与该数据存储一致的后端和迁移协调范围，独立注入部署进程。
   *
   * @param config - the deployment configuration of this adapter
   * @returns the maintenance entry for the same database
   */
  createMaintenance(config: Config): Promise<StorageMaintenance>;
}

/**
 * 宿主选择各组件的提供者，业务模块继续依赖 Storage 中的接口。
 *
 * @typeParam C - the operation catalog that names the registered operations
 * @typeParam Config - the configuration of each component, keyed by component name
 * @remarks
 * The transactional and analytical components require a provider that can also create a maintenance entry; the artifacts and cache components only need a store provider.
 */
export type StorageAdapterProviders<
  C extends OperationCatalog<C>,
  Config extends Record<keyof Storage<C>, unknown>,
> = {
  readonly [K in keyof Storage<C>]: K extends 'transactional' | 'analytical'
    ? DatabaseStorageAdapterProvider<Storage<C>[K], Config[K]>
    : StorageAdapterProvider<Storage<C>[K], Config[K]>;
};
