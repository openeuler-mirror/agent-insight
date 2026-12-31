# Type Alias: DiagnosisOptimizationEvent

```ts
type DiagnosisOptimizationEvent = 
  | {
  kind: "tool";
  path?: string;
  sequence: number;
  status: "completed" | "error";
  tool: string;
}
  | {
  files: object[];
  kind: "files";
  sequence: number;
}
  | {
  kind: "verification";
  sequence: number;
  verification: SkillDraftVerification;
}
  | {
  kind: "behavior";
  sequence: number;
  status: "running";
}
  | {
  kind: "behavior";
  result: CandidateRetest;
  sequence: number;
  status: "completed";
}
  | {
  kind: "behavior";
  reason: "no-source" | "static-check-failed" | "team-required";
  sequence: number;
  status: "skipped";
}
  | {
  error: ApiError;
  kind: "behavior";
  sequence: number;
  status: "failed";
};
```

优化运行中的一个事件。

## Remarks

`tool` 记录一次工具调用及其路径和状态；`files` 列出被新增、更新或删除的文件；`verification` 报告对草稿的静态检查。
`behavior` 报告行为复测：`running` 表示进行中，`completed` 附带复测结果，`skipped` 附带原因，`failed` 附带错误。
`sequence` 为运行中的事件编号，从 1 开始。
