# observation-framework-service

定义以交互轮次上传框架会话、以及补充 `Claude Code` 上下文的契约。

## Interfaces

| Interface | Description |
| ------ | ------ |
| [ClaudeLogTrace](interfaces/ClaudeLogTrace.md) | `Claude Code` 会话第一个 Span 的 Trace 位置。 |
| [FrameworkContextItem](interfaces/FrameworkContextItem.md) | `Claude Code` 会话的一个上下文条目。 |
| [FrameworkInteraction](interfaces/FrameworkInteraction.md) | 框架会话的一个交互轮次。 |
| [FrameworkUpload](interfaces/FrameworkUpload.md) | 以交互轮次形式上传的框架会话。 |
| [ObservationFrameworkService](interfaces/ObservationFrameworkService.md) | 把框架会话和 `Claude Code` 上下文存储为观测数据。 |

## Variables

| Variable | Description |
| ------ | ------ |
| [claudeContextOtlpEvent](variables/claudeContextOtlpEvent.md) | 携带 `Claude Code` 上下文条目的 OTLP 日志事件名。 |
