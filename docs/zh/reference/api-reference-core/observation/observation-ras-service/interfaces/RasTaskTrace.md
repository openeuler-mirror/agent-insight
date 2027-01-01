# Interface: RasTaskTrace

上报过 RAS 事件的任务及其匹配到的执行。

## Properties

### abortedStream

```ts
readonly abortedStream: boolean;
```

有 `abort_stream` 动作被通告时为 `true`。

### agentName

```ts
readonly agentName: string | null;
```

运行该执行的 Agent 名称。

### anomalyKind

```ts
readonly anomalyKind: string;
```

该任务的第一个异常类型；没有异常时为空字符串。

### clientId

```ts
readonly clientId: string | null;
```

主实现不上报该字段；为 `null`。

### completedAt

```ts
readonly completedAt: string | null;
```

主实现不上报该字段；为 `null`。

### eventCount

```ts
readonly eventCount: number;
```

该任务的事件数。

### executionId

```ts
readonly executionId: string;
```

与该任务匹配的执行。

### framework

```ts
readonly framework: string | null;
```

上报该执行的框架。

### hasFault

```ts
readonly hasFault: boolean;
```

有异常被上报时为 `true`。

### hostIp

```ts
readonly hostIp: string | null;
```

主实现不上报该字段；为 `null`。

### hostName

```ts
readonly hostName: string | null;
```

主实现不上报该字段；为 `null`。

### latestTs

```ts
readonly latestTs: string;
```

最新事件的时间，ISO 8601 字符串。

### observedIp

```ts
readonly observedIp: string | null;
```

主实现不上报该字段；为 `null`。

### platform

```ts
readonly platform: string | null;
```

上报该执行的平台。

### recoveryOutcome

```ts
readonly recoveryOutcome: "none" | "failed" | "unknown" | "success";
```

恢复的结论。

### recoveryStarted

```ts
readonly recoveryStarted: boolean;
```

有恢复动作被通告时为 `true`。

### severity

```ts
readonly severity: string | null;
```

异常中的最高严重级别。

### summary

```ts
readonly summary: string | null;
```

该任务的第一个异常摘要。

### taskId

```ts
readonly taskId: string;
```

上报这些事件的任务。

### traceStatus

```ts
readonly traceStatus: "failed" | "running" | "success";
```

按上报原样返回 `success` 或 `running`；其余 Trace 状态一律为 `failed`。

### traceStatusReason

```ts
readonly traceStatusReason: string;
```

执行上报的 Trace 状态。
