# 配置与接口参考

[文档中心](../../README.md) · [English](../../en/reference/README.md)

[OTLP 字段与多轮 Trace](otlp-attributes.md)

[部署变量与密钥](platform/configuration.md) · [环境文件模板](../../../.env.example) · [REST 契约目录](../../../apps/server/rest-interfaces/) · [模块接口规则](../how-to/platform/refactor-module-boundaries.md)

## 观测数据

使用安装页给出的地址和个人采集凭据。普通部署的项目固定为 `default`。下列路径相对平台 Web 地址，使用 HTTP POST，认证头为 `Authorization: Bearer <采集 Key>`。支持 `application/json` 和 `application/x-protobuf`。SDK 已自动拼接信号后缀时，避免重复添加 `/v1/traces`。

| 信号 | 路径 | 何时用 |
| --- | --- | --- |
| Trace | `/v1/projects/default/observation/otlp/v1/traces` | Agent、模型、工具和 Skill 执行 |
| Logs | `/v1/projects/default/observation/otlp/v1/logs` | 原生日志、补充上下文与协作事件 |
| Metrics | `/v1/projects/default/observation/otlp/v1/metrics` | 指标数据点 |

- 保留原始 `traceId`、`spanId`、`parentSpanId` 和时间戳。重复发送同一条记录时不要重新生成身份。会话合并条件见[会话实现](../../../packages/core/observation/application/session-turns.ts)。
- 九问企业版用 `gen_ai.agent.id` 上报设备目录的稳定 ID，`gen_ai.agent.name` 保留业务名称。一个进程服务多个 Agent 时，把身份放在各自执行的主 Span 上。
- Claude Code 上下文使用 `agent_insight.claude.context`。MCTS 会话绑定和协作事件分别使用 `agent_insight.collaboration.session`、`agent_insight.collaboration.event`，用相同账号上报，重试沿用原业务 ID。
- 对接前核对[请求和响应格式](../../../apps/server/rest-interfaces/observation/observation-ingestion.openapi.json)。接收成功后还要等待索引。开发采集器可以参考[转换测试](../../../test/UT/core/observation/collector-integration-mock.test.ts)及 [HTTP 测试](../../../test/UT/apps/server/observation/observation-otlp-http.test.ts)。

## 设备与业务接口

设备通过 HTTP 注册，使用设备凭据升级到 `/v1/projects/default/clients/{clientId}/commands` 的 WebSocket。反向代理需放行升级并维持长连接。命令、确认、进度及结果沿连接传输，任务文件单独上传。设备接单不代表任务已完成。

| 业务 | 契约 |
| --- | --- |
| 登录与配置 | [登录](../../../apps/server/rest-interfaces/project-auth/login.openapi.json) · [模型](../../../apps/server/rest-interfaces/foundation/model-config/model-config.openapi.json) · [安装](../../../apps/server/rest-interfaces/foundation/device-management/client-install.openapi.json) |
| 设备 | [注册](../../../apps/server/rest-interfaces/foundation/device-management/device-lifecycle.openapi.json) · [WebSocket 消息](../../../apps/server/rest-interfaces/foundation/device-protocol/device-execution.openapi.json) · [产物上传](../../../apps/server/rest-interfaces/foundation/storage/artifact-upload.openapi.json) |
| 观测 | [列表、详情和导入](../../../apps/server/rest-interfaces/observation/observation.openapi.json) · [标签](../../../apps/server/rest-interfaces/observation/trace-tags.openapi.json) |
| 评测 | [评测](../../../apps/server/rest-interfaces/evaluation/evaluation.openapi.json) · [自定义评估器](../../../apps/server/rest-interfaces/evaluation/custom-evaluators.openapi.json) · [实验管理](../../../apps/server/rest-interfaces/evaluation/experiment-management.openapi.json) |
| 诊断 | [Trace 诊断](../../../apps/server/rest-interfaces/diagnosis/diagnosis.openapi.json) · [用例诊断](../../../apps/server/rest-interfaces/diagnosis/experiment-case-diagnosis.openapi.json) |
| Skill | [Skill 库](../../../apps/server/rest-interfaces/optimization/skill-library.openapi.json) · [候选](../../../apps/server/rest-interfaces/optimization/skill-candidates.openapi.json) · [静态评估](../../../apps/server/rest-interfaces/evaluation/workbench-evaluation.openapi.json) |

逐操作查看认证、参数和实现状态。只定义契约的操作不能作为已开放接口使用。
