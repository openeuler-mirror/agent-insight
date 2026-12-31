# Interface: OtlpTraceIntake

受理 OTLP Trace 导出，不拒绝空导出。

## Remarks

调用方：`packages/core/observation/application/telemetry-ingestion.ts`、`packages/core/observation/adapters/langfuse-trace-intake.ts`、`packages/core/evaluation/adapters/evaluator-trace.ts`。

## Methods

### acceptOtlpExport()

```ts
acceptOtlpExport(
   context, 
   content, 
   key?, 
   wire?, 
   metadata?
): Promise<AcceptedOtlpTraces | undefined>;
```

把一次 OTLP Trace 导出作为一个批次受理，并返回回执。

#### Parameters

##### context

`WorkspaceContext`

调用上下文；携带调用方身份、项目与工作空间范围，以及可选的中止信号。

##### content

`Uint8Array`

原始 OTLP 请求体；JSON 或 protobuf，可选 gzip 压缩。

##### key?

`string`

幂等键；缺省时为内容摘要。

##### wire?

[`OtlpWireFormat`](OtlpWireFormat.md)

请求体的媒体类型、压缩方式和大小上限；缺省时按未压缩的 JSON 读取。

##### metadata?

[`OtlpIntakeMetadata`](OtlpIntakeMetadata.md)

随批次存储的观测信息。

#### Returns

`Promise`\<[`AcceptedOtlpTraces`](AcceptedOtlpTraces.md) \| `undefined`\>

回执及 Span 统计；导出数据解码后没有 Span 时为 `undefined`。

#### Throws

TRACE_INVALID_OTLP - 请求体无法解码，或某个 Span 不合法。

TRACE_PAYLOAD_TOO_LARGE - 解码后的请求体超过 `wire.maxBytes`。

TRACE_RECEIPT_CONFLICT - 该 key 已用于内容不同的批次。

OBSERVATION_TRACE_DELETED - 导出数据包含已删除的 Trace。

TRACE_ARTIFACT_UNAVAILABLE - 批次无法存储。

TRACE_STORAGE_UNAVAILABLE - 事务存储未提交；可重试。

#### Remarks

幂等：同一个 `key` 配合相同的字节会返回已有回执，不论其状态。
REST 对应接口：`POST /v1/projects/{projectId}/observation/otlp/v1/traces`、`POST /v1/projects/{projectId}/observation/langfuse/api/public/otel/v1/traces`。
