# Interface: ObservationTraceSpanPage

Trace 的一页 Span。

## Extends

- [`ObservationTraceDetail`](ObservationTraceDetail.md)

## Properties

### agentName?

```ts
readonly agentName?: string;
```

Agent 名称；只在限定到单个执行的详情中出现。

#### Inherited from

[`ObservationTraceDetail`](ObservationTraceDetail.md).[`agentName`](ObservationTraceDetail.md#agentname)

### displayUserSpan?

```ts
readonly displayUserSpan?: ObservationSpan;
```

为基准测试 Trace 合成的用户消息 Span；只在没有上报的 Span 承担用户角色时出现。

#### Inherited from

[`ObservationTraceDetail`](ObservationTraceDetail.md).[`displayUserSpan`](ObservationTraceDetail.md#displayuserspan)

### id

```ts
readonly id: string;
```

Trace id。

#### Inherited from

[`ObservationTraceDetail`](ObservationTraceDetail.md).[`id`](ObservationTraceDetail.md#id)

### indexing?

```ts
readonly indexing?: boolean;
```

只要有一个批次既未索引成功也未失败，就出现且为 `true`。

#### Inherited from

[`ObservationTraceDetail`](ObservationTraceDetail.md).[`indexing`](ObservationTraceDetail.md#indexing)

### interactions

```ts
readonly interactions: Page<InteractionSummary>;
```

全部可见的 Span；从不设置 `nextCursor`。

#### Inherited from

[`ObservationTraceDetail`](ObservationTraceDetail.md).[`interactions`](ObservationTraceDetail.md#interactions)

### latencyMs?

```ts
readonly latencyMs?: number | null;
```

时长，单位为毫秒；适用但无法计算时为 `null`，不适用时缺省。

#### Inherited from

[`ObservationTraceDetail`](ObservationTraceDetail.md).[`latencyMs`](ObservationTraceDetail.md#latencyms)

### name

```ts
readonly name: string;
```

可见根 Span 的名称；没有可见根 Span 时为 Trace id。

#### Inherited from

[`ObservationTraceDetail`](ObservationTraceDetail.md).[`name`](ObservationTraceDetail.md#name)

### nextSpanCursor?

```ts
readonly nextSpanCursor?: string;
```

下一页的游标；已是最后一页时缺省。

### revision

```ts
readonly revision: string;
```

可见批次的版本，64 位十六进制字符；新增批次或删除 Span 时会变化。

#### Inherited from

[`ObservationTraceDetail`](ObservationTraceDetail.md).[`revision`](ObservationTraceDetail.md#revision)

### rootSpanId?

```ts
readonly rootSpanId?: string;
```

可见的根 Span；只要有一个可见 Span 就出现。

#### Inherited from

[`ObservationTraceDetail`](ObservationTraceDetail.md).[`rootSpanId`](ObservationTraceDetail.md#rootspanid)

### sourceKind?

```ts
readonly sourceKind?: string;
```

Trace 的接入来源类型；主实现目前不设置该字段。

#### Inherited from

[`ObservationTraceDetail`](ObservationTraceDetail.md).[`sourceKind`](ObservationTraceDetail.md#sourcekind)

### spanCount

```ts
readonly spanCount: number;
```

摘要中包含的 Span 数。

#### Inherited from

[`ObservationTraceDetail`](ObservationTraceDetail.md).[`spanCount`](ObservationTraceDetail.md#spancount)

### spans

```ts
readonly spans: readonly ObservationSpan[];
```

Trace 的可见 Span。

#### Inherited from

[`ObservationTraceDetail`](ObservationTraceDetail.md).[`spans`](ObservationTraceDetail.md#spans)

### startedAt

```ts
readonly startedAt: string;
```

开始时间，ISO 8601 UTC 字符串；与 `timestamp` 相同。

#### Inherited from

[`ObservationTraceDetail`](ObservationTraceDetail.md).[`startedAt`](ObservationTraceDetail.md#startedat)

### status

```ts
readonly status: TraceStatus;
```

Trace 的生命周期状态。

#### Inherited from

[`ObservationTraceDetail`](ObservationTraceDetail.md).[`status`](ObservationTraceDetail.md#status)

### summaryTokens?

```ts
readonly summaryTokens?: number;
```

取自索引摘要的整条 Trace 的 token 总数；没有摘要时缺省。

### timestamp

```ts
readonly timestamp: string;
```

最早 Span 的开始时间，ISO 8601 UTC 字符串；Trace 没有 Span 时为 Unix 纪元。

#### Inherited from

[`ObservationTraceDetail`](ObservationTraceDetail.md).[`timestamp`](ObservationTraceDetail.md#timestamp)

### trace

```ts
readonly trace: TraceSummary;
```

Trace 的摘要。

#### Inherited from

[`ObservationTraceDetail`](ObservationTraceDetail.md).[`trace`](ObservationTraceDetail.md#trace)

### traceId

```ts
readonly traceId: string;
```

Trace id；与 `id` 相同。

#### Inherited from

[`ObservationTraceDetail`](ObservationTraceDetail.md).[`traceId`](ObservationTraceDetail.md#traceid)
