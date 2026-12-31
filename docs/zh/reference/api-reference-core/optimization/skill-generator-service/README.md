# skill-generator-service

定义交互式 Skill 生成器的契约：对话会话、附件、工作区文件和发布。

## Interfaces

| Interface | Description |
| ------ | ------ |
| [GeneratorAttachment](interfaces/GeneratorAttachment.md) | 会话中单个附件的元数据。 |
| [GeneratorAttachmentInput](interfaces/GeneratorAttachmentInput.md) | 一个待上传的附件。 |
| [GeneratorFileEntry](interfaces/GeneratorFileEntry.md) | 目录列表中的一项。 |
| [GeneratorFileInfo](interfaces/GeneratorFileInfo.md) | 工作区中单个文件或目录的元数据。 |
| [GeneratorInteraction](interfaces/GeneratorInteraction.md) | 生成过程中提出的问题或权限请求。 |
| [GeneratorPublication](interfaces/GeneratorPublication.md) | 把会话发布为 Skill 的结果。 |
| [GeneratorSession](interfaces/GeneratorSession.md) | 一个生成会话及其消息和文件草稿。 |
| [GeneratorSettings](interfaces/GeneratorSettings.md) | 一次生成所用的模型和场景。 |
| [GeneratorSummary](interfaces/GeneratorSummary.md) | 生成器会话列表中的一项。 |
| [SkillGeneratorService](interfaces/SkillGeneratorService.md) | 通过对话生成 Skill，并管理每个会话的工作区。 |

## Type Aliases

| Type Alias | Description |
| ------ | ------ |
| [GeneratorChat](type-aliases/GeneratorChat.md) | 正在运行或被回放的生成的句柄。 |
| [GeneratorCompletion](type-aliases/GeneratorCompletion.md) | 一次生成的结果。 |
