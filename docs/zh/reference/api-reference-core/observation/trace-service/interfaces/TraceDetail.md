# Interface: TraceDetail

一次性返回的 Trace 完整内容。

## Remarks

大型 Trace 的 Span 分页可以通过 `ObservationService.getTraceSpanPage` 获取。

## Extended by

- [`ObservationTraceDetail`](ObservationTraceDetail.md)

## Properties

### interactions

```ts
readonly interactions: Page<InteractionSummary>;
```

全部可见的 Span；从不设置 `nextCursor`。

### rootSpanId?

```ts
readonly rootSpanId?: string;
```

可见的根 Span；只要有一个可见 Span 就出现。

### trace

```ts
readonly trace: TraceSummary;
```

Trace 的摘要。
