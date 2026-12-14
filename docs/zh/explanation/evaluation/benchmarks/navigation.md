---
title: "Benchmark 文档关系与开发指南"
description: "梳理 Benchmark 的需求确认、接入开发与服务部署文档，以及各服务之间的职责关系。"
keywords: ["Agent Insight", "Benchmark", "评测接入", "文档导航"]
changefreq: monthly
---

## 数据集如何进入平台

管理员导入单个 Task 或一组 Task。启动配置指定 Harbor Hub 题集时，平台先下载并导出到目录，再走同一导入流程。已有 Task 可配合不同 harness 运行，实验创建时才确定执行客户端、Agent 和模型。

```mermaid
flowchart LR
    Hub["Harbor Hub"] -->|下载并导出| Import["导入 Task 目录"]
    Local["本地 Task"] --> Import
    Import -->|完整文件树按摘要保存| Disk["平台文件系统：harbor/datasets/版本"]
    Import -->|登记题集与 Case| DB["SQLite：数据集与题目索引"]
    DB --> UI["数据集页面与实验向导"]
```

| 位置 | 保存的内容 |
| --- | --- |
| 平台文件系统 | 版本化的 Task 快照，包括题面、环境定义、Verifier 和包内附件。执行客户端按需拉取镜像。 |
| `BenchmarkDataset` | 题集名称、状态、题数、内容指纹及来源信息。 |
| `BenchmarkDatasetCase` | 每题的任务标识、题面、顺序、快照引用及可选的指标展示定义。 |
| `AgentEvalDataset` | 数据集页面与实验向导所需的展示数据。 |

## 一道题如何执行和评分

```mermaid
flowchart LR
    P["平台按快照派发完整 Task"] --> C["所选客户端准备环境"]
    C --> A["Harbor Trial：Agent 作答"]
    A -->|作答现场或声明的产物| V["同一 Trial：题目 Verifier 评分"]
    V -->|answer.zip 与完成回调| R["平台核对摘要和 Trial 身份"]
    R --> DB["保存分数与证据索引，归档文件保存在平台"]
    A -.-> T["采集作答 Trace 并关联 Case"]
    DB --> UI["Case 明细"]
    T --> UI
```

Task 决定作答和评分使用共享还是独立环境。客户端回传 Trial 结果、评分日志和采集到的产物；平台完成结果校验、入库和展示。Case 重跑创建新 Run 和 Trial。不同 harness 的 Trace 可以先于或晚于评分入库，Case 按本次尝试关联。

| 我要做什么 | 对应指南 |
| --- | --- |
| 从一道自定义题开始 | [自定义 Benchmark 接入指南](../../../how-to/evaluation/benchmarks/onboard-custom-benchmark.md) |
| 查 Task 要求、交付物和验收步骤 | [接入开发规范](../../../how-to/evaluation/benchmarks/develop-benchmark.md) |
| 准备客户端、Docker 或企业版 JiuwenSwarm | [运行环境与部署](../../../how-to/evaluation/benchmarks/deploy-services.md) |
| 导入 SWE-bench Verified，配置其镜像源 | [SWE-bench 操作指南](../../../how-to/evaluation/benchmarks/deploy-swe-bench.md) |
| 查接口、包大小、harness、Trace 和指标 | [Benchmark 评测协议](../../../reference/evaluation/benchmark-protocol.md) |
