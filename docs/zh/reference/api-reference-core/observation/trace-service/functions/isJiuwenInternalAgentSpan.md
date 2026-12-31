# Function: isJiuwenInternalAgentSpan()

```ts
function isJiuwenInternalAgentSpan(span): boolean;
```

判断 Span 是否是九问团队运行的内部 Agent Span。

## Parameters

### span

[`ObservationSpan`](../interfaces/ObservationSpan.md)

要检查的 Span。

## Returns

`boolean`

对主体为主 Agent 的非根子 Span，或带主体 id 的任务迭代返回 `true`。
