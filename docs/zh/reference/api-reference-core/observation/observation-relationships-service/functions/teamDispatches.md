# Function: teamDispatches()

```ts
function teamDispatches(anchor, spans): ReadonlyMap<string, string | null>;
```

只有唯一且经过核实的负责人派发才能在多个执行中选出一个。
无效和重复的分配要与没有派发的任务区分开。

## Parameters

### anchor

[`ObservationSpan`](../../trace-service/interfaces/ObservationSpan.md)

团队负责人的根 Span。

### spans

readonly [`ObservationSpan`](../../trace-service/interfaces/ObservationSpan.md)[]

负责人 Trace 的 Span。

## Returns

`ReadonlyMap`\<`string`, `string` \| `null`\>

每个派发任务的被分配者；派发无效或重复的任务为 `null`；锚点不是团队负责人时为空 Map。
