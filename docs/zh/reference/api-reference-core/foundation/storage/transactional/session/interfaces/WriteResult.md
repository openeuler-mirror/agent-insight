# Interface: WriteResult\<R\>

描述一条写语句的结果。

## Type Parameters

### R

`R`

单个返回行的形状。

## Properties

### affectedRows

```ts
readonly affectedRows: number;
```

语句插入、更新或删除的行数。

### rows

```ts
readonly rows: readonly R[];
```

语句返回的行，例如通过 `RETURNING` 子句返回的行。
