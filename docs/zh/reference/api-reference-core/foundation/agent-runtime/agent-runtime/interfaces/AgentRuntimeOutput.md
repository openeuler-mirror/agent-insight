# Interface: AgentRuntimeOutput

描述一个已完成的 Agent 任务的结果。

## Remarks

内置提供方返回空的 `artifacts` 列表且不设置 `traceId`；输出由调用模块自行持久化。

## Properties

### artifacts

```ts
readonly artifacts: readonly ArtifactRef[];
```

运行产生的制品。

### sessionId?

```ts
readonly sessionId?: string;
```

生成该回复的提供方会话的标识符；由 OpenCode 提供方设置。

### text

```ts
readonly text: string;
```

Agent 的最终回复。

### traceId?

```ts
readonly traceId?: string;
```

为本次运行记录的 Trace 的标识符。
