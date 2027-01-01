# Type Alias: AgentTaskRuntime

```ts
type AgentTaskRuntime = Omit<AgentRuntime, "runWorkspace">;
```

不含 `runWorkspace` 的 `AgentRuntime`；只提交普通任务的模块依赖这个形状。

## Remarks

调用方：`packages/core/diagnosis/adapters/diagnosis-model.ts`、`packages/core/evaluation/application/candidate-comparison.ts`、`packages/core/evaluation/application/workbench-native.ts`、`apps/server/src/bootstrap/optimization-candidates.ts`。
