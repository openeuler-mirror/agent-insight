# Interface: AcceptedOtlpTraces

含有 Span 的 OTLP Trace 导出的受理结果。

## Properties

### receipt

```ts
readonly receipt: TraceBatchReceipt;
```

已存储批次的回执。

### spanCount

```ts
readonly spanCount: number;
```

从导出数据中解码出的 Span 数。

### traceIds

```ts
readonly traceIds: readonly string[];
```

导出数据中去重后的 Trace id。
