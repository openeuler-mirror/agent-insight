# Interface: TeamRunEvidence

在某一版本读取到的一次团队运行的执行和交接。

## Properties

### conflicts

```ts
conflicts: number;
```

无法归属到任何执行的 Span 数。

### executions

```ts
executions: TeamExecutionRef[];
```

当前页的执行；`view` 为 `handoffs` 时为空。

### executionsTotal

```ts
executionsTotal: number;
```

符合主体筛选条件的执行数，分页之前的数量。

### handoffs

```ts
handoffs: TeamHandoffRef[];
```

当前页的交接；`view` 为 `executions` 时为空。

### handoffsTotal

```ts
handoffsTotal: number;
```

符合主体筛选条件的交接数，分页之前的数量。

### incomplete

```ts
incomplete: boolean;
```

负责人或某个成员 Trace 仍在索引、任务的成员执行多于已读取的数量，或有 Span 无法归属时为 `true`。

### nextCursor?

```ts
nextCursor?: number;
```

下一页的偏移量；没有更多行时不存在。

### revision

```ts
revision: string;
```

对运行的成员、执行、交接和冲突状态计算的摘要；其中任何一项变化时它随之变化。

### traceId

```ts
traceId: string;
```

团队负责人的 Trace ID。

### traceRevision

```ts
traceRevision: string;
```

负责人 Trace 的归档版本。
