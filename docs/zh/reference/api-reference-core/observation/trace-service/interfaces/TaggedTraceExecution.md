# Interface: TaggedTraceExecution

Trace 的执行归档条目及其绑定的标签。

## Extends

- [`ExecutionArchiveEntry`](../../execution-archive-service/interfaces/ExecutionArchiveEntry.md)

## Properties

### agentName?

```ts
readonly agentName?: string;
```

运行该执行的 Agent 名称。

#### Inherited from

[`ExecutionArchiveEntry`](../../execution-archive-service/interfaces/ExecutionArchiveEntry.md).[`agentName`](../../execution-archive-service/interfaces/ExecutionArchiveEntry.md#agentname)

### executionId

```ts
readonly executionId: string;
```

执行 id；主执行为 Trace id，子 Agent 执行为 `traceId:spanId`。

#### Inherited from

[`ExecutionArchiveEntry`](../../execution-archive-service/interfaces/ExecutionArchiveEntry.md).[`executionId`](../../execution-archive-service/interfaces/ExecutionArchiveEntry.md#executionid)

### input?

```ts
readonly input?: string;
```

执行的输入。

#### Inherited from

[`ExecutionArchiveEntry`](../../execution-archive-service/interfaces/ExecutionArchiveEntry.md).[`input`](../../execution-archive-service/interfaces/ExecutionArchiveEntry.md#input)

### output?

```ts
readonly output?: string | null;
```

执行的最终输出。

#### Inherited from

[`ExecutionArchiveEntry`](../../execution-archive-service/interfaces/ExecutionArchiveEntry.md).[`output`](../../execution-archive-service/interfaces/ExecutionArchiveEntry.md#output)

### platform?

```ts
readonly platform?: string;
```

上报该执行的平台或框架。

#### Inherited from

[`ExecutionArchiveEntry`](../../execution-archive-service/interfaces/ExecutionArchiveEntry.md).[`platform`](../../execution-archive-service/interfaces/ExecutionArchiveEntry.md#platform)

### status

```ts
readonly status: "failed" | "evaluating" | "passed" | "unscored";
```

执行的评分状态。

#### Inherited from

[`ExecutionArchiveEntry`](../../execution-archive-service/interfaces/ExecutionArchiveEntry.md).[`status`](../../execution-archive-service/interfaces/ExecutionArchiveEntry.md#status)

### tags

```ts
readonly tags: readonly ExecutionTag[];
```

与该执行绑定的标签；没有绑定时为空。

### taskId?

```ts
readonly taskId?: string;
```

执行所属的任务。

#### Inherited from

[`ExecutionArchiveEntry`](../../execution-archive-service/interfaces/ExecutionArchiveEntry.md).[`taskId`](../../execution-archive-service/interfaces/ExecutionArchiveEntry.md#taskid)

### timestamp

```ts
readonly timestamp: string;
```

开始时间，ISO 8601 UTC 字符串。

#### Inherited from

[`ExecutionArchiveEntry`](../../execution-archive-service/interfaces/ExecutionArchiveEntry.md).[`timestamp`](../../execution-archive-service/interfaces/ExecutionArchiveEntry.md#timestamp)

### toolCallErrorCount?

```ts
readonly toolCallErrorCount?: number;
```

以错误结束的工具调用数。

#### Inherited from

[`ExecutionArchiveEntry`](../../execution-archive-service/interfaces/ExecutionArchiveEntry.md).[`toolCallErrorCount`](../../execution-archive-service/interfaces/ExecutionArchiveEntry.md#toolcallerrorcount)

### traceId

```ts
readonly traceId: string;
```

包含该执行的 Trace。

#### Overrides

[`ExecutionArchiveEntry`](../../execution-archive-service/interfaces/ExecutionArchiveEntry.md).[`traceId`](../../execution-archive-service/interfaces/ExecutionArchiveEntry.md#traceid)
