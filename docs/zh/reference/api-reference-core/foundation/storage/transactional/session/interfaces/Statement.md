# Interface: Statement\<Kind, Params, Row\>

由可信适配器登记的 SQL 语句；宿主绑定其参数，业务代码从不传入原始 SQL。

## Remarks

使用 `packages/core/foundation/storage/runtime/statements.ts` 中的 `defineStatement` 创建语句。

## Type Parameters

### Kind

`Kind` *extends* `"read"` \| `"lock"` \| `"write"`

语句是读取、锁定行还是写入。

### Params

`Params`

用于推导参数值的输入。

### Row

`Row`

单个返回行的形状。

## Properties

### \[statementTypes\]

```ts
readonly [statementTypes]: object;
```

承载参数类型和行类型的幻影字段；运行时从不出现。

#### params

```ts
readonly params: Params;
```

#### row

```ts
readonly row: Row;
```

### kind

```ts
readonly kind: Kind;
```

语句类型；`write` 或 `lock` 语句不能在只读会话中运行，`read` 语句不能通过 `execute` 运行。

### name

```ts
readonly name: string;
```

稳定的语句名，带适配器命名空间前缀；用于诊断和方言改写。
