# Interface: TelemetryIngestionService

把 OTLP 导出请求路由到其信号对应的接入入口。

## Remarks

调用方：`apps/server/src/controllers/observation/observation-otlp.ts`、`apps/server/src/controllers/observation/observation-ingest.ts`。

## Methods

### ingestOtlp()

```ts
ingestOtlp(context, input): Promise<
  | AcceptedOtlpTraces
  | {
  endpoint?: string;
  ignored: boolean;
  metrics: {
     counters: number;
     gauges: number;
     histograms: number;
  };
  model?: string;
  status: "accepted";
}
  | object & object
| undefined>;
```

按信号类型接入一次 OTLP 导出请求。

#### Parameters

##### context

`WorkspaceContext`

调用上下文；携带调用方身份、项目与工作空间范围，以及可选的中止信号。

##### input

[`OtlpIngestionRequest`](OtlpIngestionRequest.md)

导出请求，包含信号、请求体、传输格式属性和可选的幂等键。

#### Returns

`Promise`\<
  \| [`AcceptedOtlpTraces`](../../trace-service/interfaces/AcceptedOtlpTraces.md)
  \| \{
  `endpoint?`: `string`;
  `ignored`: `boolean`;
  `metrics`: \{
     `counters`: `number`;
     `gauges`: `number`;
     `histograms`: `number`;
  \};
  `model?`: `string`;
  `status`: `"accepted"`;
\}
  \| `object` & `object`
  \| `undefined`\>

`traces` 返回 Trace 受理结果，导出中没有 Span 时为 `undefined`；`logs` 和 `metrics` 返回归档受理结果，日志中带有上下文或协作事件时设置 `observationEventsAccepted`。

#### Throws

TRACE_INVALID_OTLP - Trace 请求体无法解码，或某个 Span 不合法。

TRACE_PAYLOAD_TOO_LARGE - 解码后的 Trace 请求体超过 `input.wire.maxBytes`。

TRACE_RECEIPT_CONFLICT - 该 key 已用于内容不同的 Trace 批次。

OBSERVATION_TRACE_DELETED - 导出数据包含已删除的 Trace。

OBSERVATION_TELEMETRY_INVALID - 日志或指标请求体无法解码或解析。

OBSERVATION_TELEMETRY_TOO_LARGE - 解码后的日志或指标请求体超过 `input.wire.maxBytes`。

OBSERVATION_CLAUDE_CONTEXT_LIMIT - 某个会话的上下文条目超过了 512 条的上限。

OBSERVATION_FRAMEWORK_INVALID - 日志中的上下文条目格式不合法。

OBSERVATION_RELATIONSHIP_INGEST_INVALID - 日志中的协作事件或会话绑定格式不合法。

OBSERVATION_RELATIONSHIP_INGEST_UNAVAILABLE - 日志中含有协作事件，但没有配置协作存储。

OBSERVATION_TELEMETRY_STORE_UNAVAILABLE - 日志或指标归档无法写入；可重试。

TRACE_INVALID_SPANS - 框架日志产生了不合法的 Span。

TRACE_ARTIFACT_UNAVAILABLE - 批次无法存储。

TRACE_STORAGE_UNAVAILABLE - 事务存储未提交；可重试。

#### Remarks

幂等：只有 Trace 使用 `input.key`；日志和指标以信封摘要为键。
REST 对应接口：`POST /v1/projects/{projectId}/observation/otlp/v1/traces`、`POST /v1/projects/{projectId}/observation/otlp/v1/logs`、`POST /v1/projects/{projectId}/observation/otlp/v1/metrics`。

#### Example

```ts
import type { TelemetryIngestionService } from './telemetry-ingestion-service';
import type { WorkspaceContext } from '../../foundation/common/context/call-context';

declare const service: TelemetryIngestionService;
declare const context: WorkspaceContext;

const accepted = await service.ingestOtlp(context, {
  signal: 'metrics',
  content: new Uint8Array(64),
  wire: { media: 'json', compression: 'identity', maxBytes: 4194304 },
});
```
