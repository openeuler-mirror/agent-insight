# Agent Insight 中文文档

[文档中心](../README.md) · [English](../en/README.md)

[第一次使用](tutorial/README.md) · [订单实战](tutorial/order-workflow.md) · [操作指南](how-to/README.md) · [参考](reference/README.md) · [开发者导航](explanation/platform/developer-index.md) · [二次开发指南](develop-guide/README.md)

## 架构与数据流

| 组件 | 职责 | 对照代码 |
| --- | --- | --- |
| Web | 页面、登录、安装脚本入口和 API 转发 | [页面路由](../../apps/web/src/app/) |
| API | 鉴权、参数校验、业务服务装配 | [REST 契约](../../apps/server/rest-interfaces/) |
| 设备 | 注册、WebSocket、任务执行和本地状态 | [客户端](../../apps/client/) |
| Core | 观测、评测、诊断、优化和公共基础能力 | [业务模块](../../packages/core/) |
| 扩展 | 采集转换、评估器、诊断分析器和内置 Skill | [扩展](../../extensions/) |

**从输入到报表**　框架插件把事件转成 OTLP。平台接收后建立索引，列表、筛选和统计使用执行摘要。详情按需加载 Span。事务数据库保存账号、配置和任务等状态，ClickHouse 保存分析数据，文件存储保存产物。备份需要[同时覆盖这些数据](how-to/platform/backup-and-restore.md)。

**从实验到报告**　已有 Trace 可以直接用于评测。生成 Trace 时，平台保存任务并向设备下发命令。设备接单后执行，回传进度和结果。评测器根据输入、输出或执行证据评分。诊断引用来源证据，优化生成单独的候选版本。

## 如何区分几个 ID

一次 OpenCode 会话可以包含两个用户问题。采集器支持多轮合并时，两轮可以共享一个 Trace。每次模型请求仍有独立的调用记录。

```text
会话 S1 · Trace T1
└─ build（主 Agent）
   ├─ user  查询订单
   ├─ 模型调用 M1
   ├─ 委派给查询助手
   │  └─ 子 Agent → lookup_order
   ├─ user  再查一次
   └─ 模型调用 M2
```

- **Session ID** 由框架标识会话。不同框架对子会话的处理不同。
- **Trace ID** 标识这组链路数据。**Span ID** 在同一 Trace 中标识具体节点，父 ID 连接到调用者。子 Agent 可以作为执行记录单独检索，仍可与主 Agent 共享 Trace ID。
- **请求 ID** 用于定位一次请求。Agent 请求、模型网关转发和平台 API 的请求编号各有来源。排查时保留对应的 ID 类型和执行时间。

## 扩展与测试

开发扩展先看[采集器与构建](how-to/observability/develop-collector.md)、[内置评估器](how-to/evaluation/develop-evaluator.md)和[诊断分析器](how-to/diagnosis/develop-analyzer.md)。接口归属参考[模块边界](how-to/platform/refactor-module-boundaries.md)。要接入新的 Agent 平台、数据库适配器或 RAS 组件，见[二次开发指南](develop-guide/README.md)。运行 `npm run check:types` 和 `npm test`。核心 E2E 的 001–005 分别覆盖接入、观测、生成与评测、诊断优化、故障恢复，执行条件见[测试入口](../../test/ST/e2e/core-e2e.test.mjs)和[环境准备代码](../../test/support/core-e2e/harness.mjs)。
