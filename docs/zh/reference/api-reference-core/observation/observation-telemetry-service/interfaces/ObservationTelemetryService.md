# Interface: ObservationTelemetryService

按上报原样归档 OTLP 日志和指标。

## Remarks

调用方：`packages/core/observation/application/telemetry-ingestion.ts`。

## Methods

### recordLogs()

```ts
recordLogs(
   context, 
   logs, 
   envelope
): Promise<{
  frameworks: Readonly<Record<string, {
     received: number;
     sessions: readonly string[];
  }>>;
  received: number;
  sessions: readonly string[];
  status: "accepted";
}>;
```

归档一批 OTLP 日志。

#### Parameters

##### context

`WorkspaceContext`

调用上下文；携带调用方身份、项目与工作空间范围，以及可选的中止信号。

##### logs

readonly [`ObservedLog`](ObservedLog.md)[]

从 `envelope` 解析出的日志记录。

##### envelope

[`OtlpTelemetryEnvelope`](../type-aliases/OtlpTelemetryEnvelope.md)

解析出这些日志的已解码导出请求。

#### Returns

`Promise`\<\{
  `frameworks`: `Readonly`\<`Record`\<`string`, \{
     `received`: `number`;
     `sessions`: readonly `string`[];
  \}\>\>;
  `received`: `number`;
  `sessions`: readonly `string`[];
  `status`: `"accepted"`;
\}\>

受理结果；`received` 是日志条数，`sessions` 是去重后的会话 id，`frameworks` 是各框架的计数。

#### Throws

OBSERVATION_TELEMETRY_STORE_UNAVAILABLE - 归档无法写入；可重试。

#### Remarks

幂等：归档以信封摘要为键，因此同一信封不会存储两次。

#### Example

```ts
import type { ObservationTelemetryService } from './observation-telemetry-service';
import type { WorkspaceContext } from '../../foundation/common/context/call-context';

declare const service: ObservationTelemetryService;
declare const context: WorkspaceContext;
declare const logs: readonly import('./observation-telemetry-service').ObservedLog[];
declare const envelope: import('./observation-telemetry-service').OtlpTelemetryEnvelope;

const accepted = await service.recordLogs(context, logs, envelope);
console.log(accepted.received);
```

### recordMetrics()

```ts
recordMetrics(
   context, 
   metrics, 
   envelope
): Promise<{
  endpoint?: string;
  ignored: boolean;
  metrics: {
     counters: number;
     gauges: number;
     histograms: number;
  };
  model?: string;
  status: "accepted";
}>;
```

归档一批 OTLP 指标。

#### Parameters

##### context

`WorkspaceContext`

调用上下文；携带调用方身份、项目与工作空间范围，以及可选的中止信号。

##### metrics

readonly [`ObservedMetric`](ObservedMetric.md)[]

从 `envelope` 解析出的指标。

##### envelope

[`OtlpTelemetryEnvelope`](../type-aliases/OtlpTelemetryEnvelope.md)

解析出这些指标的已解码导出请求。

#### Returns

`Promise`\<\{
  `endpoint?`: `string`;
  `ignored`: `boolean`;
  `metrics`: \{
     `counters`: `number`;
     `gauges`: `number`;
     `histograms`: `number`;
  \};
  `model?`: `string`;
  `status`: `"accepted"`;
\}\>

受理结果；`gauges`、`counters` 和 `histograms` 按类型统计指标数，没有给出指标时 `ignored` 为 `true`。

#### Throws

OBSERVATION_TELEMETRY_STORE_UNAVAILABLE - 归档无法写入；可重试。

#### Remarks

幂等：归档以信封摘要为键，因此同一信封不会存储两次。
