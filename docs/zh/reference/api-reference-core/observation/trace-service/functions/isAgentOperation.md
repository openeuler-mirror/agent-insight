# Function: isAgentOperation()

```ts
function isAgentOperation(span): boolean;
```

判断 Span 是否记录了 Agent 操作。

## Parameters

### span

`Pick`\<[`ObservationSpan`](../interfaces/ObservationSpan.md), `"attributes"`\>

要检查属性的 Span。

## Returns

`boolean`

`gen_ai.operation.name` 为 `invoke_agent`、`execute_agent` 或 `create_agent` 时为 `true`。
