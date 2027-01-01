# Interface: TraceSearchClause

执行搜索中的一个筛选条件。

## Properties

### column

```ts
readonly column: string;
```

要筛选的列，例如 `agentName`、`tokens` 或 `timestamp`。

### operator

```ts
readonly operator: string;
```

与列类型匹配的操作符，例如 `=`、`contains`、`>`、`any of` 或 `is null`。

### value?

```ts
readonly value?: string | number | boolean | string[];
```

用于比较的值；使用 `is null` 和 `is not null` 操作符时缺省。
