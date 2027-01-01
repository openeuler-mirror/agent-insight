# Interface: ExecutionArchiveReliability

一个执行的可靠性证据。

## Properties

### anomalyCount

```ts
readonly anomalyCount: number;
```

异常事件数。

### anomalyStatus

```ts
readonly anomalyStatus: string;
```

存在异常事件时为 `detected`；否则为执行的异常状态，例如 `normal` 或 `abnormal`。

### executionId

```ts
readonly executionId: string;
```

证据所属的执行。

### faults

```ts
readonly faults: readonly object[];
```

每个异常事件一项。

### lifecycleStatus

```ts
readonly lifecycleStatus: string;
```

执行的 Trace 状态。

### markers?

```ts
readonly markers?: readonly ExecutionReliabilityMarker[];
```

按时间排序的异常事件；没有事件时为空。

### summary

```ts
readonly summary: object;
```

执行的故障与恢复结论。

#### faultDetected

```ts
readonly faultDetected: boolean;
```

检测到了异常。

#### finalOutcome

```ts
readonly finalOutcome: string;
```

执行的 Trace 状态。

#### mitigationTriggered

```ts
readonly mitigationTriggered: boolean;
```

有恢复动作被通告。

#### recovered

```ts
readonly recovered: boolean;
```

恢复以成功结束。
