# collector-integration-service

定义把 Langfuse 兼容端点和 OpenCode Skill 同步接入观测模块的契约。

## Interfaces

| Interface | Description |
| ------ | ------ |
| [LangfuseTraceIntake](interfaces/LangfuseTraceIntake.md) | 受理以 Langfuse 式密钥认证的、Langfuse 兼容的 Trace 导出。 |
| [OpenCodeSkillSync](interfaces/OpenCodeSkillSync.md) | 以同步清单的形式向 OpenCode 客户端提供已上传的 Skill。 |
