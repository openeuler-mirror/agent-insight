# Type Alias: StorageOperationRegistry\<C, Kind\>

```ts
type StorageOperationRegistry<C, Kind> = { readonly [K in keyof C as C[K]["kind"] extends Kind ? K : never]: { handler: OperationHandlers<C>[K & keyof OperationHandlers<C>]; kind: C[K]["kind"]; parseInput: (input: unknown) => C[K]["input"]; scope: C[K]["scope"] } };
```

宿主以操作名查找登记项，校验输入和可信身份范围，再调用对应处理器。

## Type Parameters

### C

`C` *extends* [`OperationCatalog`](../../operations/type-aliases/OperationCatalog.md)\<`C`\>

为已登记操作命名的操作目录。

### Kind

`Kind` *extends* [`StorageOperationKind`](../../operations/type-aliases/StorageOperationKind.md) = [`StorageOperationKind`](../../operations/type-aliases/StorageOperationKind.md)

要包含的操作类型；默认为全部类型。

## Remarks

操作未在登记表中，或其类型与调用时使用的类型不符，调用以 `STORAGE_OPERATION_UNREGISTERED` 拒绝。上下文缺少声明范围的标识时，以 `STORAGE_SCOPE_INVALID` 拒绝。
调用方：`packages/core/observation/adapters/transactions.ts`、`packages/core/observation/adapters/clickhouse-projection.ts`、`packages/core/evaluation/adapters/dataset-transactions.ts`。
