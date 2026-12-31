# agent-runtime

定义评测、诊断和优化调用平台内置 Agent 执行能力的契约。

## Interfaces

| Interface | Description |
| ------ | ------ |
| [AgentRuntime](interfaces/AgentRuntime.md) | 内置的 Agent 执行能力；评测、诊断和优化通过它运行模型任务和工作区编辑。 |
| [AgentRuntimeInput](interfaces/AgentRuntimeInput.md) | 描述提交给 `AgentRuntime.run` 的一个 Agent 任务。 |
| [AgentRuntimeOutput](interfaces/AgentRuntimeOutput.md) | 描述一个已完成的 Agent 任务的结果。 |
| [AgentRuntimeTool](interfaces/AgentRuntimeTool.md) | 调用模块在传入 `tools` 的 `run` 中提供给 Agent 的工具。 |
| [RuntimeCapabilities](interfaces/RuntimeCapabilities.md) | 声明一个运行时支持哪些操作；依赖工具或工作区之前，先用 `AgentRuntime.capabilities` 读取它。 |
| [WorkspaceInput](interfaces/WorkspaceInput.md) | 描述提交给 `AgentRuntime.runWorkspace` 的一次工作区运行；Agent 在隔离的临时目录中读取和编辑声明的文件。 |
| [WorkspaceOutput](interfaces/WorkspaceOutput.md) | 描述 `AgentRuntime.runWorkspace` 返回后工作区中的文件。 |

## Type Aliases

| Type Alias | Description |
| ------ | ------ |
| [AgentTaskRuntime](type-aliases/AgentTaskRuntime.md) | 不含 `runWorkspace` 的 `AgentRuntime`；只提交普通任务的模块依赖这个形状。 |
