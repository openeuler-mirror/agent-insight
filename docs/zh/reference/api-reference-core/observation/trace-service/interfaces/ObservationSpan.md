# Interface: ObservationSpan

标准化后的单个 Span。时间是以字符串表示的 Unix 纳秒，避免数值精度损失。

## Remarks

`traceId` 为 32 位十六进制字符；`spanId` 和 `parentSpanId` 为 16 位十六进制字符。
`attributes` 包含全部上报的键，以及接入时补充的 `agent_insight.*` 键；值是普通的 JSON 数据。

## Properties

### attributes

```ts
readonly attributes: Readonly<Record<string, ObservationValue>>;
```

Span 上报的属性。

### endTimeUnixNano?

```ts
readonly endTimeUnixNano?: string;
```

结束时间，以十进制字符串表示的 Unix 纳秒；Span 仍在运行时缺省。

### name

```ts
readonly name: string;
```

Span 名称。

### parentSpanId?

```ts
readonly parentSpanId?: string;
```

父 Span 的 id；根 Span 没有。

### spanId

```ts
readonly spanId: string;
```

Span id；16 位十六进制字符。

### startTimeUnixNano

```ts
readonly startTimeUnixNano: string;
```

开始时间，以十进制字符串表示的 Unix 纳秒。

### traceId

```ts
readonly traceId: string;
```

Span 所属的 Trace。
