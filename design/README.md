# 设计文档

| 主题 | 方案与契约 |
| --- | --- |
| 前后端重构 | [架构、目录与验收](platform/frontend-backend-separation/Agent-Insight前后端重构方案.md) · [master 界面逐项对照与验收计划](platform/frontend-backend-separation/master界面逐项对照与验收计划.md) · [REST 接口评审总表](platform/frontend-backend-separation/目标REST接口总表与存量行为覆盖.md) · [模块迁移安排](platform/frontend-backend-separation/Agent-Insight前后端重构方案.md#67-按功能迁移页面和后端) · [SDK 契约](platform/frontend-backend-separation/Agent-Insight平台SDK.d.ts) · [OpenAPI 草案](platform/frontend-backend-separation/重构接口.openapi.json) |
| MariaDB 事务存储 | [适配器、数据模型与验收](platform/frontend-backend-separation/MariaDB事务存储.md) |
| 故障诊断 | [总体设计与决策](diagnosis/README.md) · [插件协议](diagnosis/plugin-protocol.md) · [通用工作台](diagnosis/shared-workbench.md) |
| Trace 列表摘要与 Span 分页 | [设计与验收](observability/trace-read-model/README.md) |
| JiuwenSwarm 集群实验 | [设备协议、团队轨迹与评测](observability/trace-read-model/jiuwen-team-experiments.md) |
| 主子 Agent 执行范围 | [设计与验收](observability/trace-read-model/README.md#主子-agent-执行范围) |
| 账号可见 Trace 摘要 | [跨库同步与验收](observability/trace-read-model/README.md#账号可见摘要) |
| Coding Agent 实战示例 | [前后端契约、存储与验收](platform/coding-demo/README.md) |
| 首轮观测系统验收 | [Trace 导入和上报](platform/frontend-backend-separation/Agent-Insight前后端重构方案.md#66-首轮观测验收) |
| Agent 遥测上报收敛 | [OTLP 上报与归档](platform/frontend-backend-separation/Agent-Insight前后端重构方案.md#68-统一-agent-遥测上报) |
| 客户端模型网关 | [共用网关、推理请求关联与双系统验收](observability/llm-gateway.md) |
| 平台模型配置 | [模型配置接口与观测接入](platform/frontend-backend-separation/目标REST接口总表与存量行为覆盖.md#平台模型配置与观测接入) |
| 数据集草稿与发布 | [接口与存储设计](platform/frontend-backend-separation/目标REST接口总表与存量行为覆盖.md#数据集编辑与发布) |
| 评测数据集、逐轮执行与实验对比 | [数据集兼容、实验对比与 Skill 验证](evaluation/dataset-parity.md) |
| Harbor 普通实验 | [自定义数据集、预置与自定义评估器接入方案](evaluation/harbor-custom-datasets-evaluators.md) |
| 自定义评估器 Skill Runner | [脚本执行接口与镜像部署](evaluation/evaluator-skill-runner.md) |
| 设备产物上传 | [统一 HTTP 入口与业务关联](platform/frontend-backend-separation/Agent-Insight前后端重构方案.md#设备产物上传) |
| Harbor Benchmark | [Job、Case、可靠性评测与现有协议的兼容接入](evaluation/harbor-job.md) |
| 客户端一键安装 | [安装入口、设备身份、用户名直连与上线确认](platform/frontend-backend-separation/Agent-Insight前后端重构方案.md#客户端一键安装) · [内置 OpenCode 的宿主接入](platform/ucode-bundled-collector.md) |
