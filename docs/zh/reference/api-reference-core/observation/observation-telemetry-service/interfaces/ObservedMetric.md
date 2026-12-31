# Interface: ObservedMetric

一个 OTLP 指标。

## Properties

### endpoint?

```ts
readonly endpoint?: string;
```

产生该指标的推理端点。

### kind

```ts
readonly kind: "sum" | "summary" | "gauge" | "histogram" | "exponentialHistogram";
```

指标的数据点类型；OTLP 数据点字段中恰好存在一个。

### model?

```ts
readonly model?: string;
```

产生该指标的模型。

### name

```ts
readonly name: string;
```

指标名称。

### payload

```ts
readonly payload: Readonly<Record<string, ObservationValue>>;
```

整个指标对象。
