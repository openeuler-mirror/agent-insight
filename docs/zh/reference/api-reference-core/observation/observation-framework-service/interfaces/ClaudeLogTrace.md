# Interface: ClaudeLogTrace

`Claude Code` 会话第一个 Span 的 Trace 位置。

## Properties

### sessionId

```ts
readonly sessionId: string;
```

`Claude Code` 会话。

### spanId

```ts
readonly spanId: string;
```

该会话在 Trace 中的第一个 Span。

### startTimeUnixNano

```ts
readonly startTimeUnixNano: string;
```

该 Span 的开始时间，以十进制字符串表示的 Unix 纳秒。

### traceId

```ts
readonly traceId: string;
```

包含该会话的 Trace。
