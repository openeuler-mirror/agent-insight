# Interface: ExecutionReliabilityMarker

执行的一个异常事件及其恢复动作和结果。

## Properties

### actions

```ts
readonly actions: readonly ExecutionRecoveryAction[];
```

该事件通告的恢复动作。

### anchor?

```ts
readonly anchor?: ExecutionReliabilityAnchor;
```

事件所指的 Trace 位置；事件不带锚点时缺省。

### id

```ts
readonly id: string;
```

事件 id；服务端分配的 UUID。

### kind

```ts
readonly kind: string;
```

异常类型；没有上报时为 `unknown`。

### occurredAt

```ts
readonly occurredAt: string;
```

事件时间，ISO 8601 字符串。

### results

```ts
readonly results: readonly ExecutionRecoveryResult[];
```

各动作上报的结果。

### severity

```ts
readonly severity: string;
```

异常的严重级别；没有上报时为 `low`。

### summary?

```ts
readonly summary?: string;
```

异常摘要。
