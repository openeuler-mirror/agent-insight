# Type Alias: StorageAdapterProviders\<C, Config\>

```ts
type StorageAdapterProviders<C, Config> = { readonly [K in keyof Storage<C>]: K extends "transactional" | "analytical" ? DatabaseStorageAdapterProvider<Storage<C>[K], Config[K]> : StorageAdapterProvider<Storage<C>[K], Config[K]> };
```

宿主选择各组件的提供者，业务模块继续依赖 Storage 中的接口。

## Type Parameters

### C

`C` *extends* [`OperationCatalog`](../../operations/type-aliases/OperationCatalog.md)\<`C`\>

为已登记操作命名的操作目录。

### Config

`Config` *extends* `Record`\<keyof [`Storage`](../interfaces/Storage.md)\<`C`\>, `unknown`\>

每个组件的配置，以组件名为键。

## Remarks

事务型和分析型组件要求提供者还能创建维护入口；制品和缓存组件只需要存储提供者。
