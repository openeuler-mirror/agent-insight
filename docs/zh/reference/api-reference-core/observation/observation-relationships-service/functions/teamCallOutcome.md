# Function: teamCallOutcome()

```ts
function teamCallOutcome(span): "unknown" | "success" | "failure" | "conflict";
```

失败或未完成的派发不能把一个独立执行绑定到团队。
评分时也要重新检查，因为历史投影可能包含未经核实的成员。

## Parameters

### span

[`ObservationSpan`](../../trace-service/interfaces/ObservationSpan.md)

被检查状态和工具结果的派发 Span。

## Returns

`"unknown"` \| `"success"` \| `"failure"` \| `"conflict"`

根据记录的状态和结果返回 `success`、`failure` 或 `unknown`；同时记录了失败和成功时返回 `conflict`。

## Remarks

调用方：本文件中的 `teamDispatches`，以及 `extensions/evaluation/evaluators/trajectory-judges/team-checks.ts`。
