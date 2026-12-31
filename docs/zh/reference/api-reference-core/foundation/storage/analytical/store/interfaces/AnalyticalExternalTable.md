# Interface: AnalyticalExternalTable

随查询一起发送、在分析库内部联接的小表。

## Properties

### rows

```ts
readonly rows: readonly object[];
```

表的行，以 JSON 行发送。

### structure

```ts
readonly structure: string;
```

采用后端结构格式的列定义，例如 `id UInt64, name String`。
