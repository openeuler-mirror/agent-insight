# Function: belongsToJiuwenAgent()

```ts
function belongsToJiuwenAgent(
   load, 
   agent, 
   single, 
   linked?
): boolean;
```

判断一次 Skill 加载是否属于某个 Agent Span。

## Parameters

### load

[`ObservationSpan`](../interfaces/ObservationSpan.md)

加载 Skill 的 Span。

### agent

[`ObservationSpan`](../interfaces/ObservationSpan.md)

可能拥有该加载的 Agent Span。

### single

`boolean`

按单 Agent 运行处理 Trace 时为 `true`；此时 Agent 没有主体 id 就不比较主体 id。

### linked?

`boolean` = `true`

加载已通过父链挂到该 Agent 下时为 `true`；缺省为 `true`。

## Returns

`boolean`

归属未解析，或加载未建立关联且带父 Span 时为 `false`；其余情况由主体 id 决定。
