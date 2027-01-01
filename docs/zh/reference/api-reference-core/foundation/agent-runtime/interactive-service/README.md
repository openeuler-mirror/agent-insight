# interactive-service

定义交互式 Agent 会话的契约，这类会话会暂停等待用户的许可或回答；同时定义让会话继续的回复。

## Interfaces

| Interface | Description |
| ------ | ------ |
| [InteractiveAgentService](interfaces/InteractiveAgentService.md) | 运行会暂停等待用户许可或回答的 Agent 会话，并把用户的回复转发给会话。 |

## Type Aliases

| Type Alias | Description |
| ------ | ------ |
| [DialogScope](type-aliases/DialogScope.md) | 按所属工作区、对话范围和请求定位一条已存储的交互。 |
| [InteractionReply](type-aliases/InteractionReply.md) | 用户对一个待处理提示的回答，通过 `InteractiveAgentService.reply` 提交。 |
| [RuntimeDialogEvent](type-aliases/RuntimeDialogEvent.md) | 传递给 `InteractiveAgentService.run` 的 `emit` 回调的事件。 |
| [RuntimeInteractionScope](type-aliases/RuntimeInteractionScope.md) | 标识一次交互所属的对话。 |
| [RuntimePrompt](type-aliases/RuntimePrompt.md) | Agent 在交互式运行中提出并等待用户回应的请求。 |
