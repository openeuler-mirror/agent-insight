# Interface: CollaborationNode

协作中的一个 Agent 会话。

## Properties

### message?

```ts
message?: string;
```

属于该节点的消息。

### name

```ts
name: string;
```

节点的展示名称。

### sessionId

```ts
sessionId: string;
```

节点所代表的会话。

### spanId?

```ts
spanId?: string;
```

会话解析到的 Span；只在解析结果唯一时出现。

### traceId?

```ts
traceId?: string;
```

会话解析到的 Trace；只对已解析的会话出现。

### traceResolution

```ts
traceResolution: string;
```

`resolved`、`unresolved`，会话匹配到多个执行时为 `ambiguous`。
