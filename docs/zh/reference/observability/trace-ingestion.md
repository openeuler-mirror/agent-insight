---
title: "Trace HTTP 接入"
description: "OTLP 与兼容 JSON 上传的输入、身份处理和接收语义。"
keywords: ["Agent Insight", "OTLP", "链路采集", "身份验证"]
changefreq: "monthly"
---

优先使用对应框架的客户端安装流程。本页用于导出器集成和问题定位；OTLP 与兼容上传的 JSON 不能相互替代。

## OTLP/HTTP 身份与请求限制

`/api/ingest/otel/v1/{logs,traces,metrics}` 共用以下入口规则：

- 显式携带 `x-witty-api-key` 但查不到用户时返回 `401`，不会降级为匿名或共享账号。
- 未携带 Key 时默认返回 `401`。需要共享账号的部署必须显式设置 `AGENT_INSIGHT_DEFAULT_INGEST_USER`，并确保该账号能映射为已认证的 Storage Core actor；请求体中的 `user.*` 不能选择其他账号。
- DeepSeek Harness、LlamaIndex 和 AutoGen 始终要求有效 `x-witty-api-key`，不能使用共享账号兜底。
- `AGENT_INSIGHT_OTEL_INGEST_MAX_BODY_BYTES` 限制压缩前请求体，`AGENT_INSIGHT_OTEL_INGEST_MAX_DECOMPRESSED_BYTES` 限制解压结果，默认均为 64 MiB。超过任一限制返回 `413`，并在解压前尽可能通过 `Content-Length` 提前拒绝。
- OTLP HTTP gzip 由共享解码器处理；不支持其他 `Content-Encoding`，格式损坏返回 `400`。

## OTLP/HTTP Traces

`POST /api/ingest/otel/v1/traces` 接收 OTLP Trace 请求，`POST /api/public/otel/v1/traces` 复用相同处理器。这里的 `public` 是路由名称，不代表任意来源均可匿名写入。字段映射见 [OTLP 属性契约](./otlp-attribute-contract.md)。

| 项目 | 约定 |
| --- | --- |
| JSON | `Content-Type: application/json`，使用 OTLP `resourceSpans` 结构 |
| Protobuf | `Content-Type: application/x-protobuf`，使用 OTLP Trace 编码；其他类型由解码器决定是否支持，非法类型返回 `415` |
| 内容编码 | OTLP 入口支持 `Content-Encoding: gzip` 和 `identity`，省略时按 `identity` 处理；编码值忽略大小写及首尾空格。gzip 可用于 JSON 和已支持的 Protobuf 请求 |
| 请求上限 | 压缩前和解压后默认均最多 64 MiB（67,108,864 字节），可通过对应环境变量调整；超限时在解码和写入 spool 前拒绝请求 |
| 平台 Key | `x-witty-api-key`；显式传入但未匹配到用户时返回 `401`。无 Key 部署只能使用显式配置且已映射到 Storage Core 的共享账号，不能用资源里的用户字段选择归属 |
| Langfuse 兼容来源 | 没有已验证平台 Key 时，以 Basic 的 `publicKey:secretKey`，或 `x-langfuse-public-key` / `x-langfuse-secret-key` 验证；分别对应用户名和该用户 API Key |
| LlamaIndex | 必须通过平台 Key 验证，不能用 `resource.user.id` 选择任意归属 |
| 其他来源 | 有有效 Key 或显式共享账号时才接收；来源属性只描述数据，不会覆盖服务端解析出的 owner |

一般成功响应如下，计数是归一化事件数，不保证等于原始 Span 数：

```json
{
  "status": "accepted",
  "received": 2,
  "persisted": 1,
  "deduplicated": 1,
  "sessions": ["example-session"]
}
```

`persisted` 表示本次新增写入 spool 的事件，`deduplicated` 表示识别到的重复事件，`sessions` 是需要后续处理的会话 ID。框架专用路径可能返回 `framework` 等不同字段；全是被忽略的 CodeAgent 资源时会返回 `ignored: true` 和 `received: 0`。不要用 HTTP `200` 断言业务 Trace 已完成展示。

| 状态 | 语义 |
| --- | --- |
| `200` | 已受理；仍需后续消费、聚合和投影 |
| `400` | 非法 gzip 压缩流、JSON/Protobuf 无法解码或请求无效 |
| `401` | Key 无效、缺少 Key 且未配置共享账号，或需要验证的来源缺少有效凭证 |
| `413` | 压缩前请求体或解压结果超限；Goal Plus 场景为 `status: partial`，部分事件可能已受理，查看 `received` 和 `rejected.spool` |
| `415` | 不支持的内容类型或 `Content-Encoding` |
| `500` | 服务处理失败；保留未确认数据供按采集器策略重试 |

接收 ACK、spool 落盘、消费者保存 Execution/Session、界面可见是不同阶段。排查时逐段确认；重发也应沿用采集器已有的去重身份，不要为同一事件随意生成新 ID。

## 兼容 JSON 上传

`POST /api/ingest/upload` 接收既有采集器使用的执行记录对象。常见字段有 `framework`、`task_id`、`query`、`final_result`、`interactions` 和生命周期字段；具体框架字段按其采集器契约传递，不把这些字段视为可替代 OTLP 的通用 Schema。

身份处理与 OTLP 不同：

- 有效 `x-witty-api-key` 可确定账号。OpenCode 请求还可使用已注册设备的 Bearer 凭证和 `x-agent-insight-client-id`；设备凭证流程由客户端管理。
- 两份凭证都有效时必须属于同一账号，否则 `403`。其中一份无效、另一份有效时可接受，但不使用失效凭证绑定客户端；两份都无效时拒绝。
- 未提供有效验证身份时，部分旧客户端可以用请求体 `user`，或服务端显式配置的 `AGENT_INSIGHT_DEFAULT_INGEST_USER` 选择归属；这些是兼容/共享账号路径。完全没有身份来源时返回 `400`，显式无效 Key 不会静默回退到共享账号。

成功响应包含 `success: true`、`upload_id`、`auto_evaluation`、`background_analysis`，进行中的 OpenCode 快照另带 `in_progress: true`。`auto_evaluation: false` 不等于本次上传失败。初次记录保存失败返回 `500`，客户端不应写“已上传”检查点；后台分析是否完成应另外核对，不能由 `background_analysis: true` 推断。

## Jiuwen 耗时单位

Jiuwen 工具 Span 通过显式父 Span 或工具调用 ID 关联推理轮次。无法关联的工具仍独立保留，但不因此新增 LLM 调用计数。

Jiuwen OTLP 聚合将纳秒起止时间转换为毫秒后写入 `Execution.latency`，详情和列表均按毫秒格式化。Trace Bundle 导入兼容旧 Jiuwen 秒值：仅在原始交互时间提供足够单位证据时乘 1000，已是毫秒或证据不足的值保持不变，不改写原始 Bundle 或 Session。历史数据的备份、预览和校正步骤见[查看 Trace](../../how-to/observability/view-traces.md#jiuwen-历史耗时单位校正)。

OpenCode 详情 API 的各个视图均从原始交互重算有效耗时，并在 `execution.latency` 中返回；读取不会修改历史记录。缺少可确认的时间信息时回退到存储值。

## 实现依据

- [OTLP Trace 路由](https://gitcode.com/openeuler/agent-insight/blob/master/src/app/api/ingest/otel/v1/traces/route.ts)与[解码器](https://gitcode.com/openeuler/agent-insight/blob/master/src/lib/ingest/otel/decode.ts)
- Logs 与 Metrics 路由复用同一认证、共享账号和请求体限制语义
- [兼容上传路由](https://gitcode.com/openeuler/agent-insight/blob/master/src/app/api/ingest/upload/route.ts)
- [查看 Trace](../../how-to/observability/view-traces.md)

[English](../../../en/reference/observability/trace-ingestion.md)
