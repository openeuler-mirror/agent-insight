# Interface: ExecutionArchiveEntry

归档中存储的一个已记录执行。

## Remarks

`status` 是评分状态：重判排队或进行中为 `evaluating`，有分数后为 `passed` 或 `failed`，其余情况为 `unscored`。

## Extended by

- [`ObservedExecution`](../../observation-browser-service/interfaces/ObservedExecution.md)
- [`TaggedTraceExecution`](../../trace-service/interfaces/TaggedTraceExecution.md)

## Properties

### agentName?

```ts
readonly agentName?: string;
```

运行该执行的 Agent 名称。

### executionId

```ts
readonly executionId: string;
```

执行 id；主执行为 Trace id，子 Agent 执行为 `traceId:spanId`。

### input?

```ts
readonly input?: string;
```

执行的输入。

### output?

```ts
readonly output?: string | null;
```

执行的最终输出。

### platform?

```ts
readonly platform?: string;
```

上报该执行的平台或框架。

### status

```ts
readonly status: "failed" | "evaluating" | "passed" | "unscored";
```

执行的评分状态。

### taskId?

```ts
readonly taskId?: string;
```

执行所属的任务。

### timestamp

```ts
readonly timestamp: string;
```

开始时间，ISO 8601 UTC 字符串。

### toolCallErrorCount?

```ts
readonly toolCallErrorCount?: number;
```

以错误结束的工具调用数。

### traceId?

```ts
readonly traceId?: string;
```

包含该执行的 Trace。
