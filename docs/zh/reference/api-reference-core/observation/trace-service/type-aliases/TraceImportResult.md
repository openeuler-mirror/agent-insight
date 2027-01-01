# Type Alias: TraceImportResult

```ts
type TraceImportResult = LegacyTraceImportResult | SpanTraceImportResult;
```

导入 Trace 包文件的结果。

## Remarks

`version: 2` 的文件保存 Span，对应含 `spanCount` 的成员。
`version: 1` 的文件保存执行树，对应含 `executionCount` 和 `subagentCount` 的成员。
`rootExecutionId` 是导入后 Trace 的 id；它由文件内容派生，与来源 Trace 的 id 不同。
