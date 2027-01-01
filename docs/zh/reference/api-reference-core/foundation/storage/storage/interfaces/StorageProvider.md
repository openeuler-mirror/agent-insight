# Interface: StorageProvider\<C, Config\>

配置由 bootstrap 注入。连接和驱动的生命周期归宿主。

## Remarks

调用方：宿主的启动装配。本仓库目前还没有该契约的实现；它被 `test/UT/core/foundation/storage/storage-registration.types.ts` 和平台 SDK 声明引用。

## Type Parameters

### C

`C` *extends* [`OperationCatalog`](../../operations/type-aliases/OperationCatalog.md)\<`C`\>

为已登记操作命名的操作目录。

### Config

`Config`

宿主在装配时传入的配置。

## Methods

### close()

```ts
close(): Promise<void>;
```

释放每个组件的连接和驱动资源。

#### Returns

`Promise`\<`void`\>

每个组件都关闭后才完成的 Promise。

### createStorage()

```ts
createStorage(config): Promise<Storage<C>>;
```

打开四个存储组件。

#### Parameters

##### config

`Config`

本提供者的部署配置。

#### Returns

`Promise`\<[`Storage`](Storage.md)\<`C`\>\>

存储；每个组件都已准备好接受调用。
