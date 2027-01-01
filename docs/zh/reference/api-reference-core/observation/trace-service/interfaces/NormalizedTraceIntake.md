# Interface: NormalizedTraceIntake

受理框架适配器已经标准化的 Span。

## Remarks

调用方：`packages/core/observation/application/telemetry-ingestion.ts`、`packages/core/observation/application/stored-framework-intake.ts`、`packages/core/evaluation/adapters/evaluator-trace.ts`。

## Methods

### acceptSpans()

```ts
acceptSpans(
   context, 
   spans, 
   namespace?, 
   metadata?
): Promise<TraceBatchReceipt>;
```

把已标准化的 Span 作为一个批次受理。

#### Parameters

##### context

`WorkspaceContext`

调用上下文；携带调用方身份、项目与工作空间范围，以及可选的中止信号。

##### spans

readonly [`ObservationSpan`](ObservationSpan.md)[]

标准化的 Span；至少一个。

##### namespace?

`string`

派生回执键的前缀，用来区分不同适配器的批次。

##### metadata?

[`OtlpIntakeMetadata`](OtlpIntakeMetadata.md)

随批次存储的观测信息。

#### Returns

`Promise`\<[`TraceBatchReceipt`](TraceBatchReceipt.md)\>

批次的回执；新批次的状态为 `accepted`。

#### Throws

TRACE_INVALID_SPANS - `spans` 为空、某个 Span 不合法，或 id 相同的两个 Span 内容不一致。

OBSERVATION_TRACE_DELETED - 批次包含已删除的 Trace。

TRACE_ARTIFACT_UNAVAILABLE - 批次无法存储。

TRACE_STORAGE_UNAVAILABLE - 事务存储未提交；可重试。

#### Remarks

幂等：不需要键；回执键由 `namespace` 和内容摘要派生，因此相同的输入只存储一次。
REST 对应接口：`POST /v1/projects/{projectId}/observation/logs`。
