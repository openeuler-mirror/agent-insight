---
title: "自定义 Benchmark 接入指南"
description: "用一个单步 Linux Task 验证目录导入、Agent 作答和 Verifier 评分。"
keywords: ["Agent Insight", "Benchmark", "自定义评测", "需求确认"]
changefreq: monthly
---

## 从一个 Task 跑通

手上已有单步 Linux Harbor Task 时，直接从第 2 步导入。只有原始数据和评分脚本时，先把一道题整理成 Task，明确 Agent 应交付什么、Verifier 怎样判断完成。当前平台提供目录导入和管理员配置的 Harbor Hub 自动导入；网页 ZIP 上传和从原始数据自动生成 Task 仍是方案讨论项。

### 1. 准备一道题

以下示例让 Agent 写一个文件，Verifier 在同一环境读取它。建立目录 `hello-task/`，按下表保存四个文件。

| 文件 | 内容或作用 |
| --- | --- |
| `task.toml` | 写入下面的 Task 标识。题集内每道题的标识应唯一。 |
| `instruction.md` | 写一行题面：在 `/work/answer.txt` 写入一行文本 `hello`。 |
| `environment/Dockerfile` | 第一行写 `FROM python:3.12-slim`，第二行写 `WORKDIR /work`。执行机需要能获取该基础镜像。 |
| `tests/test.sh` | 使用下面的脚本生成 Harbor 的评分文件。 |

```toml
[task]
name = "hello-task"
```

```sh
#!/bin/sh
set -eu
mkdir -p /logs/verifier
reward=0
if [ -f /work/answer.txt ] && [ "$(cat /work/answer.txt)" = hello ]; then
    reward=1
fi
printf '%s\n' "$reward" > /logs/verifier/reward.txt
```

为 `tests/test.sh` 设置执行权限。打包自己的题时，将运行依赖放入任务环境，将评分逻辑放入 Verifier。若使用独立评分环境，还需要在 Task 中声明评分所用的作答产物，并让 Verifier 从该环境收到的产物读取答案。

### 2. 导入并核对快照

管理员在平台主机的 Agent Insight 仓库根目录执行以下命令。把示例路径替换为实际目录；多题数据集传入直接包含各 Task 子目录的父目录。

```sh
chmod +x /path/to/hello-task/tests/test.sh
npx tsx scripts/benchmark/install-dataset.ts --source /path/to/hello-task --name hello-benchmark
```

核对命令返回的 `id`、`datasetVersion` 和 `caseCount`，然后在「评测数据集」中打开题集，确认题号和题面。导入完成表示快照和索引已保存，真实作答和评分在实验阶段验证。当前导入入口支持单步 Task，题集级 `dataset.toml` 的选题和聚合配置暂不支持。[开发规范](develop-benchmark.md) · [Hub 与本地快照配置](deploy-swe-bench.md)

### 3. 用一次实验验证题目

在实验向导选择客户端上报的 Agent 和这个题集，再选择在线客户端、模型和 `hello-task`。通过环境准备后开始实验。客户端运行 Agent 和题目自带的 Verifier，平台收到 Trial 后展示结果。打开 Case 的「结果评测」查看题集评估器的判定，核对原始 reward 和评分日志。这个示例答对记 100 分，答错记 0 分；执行或评分故障单独排查。

修改题目后重新导入，并为新快照创建实验。对原 Case 点击「重跑」会从原快照再次调用 Agent。已有 Task 与新 harness 可以分别接入，在实验向导中组合验证。[运行环境](deploy-services.md) · [Benchmark 评测协议](../../../reference/evaluation/benchmark-protocol.md)
