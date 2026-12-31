# Function: confirmedTeamDispatch()

```ts
function confirmedTeamDispatch(
   anchor, 
   child, 
   spans
): boolean;
```

测试某个子 Span 是否为任务派发所指定的执行。

## Parameters

### anchor

[`ObservationSpan`](../../trace-service/interfaces/ObservationSpan.md)

团队负责人的根 Span。

### child

[`ObservationSpan`](../../trace-service/interfaces/ObservationSpan.md)

预期为被派发执行的 Span。

### spans

readonly [`ObservationSpan`](../../trace-service/interfaces/ObservationSpan.md)[]

负责人 Trace 的 Span。

## Returns

`boolean`

子 Span 属于同一会话、是负责人的直接子节点，且是其任务经过核实的被分配者时为 `true`。
