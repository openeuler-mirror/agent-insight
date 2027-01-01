# Type Alias: OperationArgs\<C, Kind\>

```ts
type OperationArgs<C, Kind> = { [K in OperationNames<C, Kind>]: [operation: K, context: StorageScopes[C[K]["scope"]], input: C[K]["input"]] }[OperationNames<C, Kind>];
```

每一组参数由同一个操作名决定，操作名为联合类型时也不能混搭输入和身份。

## Type Parameters

### C

`C` *extends* [`OperationCatalog`](OperationCatalog.md)\<`C`\>

为已登记操作命名的操作目录。

### Kind

`Kind` *extends* [`StorageOperationKind`](StorageOperationKind.md)

所描述参数对应的操作类型。
