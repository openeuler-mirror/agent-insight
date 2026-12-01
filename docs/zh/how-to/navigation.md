---
title: "操作指南"
description: "按部署、观测、评测、诊断和优化任务组织操作步骤，帮助用户查找所需指南。"
keywords: ["Agent Insight", "操作指南", "平台部署", "运行观测", "评测优化"]
changefreq: "monthly"
---

针对安装、配置、使用与扩展目标查找操作步骤。

现有文档已按主要用途迁入；内容拆分和时效问题见[迁移审查清单](https://gitcode.com/openeuler/agent-insight/blob/master/design/platform/docs-migration/migration-review.md)。疑似过期文件仍保留，未因迁移删除正文。

## 平台公共

- [启用隔离的 Storage Core Trace 链路](./platform/storage-core.md)

- [用 Docker 部署服务端](./platform/deploy-docker.md) · [分步安装命令](./platform/deploy-docker.md#manual-compose)
- [在 OpenShift 上部署服务端](./platform/deploy-openshift.md)（含 Developer Sandbox 集群内构建）
- [升级与回滚](./platform/upgrade-and-rollback.md)
- [备份与恢复](./platform/backup-and-restore.md)
- [运行与排障：Coding Agent 示例](./platform/coding-demo.md)
- [Conventions & Extension](./platform/conventions-and-extension.md)
- [Agent-insight 共享账户接入说明](./platform/deploy-shared-account.md)
- [Docker 测试构建](./platform/docker-testing.md)
- [常见问题](./platform/faq.md)
- [Agent 概览](./platform/manage-agents.md)
- [Q&A](./platform/qa.md)
- [Docker 镜像发布](./platform/release-docker-image.md)
- [客户端安装](./platform/settings/access-control.md)
- [Agent 运行时](./platform/settings/agent-runtimes.md)
- [模型注册](./platform/settings/model-registry.md)
- [用量统计](./platform/settings/usage-analytics.md)
- [联网搜索](./platform/settings/web-search.md)
- [概览面板](./platform/workspace-overview.md)

## 观测

- [Dify 原生 OTLP 接入](./observability/develop-trace-collector.md#dify-原生-otlp-接入)

- [新增第三方Agent框架Trace采集开发方案](./observability/develop-trace-collector.md)
- [Goal Plus 观测接入](./observability/goal-plus.md)
- [LlamaIndex Trace Collector](./observability/llamaindex-trace-collector.md)
- [MCTS xGovernor Trace 非侵入式接入](./observability/mcts-xgovernor.md)
- [质量监控](./observability/quality-monitoring.md)
- [QwenPaw Trace Collector](./observability/qwenpaw-trace-collector.md)
- [Trae IDE 接入指南](./observability/trae-integration.md)
- [链路追踪](./observability/view-traces.md)：查看模型与工具的关联、类型多选及详情；可同时筛选 User 与 LLM、跳到底部并跟随更新，明确关联的普通工具缩进到对应 LLM 下
- [Token 与任务分析](./observability/token-task-insight.md)：按任务类型与用户拆 Token/成本，识别长时任务与可延后的夜间执行项
- [WorkBuddy Trace Collector](./observability/workbuddy-trace-collector.md)

## 评测

- [Benchmark 通用服务部署指南](./evaluation/benchmarks/deploy-services.md)
- [SWE-bench 部署指南](./evaluation/benchmarks/deploy-swe-bench.md)
- [ZSoft 部署指南](./evaluation/benchmarks/deploy-zsoft.md)
- [Benchmark 接入开发规范](./evaluation/benchmarks/develop-benchmark.md)
- [自定义 Benchmark 接入指南](./evaluation/benchmarks/onboard-custom-benchmark.md)（含项目地址与 Benchmark 来源驱动的自动接入 Skill）
- [ZSoft 评测资产发布指南](./evaluation/benchmarks/release-zsoft-assets.md)
- [评测数据集](./evaluation/datasets.md)
- [评估器开发指南](./evaluation/develop-evaluator.md)
- [评估器](./evaluation/evaluators.md)
- [实验](./evaluation/experiments.md)
- [MCTS 实验用户使用说明书](./evaluation/mcts-experiments.md)
- [A/B 测试](./evaluation/skills/ab-test.md)
- [Skill 评估](./evaluation/skills/static-compliance.md)
- [触发分析](./evaluation/skills/trigger-analysis.md)
- [用例分析](./evaluation/skills/use-case-analysis.md)（含 OpenCode 1.x / 2.x 执行能力要求与 Trace 入库排障）

## 诊断

- [智能诊断](./diagnosis/agent-debug/diagnosis.md)（含评测输入冻结、诊断发现与 Skill 基线核验）

## 优化

- [Skill 生成](./optimization/skills/generate.md)
- [Skills 管理](./optimization/skills/manage.md)
- [Skill 优化](./optimization/skills/optimize.md)（含诊断优化计划、同配置复测与发布门禁）
- [Skill 生成、评估与优化使用指南](./optimization/skills/skill-workflow.md)

## 可靠性

- [Agent FI：本机安装过程详解](./reliability/agent-fault-injection/local-install-process.md)
- [故障注入与评测](./reliability/agent-fault-injection/run-injection.md)
- [Agent RAS：本机安装过程详解](./reliability/agent-ras/local-install-process.md)
- [OpenCode 接入](./reliability/agent-ras/platform-opencode.md)
- [openjiuwen / jiuwenclaw 接入](./reliability/agent-ras/platform-openjiuwen.md)
- [xiaoO 平台接入](./reliability/agent-ras/platform-xiaoo.md)

[中文总览](https://gitcode.com/openeuler/agent-insight/blob/master/docs/zh/README.md) · [English documentation](../../en/how-to/navigation.md)
