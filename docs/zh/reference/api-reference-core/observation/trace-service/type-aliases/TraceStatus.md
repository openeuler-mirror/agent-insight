# Type Alias: TraceStatus

```ts
type TraceStatus = "running" | "success" | "failed" | "interrupted" | "timed_out";
```

Trace 的生命周期状态。

## Remarks

`running`：运行仍在进行，或根 Span 尚未结束。
`success`：运行完成且没有错误。
`failed`：运行以错误结束。
`interrupted`：框架把运行上报为被中断。
`timed_out`：框架把运行上报为超时。
