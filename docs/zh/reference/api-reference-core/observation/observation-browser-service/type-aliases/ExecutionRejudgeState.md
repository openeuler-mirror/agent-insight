# Type Alias: ExecutionRejudgeState

```ts
type ExecutionRejudgeState = "queued" | "running" | "succeeded" | "failed" | "cancelled";
```

为执行重新评分的重判任务的状态。

## Remarks

`queued` 和 `running` 是过渡状态；`succeeded` 会把评分状态变为 `passed` 或 `failed`，`failed` 和 `cancelled` 则保持 `unscored`。
