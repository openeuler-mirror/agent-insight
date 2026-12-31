# Interface: ExecutionReliabilityAnchor

可靠性标记所指的 Trace 位置。

## Properties

### callId?

```ts
readonly callId?: string;
```

标记所指的模型调用。

### channel?

```ts
readonly channel?: string;
```

为该标记上报的投递渠道。

### messageId?

```ts
readonly messageId?: string;
```

标记所指的消息。

### partId?

```ts
readonly partId?: string;
```

标记所指消息中的部分。

### spanId?

```ts
readonly spanId?: string;
```

标记所指的 Span。
