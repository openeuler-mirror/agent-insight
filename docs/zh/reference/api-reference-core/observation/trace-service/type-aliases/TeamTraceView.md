# Type Alias: TeamTraceView

```ts
type TeamTraceView = object & (
  | {
  revision: string;
  sourceTraceId: string;
  spans: readonly ObservationSpan[];
  state: "native";
}
  | {
  reason?: "limit" | "multiple" | "mismatch";
  state: "history" | "pending" | "conflict" | "unavailable";
});
```

只读展示。traceRevision 仍是所有操作使用的归档标识。

## Type Declaration

### traceId

```ts
readonly traceId: string;
```

被请求 Trace 的标识符。

### traceRevision

```ts
readonly traceRevision: string;
```

被请求 Trace 的归档标识；对该 Trace 的所有操作都使用它。

## Remarks

`state` 是判别字段：`native` 展示团队运行合并后的 Span，`history` 回退到负责人 Trace 的记录历史，`pending`、`conflict` 和 `unavailable` 说明为什么不展示合并视图；`reason` 进一步说明回退的原因。
