# Interface: StorageOperation\<Kind, Scope, Input, Output\>

类型目录由调用模块提供。宿主把固定操作名绑定到参数校验、授权和对应后端操作。

## Type Parameters

### Kind

`Kind` *extends* [`StorageOperationKind`](../type-aliases/StorageOperationKind.md)

操作的类型。

### Scope

`Scope` *extends* keyof [`StorageScopes`](StorageScopes.md)

调用方必须传入的身份范围。

### Input

`Input`

宿主在处理器运行前解析的输入。

### Output

`Output`

处理器返回的结果。

## Properties

### input

```ts
readonly input: Input;
```

操作输入；宿主在处理器运行前用已登记的 `parseInput` 解析它。

### kind

```ts
readonly kind: Kind;
```

操作类型；决定由哪个存储方法运行该操作。

### output

```ts
readonly output: Output;
```

处理器返回给调用方的结果。

### scope

```ts
readonly scope: Scope;
```

操作的身份范围；宿主在处理器运行前据此检查上下文。
