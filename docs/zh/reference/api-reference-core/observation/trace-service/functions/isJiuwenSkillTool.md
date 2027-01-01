# Function: isJiuwenSkillTool()

```ts
function isJiuwenSkillTool(span): boolean;
```

判断 Span 是否是九问的 `skill_tool` 调用。

## Parameters

### span

`Pick`\<[`ObservationSpan`](../interfaces/ObservationSpan.md), `"attributes"`\>

要检查属性的 Span。

## Returns

`boolean`

`gen_ai.tool.name` 为 `skill_tool` 且该 Span 是九问 Span 时为 `true`。
