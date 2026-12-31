# Type Alias: OperationCatalog\<C\>

```ts
type OperationCatalog<C> = { readonly [K in keyof C]: StorageOperation<StorageOperationKind, keyof StorageScopes, unknown, unknown> };
```

把稳定的操作名映射到各自的声明；模块把它作为 `C` 传给存储和登记表类型。

## Type Parameters

### C

`C`

模块自己声明的、包含全部操作的对象类型。
