# Type Alias: AnalyticalHandlers\<C\>

```ts
type AnalyticalHandlers<C> = { readonly [K in keyof C as C[K]["kind"] extends AnalyticalOperationKind ? K : never]: { contract: AnalyticalContract<C[K]["kind"], C[K]["input"]>; run: (context: StorageScopes[C[K]["scope"]], input: C[K]["input"]) => Promise<C[K]["output"]> } };
```

按已登记的分析操作名绑定处理器和读写保证。

## Type Parameters

### C

`C` *extends* [`OperationCatalog`](../../../operations/type-aliases/OperationCatalog.md)\<`C`\>

为已登记操作命名的操作目录。
