# Type Alias: BackgroundTaskStatus

```ts
type BackgroundTaskStatus = "queued" | "running" | "done" | "failed";
```

后台任务的生命周期状态。

## Remarks

`queued` 和 `running` 是过渡状态；`done` 和 `failed` 是终态。租约已过期的 `running` 任务会按 `failed` 返回。
