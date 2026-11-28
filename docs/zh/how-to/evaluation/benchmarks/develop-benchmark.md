---
title: "Benchmark 接入开发规范"
description: "规定 Benchmark 接入包的目录、数据契约、适配器和验证流程，指导开发者实现可运行的评测集成。"
keywords: ["Agent Insight", "Benchmark", "接入开发", "数据契约", "评测适配器"]
changefreq: monthly
---

# 开发 Harbor Benchmark

Insight 通过 Harbor CLI 调用单步 Linux Task。一套数据集可以是单个 Task 目录，也可以是包含多个 Task 子目录的本地目录。每道题提供 `task.toml`、`instruction.md`、环境定义和 `tests/test.sh`。导入时读取题面并建立 Case 到 Task 的索引，完整任务包按内容摘要保存在平台。

## 运行和验收

1. 导入未修改的 Task 目录，核对题面、Task 标识和数据集版本。
2. 选择在线客户端、Agent 和模型。客户端接收完整 Task，执行一次 Harbor Trial，并按任务自带的规则评分。当前派发指令内的 ZIP 上限为 640 KiB，大型运行依赖可由任务镜像提供。
3. 打开单题详情，核对平台展示的分数、Verifier 报告和该次 Trial 的原始结果。
4. 单题重跑应创建独立的 Run 和 Trial，并可追溯前一次作答。
