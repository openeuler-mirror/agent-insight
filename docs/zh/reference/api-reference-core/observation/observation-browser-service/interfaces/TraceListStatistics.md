# Interface: TraceListStatistics

与查询匹配的执行的统计数字。

## Properties

### avgLatencyMs

```ts
readonly avgLatencyMs: number;
```

匹配执行的平均延迟，单位为毫秒。

### failedCount

```ts
readonly failedCount: number;
```

匹配执行中 Trace 状态为 `failed` 的数量。

### filterOptions?

```ts
readonly filterOptions?: TraceFilterOptions;
```

筛选字段的可选值；只在请求时返回。

### toolErrorRate

```ts
readonly toolErrorRate: number;
```

失败工具调用所占的比例，百分数，保留一位小数。

### total

```ts
readonly total: number;
```

匹配的执行数。
