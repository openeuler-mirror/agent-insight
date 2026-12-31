# Interface: CollaborationBindingInput

框架上报的会话绑定。

## Properties

### collaborationId

```ts
readonly collaborationId: string;
```

会话所属的协作。

### eventClock?

```ts
readonly eventClock?: "unknown" | "source_session" | "synchronized";
```

该会话事件时间所依据的时钟；未给出时为 `unknown`。

### sessionId

```ts
readonly sessionId: string;
```

被上报的会话。

### traceSessionId

```ts
readonly traceSessionId: string;
```

被上报的会话绑定到的 Trace 会话。
