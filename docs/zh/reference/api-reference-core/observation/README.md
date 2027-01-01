# observation 模块 API 参考

## Modules

| Module | Description |
| ------ | ------ |
| [collector-integration-service](collector-integration-service/README.md) | 定义把 Langfuse 兼容端点和 OpenCode Skill 同步接入观测模块的契约。 |
| [execution-archive-service](execution-archive-service/README.md) | 定义执行归档的契约，涵盖已记录的执行、其会话和可靠性证据。 |
| [observation-browser-service](observation-browser-service/README.md) | 定义观测浏览器的契约：执行列表、Agent、看板、集群分析和执行编辑。 |
| [observation-framework-service](observation-framework-service/README.md) | 定义以交互轮次上传框架会话、以及补充 `Claude Code` 上下文的契约。 |
| [observation-ras-service](observation-ras-service/README.md) | 定义记录和汇总任务 RAS 事件的契约。 |
| [observation-relationships-service](observation-relationships-service/README.md) | 定义 Agent 会话之间协作的契约：从 Trace 派生的事件、框架上报的事件，以及 GoalPlus 投影。 |
| [observation-telemetry-service](observation-telemetry-service/README.md) | 定义归档 OTLP 日志和指标的契约。 |
| [observation-version-service](observation-version-service/README.md) | 定义观测浏览器版本对比的数据类型。 |
| [telemetry-ingestion-service](telemetry-ingestion-service/README.md) | 定义把 OTLP 导出请求路由到 Trace、日志和指标接入的契约。 |
| [trace-service](trace-service/README.md) | 定义观测模块的 Trace 接入、证据、标签和 Span 契约。 |
