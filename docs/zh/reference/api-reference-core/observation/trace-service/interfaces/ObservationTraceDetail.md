# Interface: ObservationTraceDetail

包含全部可见 Span 的 Trace 详情。

## Extends

- [`ObservationTraceSummary`](ObservationTraceSummary.md)
- [`TraceDetail`](TraceDetail.md)

## Extended by

- [`ObservationTraceSpanPage`](ObservationTraceSpanPage.md)

## Properties

### agentName?

```ts
readonly agentName?: string;
```

Agent 名称；只在限定到单个执行的详情中出现。

#### Inherited from

[`ObservationTraceSummary`](ObservationTraceSummary.md).[`agentName`](ObservationTraceSummary.md#agentname)

### displayUserSpan?

```ts
readonly displayUserSpan?: ObservationSpan;
```

为基准测试 Trace 合成的用户消息 Span；只在没有上报的 Span 承担用户角色时出现。

### id

```ts
readonly id: string;
```

Trace id。

#### Inherited from

[`ObservationTraceSummary`](ObservationTraceSummary.md).[`id`](ObservationTraceSummary.md#id)

### indexing?

```ts
readonly indexing?: boolean;
```

只要有一个批次既未索引成功也未失败，就出现且为 `true`。

### interactions

```ts
readonly interactions: Page<InteractionSummary>;
```

全部可见的 Span；从不设置 `nextCursor`。

#### Inherited from

[`TraceDetail`](TraceDetail.md).[`interactions`](TraceDetail.md#interactions)

### latencyMs?

```ts
readonly latencyMs?: number | null;
```

时长，单位为毫秒；适用但无法计算时为 `null`，不适用时缺省。

#### Inherited from

[`ObservationTraceSummary`](ObservationTraceSummary.md).[`latencyMs`](ObservationTraceSummary.md#latencyms)

### name

```ts
readonly name: string;
```

可见根 Span 的名称；没有可见根 Span 时为 Trace id。

#### Inherited from

[`ObservationTraceSummary`](ObservationTraceSummary.md).[`name`](ObservationTraceSummary.md#name)

### revision

```ts
readonly revision: string;
```

可见批次的版本，64 位十六进制字符；新增批次或删除 Span 时会变化。

#### Inherited from

[`ObservationTraceSummary`](ObservationTraceSummary.md).[`revision`](ObservationTraceSummary.md#revision)

### rootSpanId?

```ts
readonly rootSpanId?: string;
```

可见的根 Span；只要有一个可见 Span 就出现。

#### Inherited from

[`TraceDetail`](TraceDetail.md).[`rootSpanId`](TraceDetail.md#rootspanid)

### sourceKind?

```ts
readonly sourceKind?: string;
```

Trace 的接入来源类型；主实现目前不设置该字段。

### spanCount

```ts
readonly spanCount: number;
```

摘要中包含的 Span 数。

#### Inherited from

[`ObservationTraceSummary`](ObservationTraceSummary.md).[`spanCount`](ObservationTraceSummary.md#spancount)

### spans

```ts
readonly spans: readonly ObservationSpan[];
```

Trace 的可见 Span。

### startedAt

```ts
readonly startedAt: string;
```

开始时间，ISO 8601 UTC 字符串；与 `timestamp` 相同。

#### Inherited from

[`ObservationTraceSummary`](ObservationTraceSummary.md).[`startedAt`](ObservationTraceSummary.md#startedat)

### status

```ts
readonly status: TraceStatus;
```

Trace 的生命周期状态。

#### Inherited from

[`ObservationTraceSummary`](ObservationTraceSummary.md).[`status`](ObservationTraceSummary.md#status)

### timestamp

```ts
readonly timestamp: string;
```

最早 Span 的开始时间，ISO 8601 UTC 字符串；Trace 没有 Span 时为 Unix 纪元。

#### Inherited from

[`ObservationTraceSummary`](ObservationTraceSummary.md).[`timestamp`](ObservationTraceSummary.md#timestamp)

### trace

```ts
readonly trace: TraceSummary;
```

Trace 的摘要。

#### Inherited from

[`TraceDetail`](TraceDetail.md).[`trace`](TraceDetail.md#trace)

### traceId

```ts
readonly traceId: string;
```

Trace id；与 `id` 相同。

#### Inherited from

[`ObservationTraceSummary`](ObservationTraceSummary.md).[`traceId`](ObservationTraceSummary.md#traceid)
