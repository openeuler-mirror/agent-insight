# Type Alias: ReadTraceExecutionIdentity

```ts
type ReadTraceExecutionIdentity = (context, traceIds?) => Promise<readonly object[]>;
```

读取评测实验为其 Trace 指定的 Agent 身份。

## Parameters

### context

`WorkspaceContext`

调用上下文；携带调用方身份、项目范围，以及可选的中止信号。

### traceIds?

readonly `string`[]

要解析的 Trace id；缺省时为全部已知的 Trace。

## Returns

`Promise`\<readonly `object`[]\>

Agent id 和输入都唯一的 Trace 各一项；身份冲突的 Trace 不计入。
