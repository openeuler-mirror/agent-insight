# Interface: TraceEvidence

已冻结为制品的 Trace 版本。

## Properties

### artifact

```ts
readonly artifact: ArtifactRef;
```

保存冻结 Span 的制品，内容为 JSON 格式的 Trace 包。

### revision

```ts
readonly revision: string;
```

被冻结的版本；64 位十六进制字符。

### traceId

```ts
readonly traceId: string;
```

被冻结版本的 Trace id。
