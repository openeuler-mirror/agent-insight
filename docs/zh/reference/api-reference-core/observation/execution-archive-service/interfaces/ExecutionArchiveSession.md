# Interface: ExecutionArchiveSession

一个已记录执行的消息和 Trace 节点。

## Properties

### executionId

```ts
readonly executionId: string;
```

会话所属的执行。

### interactions

```ts
readonly interactions: readonly object[];
```

该执行的消息，按时间排序。

### traceNodes

```ts
readonly traceNodes: readonly object[];
```

归档以节点形式展示的执行 Span。
