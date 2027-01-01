# Interface: GoalPlusTraceLink

GoalPlus 意图与为它记录的执行之间的链接。

## Properties

### execution

```ts
execution: object;
```

意图链接到的执行。

#### agentName?

```ts
agentName?: string | null;
```

运行该执行的 Agent 名称；没有记录时为 `null`。

#### framework?

```ts
framework?: string | null;
```

上报该执行的框架；没有记录时为 `null`。

#### id

```ts
id: string;
```

执行 id。

#### subagentName?

```ts
subagentName?: string | null;
```

运行该执行的子 Agent 名称；没有记录时为 `null`。

#### taskId?

```ts
taskId?: string | null;
```

执行所属的任务；没有记录时为 `null`。

#### traceId?

```ts
traceId?: string;
```

包含该执行的 Trace。

### linkMethod

```ts
linkMethod: string;
```

按 id 匹配到 Trace 时为 `native_session_id`，id 以 `goal-plus:` 开头时为 `pi_native_passive`，按唯一任务名匹配到 Trace 时为 `task_name`。

### linkState

```ts
linkState: string;
```

恰好匹配一条 Trace 时为 `linked`；匹配多条时为 `ambiguous`。

### role

```ts
role: string;
```

`main`、`work-item:<id>`、`final-check:<id>`，或 Agent 会话的角色。
