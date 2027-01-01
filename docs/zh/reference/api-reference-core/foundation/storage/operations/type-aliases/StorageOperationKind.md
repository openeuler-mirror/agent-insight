# Type Alias: StorageOperationKind

```ts
type StorageOperationKind = 
  | "snapshot"
  | "transaction"
  | "analytical-query"
  | "analytical-append"
  | "analytical-delete";
```

存储操作的类型；类型决定运行该操作的存储方法，以及宿主提供的保证。

## Remarks

`snapshot` 和 `transaction` 通过 `TransactionalStore` 运行；`snapshot` 读取一个已提交快照，`transaction` 原子地写入。`analytical-query`、`analytical-append` 和 `analytical-delete` 通过 `AnalyticalStore` 运行。
