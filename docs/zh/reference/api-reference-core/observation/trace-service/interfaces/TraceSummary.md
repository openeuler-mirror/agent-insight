# Interface: TraceSummary

不含 Span 的 Trace 摘要。

## Extended by

- [`ObservationTraceSummary`](ObservationTraceSummary.md)

## Properties

### agentName?

```ts
readonly agentName?: string;
```

Agent 名称；只在限定到单个执行的详情中出现。

### id

```ts
readonly id: string;
```

Trace id。

### revision

```ts
readonly revision: string;
```

可见批次的版本，64 位十六进制字符；新增批次或删除 Span 时会变化。

### spanCount

```ts
readonly spanCount: number;
```

摘要中包含的 Span 数。

### status

```ts
readonly status: TraceStatus;
```

Trace 的生命周期状态。

### timestamp

```ts
readonly timestamp: string;
```

最早 Span 的开始时间，ISO 8601 UTC 字符串；Trace 没有 Span 时为 Unix 纪元。
