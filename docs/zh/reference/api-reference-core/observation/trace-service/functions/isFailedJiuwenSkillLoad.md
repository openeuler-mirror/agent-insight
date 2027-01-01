# Function: isFailedJiuwenSkillLoad()

```ts
function isFailedJiuwenSkillLoad(span, parsedResult?): boolean;
```

判断一次 Skill 加载是否以失败结束。

## Parameters

### span

`Pick`\<[`ObservationSpan`](../interfaces/ObservationSpan.md), `"attributes"`\>

要检查属性的 Span；必须是 Skill 加载 Span。

### parsedResult?

`Record`\<`string`, `unknown`\>

调用方已经解析的工具结果；从 Span 属性中读取结果时缺省。

## Returns

`boolean`

Span 上报了错误，或工具结果上报 `success: false` 或错误时为 `true`。
