# Interface: TeamExecutionRef

属于团队运行的一次 Agent 执行。

## Properties

### events

```ts
events: number;
```

归属于该执行的 Span 数。

### failed

```ts
failed: boolean;
```

调用或某个被归属的 Span 失败时为 `true`。

### kind

```ts
kind: "team_leader" | "team_member" | "subagent";
```

该 Agent 在运行中的角色。

### revision

```ts
revision: string;
```

持有该执行的 Trace 的归档版本。

### skills

```ts
skills: string[];
```

被归属 Span 使用的去重后的 Skill 名称，已排序。

### spanId

```ts
spanId: string;
```

启动该执行的 `invoke_agent` Span 的 ID。

### startedAt

```ts
startedAt: string;
```

Agent 调用的开始时间，Unix 纪元以来的纳秒数。

### subject

```ts
subject: string;
```

该 Agent 在团队中的主体标识符。

### taskId?

```ts
taskId?: string;
```

其派发启动了该执行的任务。

### traceId

```ts
traceId: string;
```

该执行的 Trace ID。
