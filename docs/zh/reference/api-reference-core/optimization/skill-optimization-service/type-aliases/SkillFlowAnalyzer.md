# Type Alias: SkillFlowAnalyzer

```ts
type SkillFlowAnalyzer = (context, content) => Promise<
  | Extract<SkillFlow, {
  parsed: true;
}>
| undefined>;
```

从 Skill 的内容解析出工作流。

## Parameters

### context

`WorkspaceContext`

调用上下文；携带调用方身份、项目与工作空间范围，以及可选的中止信号。

### content

`string`

要分析的 Skill 文本。

## Returns

`Promise`\<
  \| `Extract`\<[`SkillFlow`](SkillFlow.md), \{
  `parsed`: `true`;
\}\>
  \| `undefined`\>

解析出的工作流；内容中没有可识别的工作流时为 `undefined`。

## Remarks

调用方：由服务端注入 `SkillCatalogService.parseFlow`；未配置模型时缺省。
