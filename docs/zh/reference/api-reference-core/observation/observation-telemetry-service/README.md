# observation-telemetry-service

定义归档 OTLP 日志和指标的契约。

## Interfaces

| Interface | Description |
| ------ | ------ |
| [ObservationTelemetryService](interfaces/ObservationTelemetryService.md) | 按上报原样归档 OTLP 日志和指标。 |
| [ObservedLog](interfaces/ObservedLog.md) | 一条 OTLP 日志记录。 |
| [ObservedMetric](interfaces/ObservedMetric.md) | 一个 OTLP 指标。 |

## Type Aliases

| Type Alias | Description |
| ------ | ------ |
| [OtlpTelemetryEnvelope](type-aliases/OtlpTelemetryEnvelope.md) | 解析出日志或指标的、已解码的 OTLP 导出请求。 |
