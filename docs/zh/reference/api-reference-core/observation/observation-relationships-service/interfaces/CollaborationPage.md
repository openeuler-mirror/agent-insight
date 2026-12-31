# Interface: CollaborationPage

协作的一页。

## Properties

### automaticEvents

```ts
automaticEvents: CollaborationEvent[];
```

从 Trace 派生的事件；对上报的协作恒为空。

### collaborationId

```ts
collaborationId: string;
```

协作的 id；对从 Trace 派生的协作，这就是 Trace id。

### events

```ts
events: CollaborationEvent[];
```

框架上报的事件，按接收顺序排列。

### nextOffset

```ts
nextOffset: number | null;
```

下一页的偏移量；已是最后一页时为 `null`。

### nodes

```ts
nodes: CollaborationNode[];
```

参与本页事件的会话。

### resolutionComplete

```ts
resolutionComplete: boolean;
```

本页的每个会话都解析到 Trace 时为 `true`。

### total

```ts
total: number;
```

协作的事件总数。
