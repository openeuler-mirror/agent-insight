# Function: inTeamSession()

```ts
function inTeamSession(session, span): boolean;
```

只有 Trace 内的后代才能继承缺失的会话。

## Parameters

### session

`string` \| `null` \| `undefined`

从团队负责人解析出的会话 ID；负责人携带相互矛盾的 ID 时为 `null`。

### span

[`ObservationSpan`](../../trace-service/interfaces/ObservationSpan.md)

要测试的 Span。

## Returns

`boolean`

Span 携带相同的会话 ID 或未携带任何会话 ID 时为 `true`；会话为 `null` 时始终为 `false`。
