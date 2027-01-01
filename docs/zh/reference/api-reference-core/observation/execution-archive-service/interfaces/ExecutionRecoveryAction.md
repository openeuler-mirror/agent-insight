# Interface: ExecutionRecoveryAction

框架针对某个异常通告的恢复动作。

## Properties

### message?

```ts
readonly message?: string;
```

属于该动作的消息。

### type

```ts
readonly type: string;
```

框架上报的动作类型，例如 `notify_user` 或 `abort_stream`。
