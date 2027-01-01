# Function: traceInteractionCount()

```ts
function traceInteractionCount(spans): number;
```

统计 Trace 中记录交互的 Span。

## Parameters

### spans

readonly [`ObservationSpan`](../interfaces/ObservationSpan.md)[]

一个 Trace 的 Span。

## Returns

`number`

带有 `role` 属性的 Span 数；在团队运行中，`chat` 和 `execute_tool` 操作也计入。

## Remarks

调用方：`apps/server/src/bootstrap/http.ts`, `packages/core/diagnosis/application/experiment-case-diagnosis.ts`。
