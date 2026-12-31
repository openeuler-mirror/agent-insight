# storage

定义业务模块依赖的存储契约：四个存储组件、宿主装配的提供者契约，以及转导出的操作类型。

## Interfaces

| Interface | Description |
| ------ | ------ |
| [DatabaseStorageAdapterProvider](interfaces/DatabaseStorageAdapterProvider.md) | 用于数据库组件的 `StorageAdapterProvider`，它还会向部署进程提供模式维护入口。 |
| [Storage](interfaces/Storage.md) | 汇聚业务模块通过具名操作调用的四个存储组件。 |
| [StorageAdapterProvider](interfaces/StorageAdapterProvider.md) | 一个适配器只装配自己的存储组件。宿主管理生命周期并关闭已经装配的组件。 |
| [StorageProvider](interfaces/StorageProvider.md) | 配置由 bootstrap 注入。连接和驱动的生命周期归宿主。 |

## Type Aliases

| Type Alias | Description |
| ------ | ------ |
| [StorageAdapterProviders](type-aliases/StorageAdapterProviders.md) | 宿主选择各组件的提供者，业务模块继续依赖 Storage 中的接口。 |

## References

### AnalyticalStore

Re-exports [AnalyticalStore](../analytical/store/interfaces/AnalyticalStore.md)

### ArtifactStore

Re-exports [ArtifactStore](../artifacts/store/interfaces/ArtifactStore.md)

### CacheStore

Re-exports [CacheStore](../cache/store/interfaces/CacheStore.md)

### StorageMaintenance

Re-exports [StorageMaintenance](../maintenance/interfaces/StorageMaintenance.md)

### StorageOperation

Re-exports [StorageOperation](../operations/interfaces/StorageOperation.md)

### StorageOperationRegistry

Re-exports [StorageOperationRegistry](../operation-registry/type-aliases/StorageOperationRegistry.md)

### StorageScopes

Re-exports [StorageScopes](../operations/interfaces/StorageScopes.md)

### StorageTransactionFailure

Re-exports [StorageTransactionFailure](../transactional/store/type-aliases/StorageTransactionFailure.md)

### TransactionalStore

Re-exports [TransactionalStore](../transactional/store/interfaces/TransactionalStore.md)
