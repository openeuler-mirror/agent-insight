# Interface: CollaborationSummary

协作列表中的一项。

## Properties

### collaborationId

```ts
collaborationId: string;
```

协作的 id。

### createdAt?

```ts
createdAt?: string;
```

创建时间，ISO 8601 字符串。

### eventCount

```ts
eventCount: number;
```

事件数；对 GoalPlus 协作是 Agent 会话数。

### sourceRef?

```ts
sourceRef?: string | null;
```

协作来源的引用。

### sourceType

```ts
sourceType: string;
```

框架上报的事件为 `reported`，GoalPlus 投影为 `goal-plus-semantic`。

### updatedAt?

```ts
updatedAt?: string;
```

最后修改时间，ISO 8601 字符串。
