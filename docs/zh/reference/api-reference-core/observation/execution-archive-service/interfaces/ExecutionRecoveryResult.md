# Interface: ExecutionRecoveryResult

一个恢复动作的结果。

## Properties

### action

```ts
readonly action: string;
```

被执行的动作。

### channel?

```ts
readonly channel?: string;
```

动作的投递渠道。

### deliveryMessageId?

```ts
readonly deliveryMessageId?: string;
```

投递该动作的消息 id。

### error?

```ts
readonly error?: string;
```

失败动作上报的错误。

### message?

```ts
readonly message?: string;
```

为该结果上报的消息。

### occurredAt

```ts
readonly occurredAt: string;
```

结果的时间，ISO 8601 字符串。

### ok

```ts
readonly ok: boolean;
```

动作成功时为 `true`；`failed` 阶段恒为 `false`。

### phase?

```ts
readonly phase?: "failed" | "terminating";
```

只在上报的阶段为 `terminating` 或 `failed` 时出现。
