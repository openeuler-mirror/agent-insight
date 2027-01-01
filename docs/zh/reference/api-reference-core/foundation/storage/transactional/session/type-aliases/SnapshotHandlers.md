# Type Alias: SnapshotHandlers\<C\>

```ts
type SnapshotHandlers<C> = { readonly [K in keyof C as C[K]["kind"] extends "snapshot" ? K : never]: SnapshotHandler<StorageScopes[C[K]["scope"]], C[K]["input"], C[K]["output"]> };
```

把目录中的每个快照操作映射到其处理器。

## Type Parameters

### C

`C` *extends* [`OperationCatalog`](../../../operations/type-aliases/OperationCatalog.md)\<`C`\>

为已登记操作命名的操作目录。
