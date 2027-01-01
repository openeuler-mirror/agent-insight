# Function: isJiuwenSkillLoader()

```ts
function isJiuwenSkillLoader(span): boolean;
```

判断 Span 是否在加载 Skill。

## Parameters

### span

`Pick`\<[`ObservationSpan`](../interfaces/ObservationSpan.md), `"attributes"`\>

要检查属性的 Span。

## Returns

`boolean`

对 `kind` 为 `skill` 的九问 `skill_tool` 调用返回 `true`。
