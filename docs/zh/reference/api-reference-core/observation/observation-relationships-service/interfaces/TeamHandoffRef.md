# Interface: TeamHandoffRef

在团队运行的各执行之间交接的一条消息。

## Properties

### direction

```ts
direction: "unknown" | "send" | "receive";
```

记录的方向；缺失时，或该 Span 是记录的历史而非原生 Span 时，为 `unknown`。

### executionSpanId

```ts
executionSpanId: string;
```

发送或接收该消息的执行，以其 `invoke_agent` Span 表示。

### messageId

```ts
messageId: string;
```

消息的标识符。

### peer?

```ts
peer?: object;
```

任务和消息都相同的一对匹配的发送与接收中的另一端。

#### revision

```ts
revision: string;
```

#### spanId

```ts
spanId: string;
```

#### subject

```ts
subject: string;
```

#### traceId

```ts
traceId: string;
```

### revision

```ts
revision: string;
```

该 Trace 的归档版本。

### spanId

```ts
spanId: string;
```

携带该消息的 Span。

### subject

```ts
subject: string;
```

该执行的主体标识符。

### taskId?

```ts
taskId?: string;
```

消息所属的任务。

### traceId

```ts
traceId: string;
```

携带该消息的 Span 的 Trace ID。
