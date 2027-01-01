# Type Alias: OperationResult\<C, Args\>

```ts
type OperationResult<C, Args> = Args extends readonly [infer K, ...unknown[]] ? C[K] extends object ? Output : never : never;
```

从操作的参数元组中提取其输出类型。

## Type Parameters

### C

`C`

为已登记操作命名的操作目录。

### Args

`Args`

一次操作调用的参数元组。
