# Interface: ObservationExecutionProjection

按 Trace 拆分并汇总执行。

## Methods

### identify()

```ts
identify(executionId): 
  | {
  spanId?: string;
  traceId: string;
}
  | undefined;
```

把执行 id 拆成 Trace id 和 Span id。

#### Parameters

##### executionId

`string`

浏览器使用的执行 id。

#### Returns

  \| \{
  `spanId?`: `string`;
  `traceId`: `string`;
\}
  \| `undefined`

Trace id，子 Agent 执行还带有其 Span id；id 格式不合法时为 `undefined`。

### summarize()

```ts
summarize(trace): readonly ObservedExecution[];
```

从 Trace 详情推导出它的各个执行。

#### Parameters

##### trace

[`ObservationTraceDetail`](../../trace-service/interfaces/ObservationTraceDetail.md)

已索引 Trace 的详情。

#### Returns

readonly [`ObservedExecution`](ObservedExecution.md)[]

Trace 的根对应一个执行，每个子 Agent 执行各对应一个。
