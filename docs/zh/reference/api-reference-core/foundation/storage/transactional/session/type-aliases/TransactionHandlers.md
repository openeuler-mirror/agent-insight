# Type Alias: TransactionHandlers\<C\>

```ts
type TransactionHandlers<C> = { readonly [K in keyof C as C[K]["kind"] extends "transaction" ? K : never]: TransactionHandler<StorageScopes[C[K]["scope"]], C[K]["input"], C[K]["output"]> };
```

进程内适配时，每个已登记写操作必须提供对应范围、输入和结果的处理器。

## Type Parameters

### C

`C` *extends* [`OperationCatalog`](../../../operations/type-aliases/OperationCatalog.md)\<`C`\>

为已登记操作命名的操作目录。
