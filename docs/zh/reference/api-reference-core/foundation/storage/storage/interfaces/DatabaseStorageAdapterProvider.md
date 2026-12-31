# Interface: DatabaseStorageAdapterProvider\<Store, Config\>

用于数据库组件的 `StorageAdapterProvider`，它还会向部署进程提供模式维护入口。

## Remarks

调用方：执行迁移的部署进程。本模块目前还没有该契约的实现。

## Extends

- [`StorageAdapterProvider`](StorageAdapterProvider.md)\<`Store`, `Config`\>

## Type Parameters

### Store

`Store`

本适配器装配的数据库组件。

### Config

`Config`

宿主在装配时传入的配置。

## Methods

### close()

```ts
close(): Promise<void>;
```

释放组件的连接和驱动资源。

#### Returns

`Promise`\<`void`\>

组件关闭后才完成的 Promise。

#### Inherited from

[`StorageAdapterProvider`](StorageAdapterProvider.md).[`close`](StorageAdapterProvider.md#close)

### createMaintenance()

```ts
createMaintenance(config): Promise<StorageMaintenance>;
```

使用与该数据存储一致的后端和迁移协调范围，独立注入部署进程。

#### Parameters

##### config

`Config`

本适配器的部署配置。

#### Returns

`Promise`\<[`StorageMaintenance`](../../maintenance/interfaces/StorageMaintenance.md)\>

同一数据库的维护入口。

### createStore()

```ts
createStore(config): Promise<Store>;
```

打开本适配器的组件。

#### Parameters

##### config

`Config`

本适配器的部署配置。

#### Returns

`Promise`\<`Store`\>

已准备好接受调用的组件。

#### Inherited from

[`StorageAdapterProvider`](StorageAdapterProvider.md).[`createStore`](StorageAdapterProvider.md#createstore)
