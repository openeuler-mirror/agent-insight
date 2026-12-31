# Interface: RasTaskSummary

一个任务的 RAS 汇总状态。

## Properties

### abortedStream

```ts
readonly abortedStream: boolean;
```

有 `abort_stream` 动作被通告时为 `true`。

### actionTypes

```ts
readonly actionTypes: readonly string[];
```

各事件通告的恢复动作。

### anomalyCount

```ts
readonly anomalyCount: number;
```

任务报告的 `anomaly` 类型 RAS 事件数。

### count

```ts
readonly count: number;
```

该任务的事件数。

### hasFault

```ts
readonly hasFault: boolean;
```

有异常被上报时为 `true`。

### kinds

```ts
readonly kinds: readonly string[];
```

该任务去重后的异常类型。

### latestTs

```ts
readonly latestTs: string | null;
```

最新事件的时间，ISO 8601 字符串；任务没有事件时为 `null`。

### maxSeverity

```ts
readonly maxSeverity: string | null;
```

异常中的最高严重级别；没有异常时为 `null`。

### recoveryOutcome

```ts
readonly recoveryOutcome: "none" | "failed" | "unknown" | "success";
```

恢复尚未开始时为 `none`，动作结果上报的结论为 `success` 或 `failed`，无法判定时为 `unknown`。

### recoveryStarted

```ts
readonly recoveryStarted: boolean;
```

有恢复动作被通告时为 `true`。

### summaries

```ts
readonly summaries: readonly string[];
```

去重后的异常摘要；最多 3 条。
