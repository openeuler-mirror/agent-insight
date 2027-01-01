# Type Alias: RuntimeInteractionScope

```ts
type RuntimeInteractionScope = 
  | {
  kind: "agent-stream";
  streamId: string;
}
  | {
  kind: "generator";
  sessionId: string;
};
```

标识一次交互所属的对话。

## Union Members

### Type Literal

```ts
{
  kind: "agent-stream";
  streamId: string;
}
```

#### kind

```ts
kind: "agent-stream";
```

表示一次流式 Agent 运行。

#### streamId

```ts
streamId: string;
```

流式 Agent 运行的标识符。

### Type Literal

```ts
{
  kind: "generator";
  sessionId: string;
}
```

#### kind

```ts
kind: "generator";
```

表示一个 Skill 生成器会话。

#### sessionId

```ts
sessionId: string;
```

Skill 生成器会话的标识符。

## Remarks

`kind` 是判别字段：`agent-stream` 用 `streamId` 表示一次流式 Agent 运行，`generator` 用 `sessionId` 表示一个 Skill 生成器会话。
