# Interface: CollaborationEvent

两个 Agent 会话之间的一次交接。

## Properties

### content?

```ts
content?: string;
```

交接的内容。

### description

```ts
description: string;
```

交接的描述。

### eventId

```ts
eventId: string;
```

事件 id。

### fromAnchor

```ts
fromAnchor: object;
```

事件在发起会话的 Trace 中的位置。

#### candidates?

```ts
candidates?: unknown[];
```

锚点有歧义时的候选 Span。

#### message?

```ts
message?: string;
```

锚点所指的消息。

#### orderIndex?

```ts
orderIndex?: number;
```

事件在其来源内的顺序。

#### position?

```ts
position?: object;
```

锚点所指交互的位置。

##### position.interactionIndex

```ts
interactionIndex: number;
```

#### spanId?

```ts
spanId?: string;
```

锚点解析到的 Span。

#### status

```ts
status: string;
```

`not_provided`、`waiting_trace`、`confirmed`、`ambiguous` 或 `not_found`。

### fromLocator?

```ts
fromLocator?: unknown;
```

事件在发起会话内的定位信息，按上报原样保留。

### fromSessionId

```ts
fromSessionId: string;
```

发起交接的会话。

### observedAt?

```ts
observedAt?: string;
```

观察到交接的时间，ISO 8601 字符串。

### receivedAt?

```ts
receivedAt?: string;
```

接收到交接的时间，ISO 8601 字符串。

### sources

```ts
sources: string[];
```

事件的来源，例如 `trace`、`reported` 或 `goal-plus-semantic`。

### toSessionId

```ts
toSessionId: string;
```

接收交接的会话。
