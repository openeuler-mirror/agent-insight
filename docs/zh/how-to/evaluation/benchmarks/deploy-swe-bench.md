---
title: "SWE-bench 部署指南"
description: "说明 SWE-bench 数据集、执行工作区及评测镜像的配置方法与部署验收要求。"
keywords: ["Agent Insight", "SWE-bench", "基准评测", "部署验收"]
changefreq: "monthly"
---

# 使用 Harbor 运行 SWE-bench

使用 `bash scripts/start.sh` 启动平台时，默认按 `config/benchmark/platform.yaml` 中的配置从 Harbor Hub 导入 SWE-bench Verified。首次导入需要平台主机安装 Harbor CLI 并能访问 Hub。后续启动会复用已导入的快照。如果 `platform.local.yaml` 定义了 `benchmarks.datasets`，它会覆盖默认题集列表。

客户端需要能获取任务的基础镜像和原包评分脚本使用的依赖。也可以手动导入一个上游 Task 目录用于单题验证。

```sh
npx tsx scripts/benchmark/install-dataset.ts --source /path/to/pallets__flask-5014 --name SWE-bench
```

在向导选择数据集、在线客户端、Agent 和模型。每题在所选客户端完成一次作答和评分，平台从该 Trial 展示结果。单题重跑会重新调用 Agent。

## SWE-bench Verified 下载源

从 Hub 导入 `swe-bench/swe-bench-verified` 时，数据集来源随派题下发，执行客户端据此启用 `executor.yaml` 中对应的镜像规则。

- 本地 Linux Docker 任务使用官方 SWE-bench x86_64 镜像时，客户端依次查本机缓存和配置中的 SWR 仓库。SWR 镜像以 `instance_id` 为标签，核对架构后以原镜像名交给 Harbor。原 Dockerfile 仍用于构建题目层。镜像未命中时由 Harbor 访问上游。客户端以 `[Harbor image]` 记录来源。
- Verifier 通过 Python `requests.get` 访问固定提交的 GitHub Raw 文件时，客户端先尝试 GitCode，再限时回退到原地址。实际请求来源可在 Verifier 日志中查看。

## 准备链路上传

更新 Insight 客户端，并配置实验所属用户的 `AGENT_INSIGHT_API_KEY`。xiaoO 的任务沙箱需要 Python 3.10 或以上才能运行随客户端下发的 Insight Collector。Collector 在作答结束时将 OTLP JSON 写入 Harbor 日志目录，客户端取回后上传。没有可用的 Python 时，该次作答仍可评分，单题会提示缺少链路。对于输出 ATIF 的 harness，客户端使用 `uv` 和 Python 3.12 或以上做转换，离线执行机需要提前缓存转换依赖。入库后可从单题详情打开链路。 [链路上传协议](../../../reference/evaluation/benchmark-protocol.md#harbor-benchmark-链路跟踪)
