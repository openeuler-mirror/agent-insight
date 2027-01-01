# Interface: Storage\<C\>

汇聚业务模块通过具名操作调用的四个存储组件。

## Remarks

权限范围：每个方法都接收调用上下文；事务型和分析型组件会检查它是否携带操作范围所要求的标识。
调用方：业务模块通过依赖注入获得这些组件；`apps/server/src/bootstrap/http.ts` 通过 `packages/core/foundation/storage/runtime/platform-runtime.ts` 中的 `createPlatformStorage` 装配平台组件。

## Type Parameters

### C

`C` *extends* [`OperationCatalog`](../../operations/type-aliases/OperationCatalog.md)\<`C`\>

为已登记操作命名的操作目录。

## Properties

### analytical

```ts
readonly analytical: AnalyticalStore<C>;
```

运行目录中已登记的分析查询、追加和删除操作。

### artifacts

```ts
readonly artifacts: ArtifactStore;
```

按内容摘要存储文件制品。

### cache

```ts
readonly cache: CacheStore;
```

存储可重建的字节值，超过存活时间后失效。

### transactional

```ts
readonly transactional: TransactionalStore<C>;
```

运行目录中已登记的快照和事务操作。
