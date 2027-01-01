# Function: matchesJiuwenSkillLoad()

```ts
function matchesJiuwenSkillLoad(span, skill): boolean;
```

判断一次 Skill 加载是否对应给定的 Skill 版本。

## Parameters

### span

[`ObservationSpan`](../interfaces/ObservationSpan.md)

加载 Skill 的 Span。

### skill

期望的 Skill；未给出的版本、摘要或内容哈希不参与比较。

#### contentSha256?

`string`

#### digest?

`string`

#### name

`string`

#### version

`number`

## Returns

`boolean`

该 Span 是已核验的 Skill 加载、名称匹配，且上报的版本、摘要和内容哈希都没有差异时为 `true`。
