# execution-archive-service

定义执行归档的契约，涵盖已记录的执行、其会话和可靠性证据。

## Interfaces

| Interface | Description |
| ------ | ------ |
| [ExecutionArchiveEntry](interfaces/ExecutionArchiveEntry.md) | 归档中存储的一个已记录执行。 |
| [ExecutionArchiveQuery](interfaces/ExecutionArchiveQuery.md) | 列出已记录执行的筛选条件。 |
| [ExecutionArchiveReliability](interfaces/ExecutionArchiveReliability.md) | 一个执行的可靠性证据。 |
| [ExecutionArchiveService](interfaces/ExecutionArchiveService.md) | 读取已记录的执行及其会话和可靠性证据。 |
| [ExecutionArchiveSession](interfaces/ExecutionArchiveSession.md) | 一个已记录执行的消息和 Trace 节点。 |
| [ExecutionRecoveryAction](interfaces/ExecutionRecoveryAction.md) | 框架针对某个异常通告的恢复动作。 |
| [ExecutionRecoveryResult](interfaces/ExecutionRecoveryResult.md) | 一个恢复动作的结果。 |
| [ExecutionReliabilityAnchor](interfaces/ExecutionReliabilityAnchor.md) | 可靠性标记所指的 Trace 位置。 |
| [ExecutionReliabilityMarker](interfaces/ExecutionReliabilityMarker.md) | 执行的一个异常事件及其恢复动作和结果。 |
