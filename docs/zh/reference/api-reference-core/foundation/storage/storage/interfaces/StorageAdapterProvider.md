# Interface: StorageAdapterProvider\<Store, Config\>

一个适配器只装配自己的存储组件。宿主管理生命周期并关闭已经装配的组件。

## Remarks

调用方：宿主的启动装配。本仓库目前还没有该契约的实现。

## Extended by

- [`DatabaseStorageAdapterProvider`](DatabaseStorageAdapterProvider.md)

## Type Parameters

### Store

`Store`

本适配器装配的存储组件。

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
