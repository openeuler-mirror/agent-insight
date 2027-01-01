# 二次开发指南

[文档中心](../../README.md) · [English](../../en/develop-guide/README.md)

二次开发指南介绍 Agent Insight 平台扩展的开发方法。

## 接入与存储

| 文档 | 适用场景 |
| --- | --- |
| [Agent 平台接入](develop-agent-platform.md) | 接入新的 Agent 执行环境 |
| [OLTP 数据库适配器开发](develop-oltp-database.md) | 将事务库替换为平台尚未支持的数据库引擎 |
| [OLAP 数据库适配器开发](develop-olap-database.md) | 将分析库替换为 ClickHouse 以外的引擎 |

## 评测与可靠性

| 文档 | 适用场景 |
| --- | --- |
| [预置评估器开发](develop-preset-evaluator.md) | 新增随平台代码发布的评分规则 |
| [RAS 检测器开发](develop-ras-detector.md) | 在运行时 RAS 中新增检测器，识别并记录异常 |
| [RAS 恢复策略开发](develop-ras-recovery.md) | 在确认中断后新增客户端恢复动作，并验证恢复效果 |
| [故障注入方法开发](develop-fault-injection.md) | 为 Harbor 可靠性实验新增故障注入方法，或接入设备单次故障试验 |
