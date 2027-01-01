# Function: teamSessionId()

```ts
function teamSessionId(span?): string | null | undefined;
```

投影和评分共用同一个会话标识。缺失的 ID 可以。
在派发路径上继承（undefined），但相互矛盾的 ID 不能继承（null）。

## Parameters

### span?

[`ObservationSpan`](../../trace-service/interfaces/ObservationSpan.md)

被读取 `gen_ai.conversation.id`、`agentteam.session.id` 和旧版 `task.id` 属性的 Span。

## Returns

`string` \| `null` \| `undefined`

会话 ID；Span 未携带时为 `undefined`，携带相互矛盾的 ID 时为 `null`。

## Remarks

调用方：本文件中的 `inTeamSession` 和 `teamDispatches`、`packages/core/observation/application/team-evidence.ts`、`packages/core/evaluation/adapters/device-execution.ts`、`extensions/evaluation/evaluators/trajectory-judges/team-executions.ts`。
