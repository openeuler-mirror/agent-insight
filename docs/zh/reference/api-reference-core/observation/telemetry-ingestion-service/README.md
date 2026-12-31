# telemetry-ingestion-service

定义把 OTLP 导出请求路由到 Trace、日志和指标接入的契约。

## Interfaces

| Interface | Description |
| ------ | ------ |
| [OtlpIngestionRequest](interfaces/OtlpIngestionRequest.md) | HTTP 入口读完请求体之后的一次 OTLP 导出请求。 |
| [TelemetryIngestionService](interfaces/TelemetryIngestionService.md) | 把 OTLP 导出请求路由到其信号对应的接入入口。 |
