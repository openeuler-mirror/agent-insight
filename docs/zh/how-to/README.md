# 操作指南

[文档中心](../../README.md) · [English](../../en/how-to/README.md)

初次接入可先看[第一条 Trace](../tutorial/README.md)。需要自己部署外置事务库时，参考[数据库安装](platform/install-databases.md)。

## 部署与接入

- [平台部署](platform/deploy.md)
- [账号、模型与搜索](platform/settings.md)
- [客户端安装与 Pod 恢复](platform/client-install.md)

## 观测

- [各框架接入检查表](observability/collectors.md)
- [链路追踪、Agent 与版本分析](observability/view-traces.md)
- [客户端模型转发与推理关联](observability/inference-gateway.md)

## 评测

- [评测集与自定义评估器](evaluation/datasets-evaluators.md)
- [已有 Trace 评分与设备下发](evaluation/experiments.md)
- [触发、用例与 A/B 实验](evaluation/skill-experiments.md)

## 诊断、优化与可靠性

- [故障诊断与用例分析](diagnosis/diagnosis.md)
- [Skill 生成、管理、静态评估与优化](optimization/skills.md)
- [设备 RAS 和故障试验](reliability/device.md)
- [Harbor Benchmark](platform/harbor-benchmark.md)

## 示例与运维

- [Coding Agent 示例](platform/coding-demo.md)
- [故障排查](platform/faq.md)
- [备份与恢复](platform/backup-and-restore.md)
- [升级与回滚](platform/upgrade-and-rollback.md)
- [模块接口、扩展与验收](platform/refactor-module-boundaries.md)

## 开发扩展与可靠性

- [采集器开发与安装包检查](observability/develop-collector.md)
- [OTLP 字段与多轮 Trace](../reference/otlp-attributes.md)
- [MCTS 与跨会话协作](observability/collaboration.md)
- [内置评估器开发](evaluation/develop-evaluator.md)
- [自定义 Benchmark 与题集验证](evaluation/develop-benchmark.md)
- [诊断分析器与证据校验](diagnosis/develop-analyzer.md)
- [Web 页面、样式与双语验收](platform/extend-web.md)
- [RAS 配置生效与检测器开发](reliability/ras-detectors.md)
- [故障场景、同设备恢复与评分](reliability/fault-trials.md)
