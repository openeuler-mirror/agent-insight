# Interface: RasTaskFaultSummary

一个任务的异常计数。

## Properties

### anomalyCount

```ts
readonly anomalyCount: number;
```

任务报告的 `anomaly` 类型 RAS 事件数。

### hasFault

```ts
readonly hasFault: boolean;
```

至少报告了一个异常时为 `true`。
