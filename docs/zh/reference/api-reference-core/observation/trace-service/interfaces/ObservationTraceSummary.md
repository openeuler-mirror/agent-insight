# Interface: ObservationTraceSummary

观测浏览器列表中的 Trace 摘要。

## Extends

- [`TraceSummary`](TraceSummary.md)

## Extended by

- [`ObservationTraceDetail`](ObservationTraceDetail.md)

## Properties

### agentName?

```ts
readonly agentName?: string;
```

Agent 名称；只在限定到单个执行的详情中出现。

#### Inherited from

[`TraceSummary`](TraceSummary.md).[`agentName`](TraceSummary.md#agentname)

### id

```ts
readonly id: string;
```

Trace id。

#### Inherited from

[`TraceSummary`](TraceSummary.md).[`id`](TraceSummary.md#id)

### latencyMs?

```ts
readonly latencyMs?: number | null;
```

时长，单位为毫秒；适用但无法计算时为 `null`，不适用时缺省。

### name

```ts
readonly name: string;
```

可见根 Span 的名称；没有可见根 Span 时为 Trace id。

### revision

```ts
readonly revision: string;
```

可见批次的版本，64 位十六进制字符；新增批次或删除 Span 时会变化。

#### Inherited from

[`TraceSummary`](TraceSummary.md).[`revision`](TraceSummary.md#revision)

### spanCount

```ts
readonly spanCount: number;
```

摘要中包含的 Span 数。

#### Inherited from

[`TraceSummary`](TraceSummary.md).[`spanCount`](TraceSummary.md#spancount)

### startedAt

```ts
readonly startedAt: string;
```

开始时间，ISO 8601 UTC 字符串；与 `timestamp` 相同。

### status

```ts
readonly status: TraceStatus;
```

Trace 的生命周期状态。

#### Inherited from

[`TraceSummary`](TraceSummary.md).[`status`](TraceSummary.md#status)

### timestamp

```ts
readonly timestamp: string;
```

最早 Span 的开始时间，ISO 8601 UTC 字符串；Trace 没有 Span 时为 Unix 纪元。

#### Inherited from

[`TraceSummary`](TraceSummary.md).[`timestamp`](TraceSummary.md#timestamp)

### traceId

```ts
readonly traceId: string;
```

Trace id；与 `id` 相同。
