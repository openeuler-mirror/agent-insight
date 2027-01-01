# background-task-service

定义只读契约，用于列出平台的 Agent 后台任务和当前执行容量。

## Interfaces

| Interface | Description |
| ------ | ------ |
| [AgentBackgroundTask](interfaces/AgentBackgroundTask.md) | 为调用账号记录的一个 Agent 后台任务。 |
| [AgentBackgroundTasks](interfaces/AgentBackgroundTasks.md) | 调用方可见的任务，以及各状态的数量和容量快照。 |
| [BackgroundTaskQuery](interfaces/BackgroundTaskQuery.md) | 缩小 `AgentBackgroundTaskReader` 返回的任务范围；省略的字段匹配所有任务。 |

## Type Aliases

| Type Alias | Description |
| ------ | ------ |
| [AgentBackgroundTaskReader](type-aliases/AgentBackgroundTaskReader.md) | 读取为调用账号记录的 Agent 后台任务。 |
| [BackgroundTaskStatus](type-aliases/BackgroundTaskStatus.md) | 后台任务的生命周期状态。 |
