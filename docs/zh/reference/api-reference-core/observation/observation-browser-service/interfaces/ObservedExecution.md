# Interface: ObservedExecution

观测浏览器中展示的一个已记录执行。

## Remarks

`fields` 为 `light` 时会去掉 `output` 和 `userFeedback`；`modelCalls` 和 `toolCalls` 从不出现在列表行中。

## Extends

- [`ExecutionArchiveEntry`](../../execution-archive-service/interfaces/ExecutionArchiveEntry.md)

## Properties

### agentLabel?

```ts
readonly agentLabel?: string;
```

评测实验选定的 Agent 标签；只在实验产生的 Trace 上出现。

### agentName?

```ts
readonly agentName?: string;
```

运行该执行的 Agent 名称。

#### Inherited from

[`ExecutionArchiveEntry`](../../execution-archive-service/interfaces/ExecutionArchiveEntry.md).[`agentName`](../../execution-archive-service/interfaces/ExecutionArchiveEntry.md#agentname)

### agents?

```ts
readonly agents?: readonly string[];
```

根 Agent 及其子 Agent 的名称。

### anomaly

```ts
readonly anomaly: "normal" | "detecting" | "abnormal";
```

检测到故障后为 `abnormal`，检测进行中为 `detecting`，其余情况为 `normal`。

### answerScore?

```ts
readonly answerScore?: number;
```

答案分数，取值 0 到 1；未评分时缺省。

### cost?

```ts
readonly cost?: number;
```

该执行上报的成本。

### executionId

```ts
readonly executionId: string;
```

执行 id；主执行为 Trace id，子 Agent 执行为 `traceId:spanId`。

#### Inherited from

[`ExecutionArchiveEntry`](../../execution-archive-service/interfaces/ExecutionArchiveEntry.md).[`executionId`](../../execution-archive-service/interfaces/ExecutionArchiveEntry.md#executionid)

### faultRecovered?

```ts
readonly faultRecovered?: boolean;
```

按 RAS 事件上报为 `true` 或 `false`；恢复结论未定时缺省。

### faultSeverity?

```ts
readonly faultSeverity?: string;
```

该任务 RAS 异常中的最高严重级别。

### faultType?

```ts
readonly faultType?: string;
```

该任务 RAS 事件中发现的故障类型。

### framework?

```ts
readonly framework?: string;
```

上报该执行的框架。

### input?

```ts
readonly input?: string;
```

执行的输入。

#### Inherited from

[`ExecutionArchiveEntry`](../../execution-archive-service/interfaces/ExecutionArchiveEntry.md).[`input`](../../execution-archive-service/interfaces/ExecutionArchiveEntry.md#input)

### inputTokens?

```ts
readonly inputTokens?: number;
```

模型输入的 token 数。

### isAnswerCorrect?

```ts
readonly isAnswerCorrect?: boolean;
```

答案分数不低于 0.8 时为 `true`；未评分时缺省。

### isSubagent

```ts
readonly isSubagent: boolean;
```

子 Agent 的执行为 `true`。

### label?

```ts
readonly label?: string;
```

执行的标签文本。

### latencyMs?

```ts
readonly latencyMs?: number;
```

时长，单位为毫秒。

### llmCalls?

```ts
readonly llmCalls?: number;
```

模型调用次数。

### model?

```ts
readonly model?: string;
```

回答该执行的模型；调用了多个模型时缺省。

### modelCalls?

```ts
readonly modelCalls?: readonly object[];
```

该执行的模型调用。

### modelTimeMs?

```ts
readonly modelTimeMs?: number;
```

模型调用花费的时间，单位为毫秒。

### name?

```ts
readonly name?: string;
```

该执行根 Span 的名称。

### observedIp?

```ts
readonly observedIp?: string;
```

接收该 Trace 时对方的公网 IP。

### output?

```ts
readonly output?: string | null;
```

执行的最终输出。

#### Inherited from

[`ExecutionArchiveEntry`](../../execution-archive-service/interfaces/ExecutionArchiveEntry.md).[`output`](../../execution-archive-service/interfaces/ExecutionArchiveEntry.md#output)

### outputTokens?

```ts
readonly outputTokens?: number;
```

模型输出的 token 数。

### ownership

```ts
readonly ownership: "user" | "system";
```

平台自有的执行为 `system`；其余为 `user`。

### platform?

```ts
readonly platform?: string;
```

上报该执行的平台或框架。

#### Inherited from

[`ExecutionArchiveEntry`](../../execution-archive-service/interfaces/ExecutionArchiveEntry.md).[`platform`](../../execution-archive-service/interfaces/ExecutionArchiveEntry.md#platform)

### rejudgeError?

```ts
readonly rejudgeError?: ApiError;
```

失败的重判任务的错误。

### rejudgeJobId?

```ts
readonly rejudgeJobId?: string;
```

重判任务的 id；保存了最终结果时出现。

### rejudgeState?

```ts
readonly rejudgeState?: ExecutionRejudgeState;
```

重判任务的状态。

### skills?

```ts
readonly skills?: readonly string[];
```

该执行加载过的去重 Skill。

### skillScore?

```ts
readonly skillScore?: number;
```

上报的 Skill 分数。

### skillTriggerRate?

```ts
readonly skillTriggerRate?: number;
```

目前不产出该字段。

### sourceKind?

```ts
readonly sourceKind?: string;
```

执行的接入来源，例如 `otlp`、`import` 或 `framework_upload`。

### spanCount?

```ts
readonly spanCount?: number;
```

属于该执行的 Span 数。

### spanId?

```ts
readonly spanId?: string;
```

子 Agent 执行的 Span id；主执行没有。

### status

```ts
readonly status: "failed" | "evaluating" | "passed" | "unscored";
```

执行的评分状态。

#### Inherited from

[`ExecutionArchiveEntry`](../../execution-archive-service/interfaces/ExecutionArchiveEntry.md).[`status`](../../execution-archive-service/interfaces/ExecutionArchiveEntry.md#status)

### subagentName?

```ts
readonly subagentName?: string;
```

子 Agent 的名称。

### subagentType?

```ts
readonly subagentType?: string;
```

子 Agent 的类型。

### tags?

```ts
readonly tags?: readonly ExecutionTag[];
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

### tokens?

```ts
readonly tokens?: number;
```

token 总数。

### toolCallCount?

```ts
readonly toolCallCount?: number;
```

工具调用次数。

### toolCallErrorCount?

```ts
readonly toolCallErrorCount?: number;
```

以错误结束的工具调用数。

#### Inherited from

[`ExecutionArchiveEntry`](../../execution-archive-service/interfaces/ExecutionArchiveEntry.md).[`toolCallErrorCount`](../../execution-archive-service/interfaces/ExecutionArchiveEntry.md#toolcallerrorcount)

### toolCalls?

```ts
readonly toolCalls?: readonly object[];
```

该执行的工具调用。

### toolTimeMs?

```ts
readonly toolTimeMs?: number;
```

工具调用花费的时间，单位为毫秒。

### traceHost?

```ts
readonly traceHost?: string;
```

上报该 Trace 的主机。

### traceId?

```ts
readonly traceId?: string;
```

包含该执行的 Trace。

#### Inherited from

[`ExecutionArchiveEntry`](../../execution-archive-service/interfaces/ExecutionArchiveEntry.md).[`traceId`](../../execution-archive-service/interfaces/ExecutionArchiveEntry.md#traceid)

### traceRevision?

```ts
readonly traceRevision?: string;
```

Trace 的版本，64 位十六进制字符。

### traceStatus

```ts
readonly traceStatus: TraceStatus;
```

Trace 的生命周期状态。

### traceUser?

```ts
readonly traceUser?: string;
```

Trace 所属的用户。

### userFeedback?

```ts
readonly userFeedback?: ObservationValue;
```

为该执行存储的反馈；可以是任意 JSON 值。
