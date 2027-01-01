# Type Alias: SkillFlow

```ts
type SkillFlow = 
  | {
  parsed: false;
}
  | {
  flow: SkillWorkflowDefinition;
  mermaidCode: string;
  parsed: true;
  parsedAt: string;
};
```

Skill 版本已存储的工作流。

## Remarks

版本没有已存储的工作流时 `parsed` 为 `false`；否则 `parsedAt` 是最近一次解析的时间（ISO 8601 UTC 字符串），`flow` 是工作流，`mermaidCode` 是同一工作流的 Mermaid 流程图。
