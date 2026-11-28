# Harbor 框架调研及其在 Agent Insight Benchmark 实验中的集成价值

对 Agent Insight 而言，Harbor 的集成价值首先体现在**更快用上已有 Benchmark**。同一套任务格式与 Agent 接口，还能让新增题集用于评测已有 Agent，让新 Agent 直接接受已有题集的检验。在这一基础上，研究者可以固定任务和运行条件，比较加载某项 Skill 前后的表现。本文依据 Harbor 官方文档与 Agent Insight 仓库版本 `8b49956d` 的实验能力分析这些收益。[Harbor 核心概念](https://docs.harborframework.com/core-concepts) · [Agent Insight Benchmark 接入开发规范](docs/zh/how-to/evaluation/benchmarks/develop-benchmark.md)

## 一、Harbor 是什么？

### 1.1 框架定位

Harbor 是一个用于运行和评测 AI Agent 的框架，让研究者可以用同一套任务比较不同 Agent 的表现。Benchmark 规定评哪些任务、按什么规则判定完成。Harbor 按这些规则组织执行与评分。一套 Benchmark 的某个版本或子集通常对应一个数据集（Dataset），其中每个 Task 都包含独立运行和验证所需的定义。[Harbor 核心概念](https://docs.harborframework.com/core-concepts)

![Harbor 框架总览：任务、模型、Agent、沙箱和 Skills 接入运行引擎，运行记录与产物可用于评分、分析和优化](docs/images/agent/evaluation/harbor/framework-overview.png)

*图 1　Harbor 评测框架总览* · [Harbor 官方文档](https://docs.harborframework.com/)

Harbor 用**统一的任务格式**描述任务指令、运行环境和验证规则，使同一套任务可以在不同的 Agent、模型和沙箱组合下运行。Harbor 仓库提供了将部分已有 Benchmark 转换为这一格式的代码，开发者也可以按规范编写任务、组织自己的评测数据集，或通过框架接口接入**自定义 Agent**。

- **上方 · 评测输入**　任务（Task）规定目标和完成条件。Agent 调用模型（Model），在沙箱（Sandbox）中执行任务，也可使用配置的技能（Skills）。[Job 中的 Skills](https://docs.harborframework.com/jobs/skills)
- **中央 · 运行引擎**　Harbor Rollout Engine 按选定的配置调度任务，支持多次尝试并行运行。[Harbor 核心概念](https://docs.harborframework.com/core-concepts)
- **下方 · 结果与用途**　验证器为作答评分。执行轨迹与产物可用于分析 Agent 行为、检查任务质量和比较优化前后的表现。

### 1.2 一次评测如何运行

一次批量评测称为 **Job**。研究者从数据集中选择任务，指定 Agent、模型、沙箱和尝试次数。Harbor 将配置展开为一组 **Trial**，每个 Trial 对应一个 Agent 对一个任务的一次尝试。[Harbor 核心概念](https://docs.harborframework.com/core-concepts)

```mermaid
flowchart TD
    J["配置 Job：选择任务、Agent、模型和沙箱"] --> P["按配置和尝试次数生成各个 Trial"]
    subgraph T["每个 Trial：一个 Agent 对一个任务的一次尝试"]
        S["按任务定义准备沙箱"] --> A["Agent 读取任务指令并作答"]
        A --> V["Verifier 检查作答产物或环境状态"]
        V --> R["保存本次得分和验证记录"]
    end
    P --> S
    R --> M["按数据集指标汇总各 Trial 的结果"]
```

*图 2　一次 Harbor 评测的执行流程。框内步骤在每个 Trial 中执行，最后由 Job 汇总结果。* [Harbor 核心概念](https://docs.harborframework.com/core-concepts)

每次尝试开始时，Harbor 按任务定义准备沙箱，并将指令交给 Agent。Agent 调用模型和工具完成作答后，验证器（Verifier）检查提交物或环境的最终状态，按任务规则给分。Harbor 为每次尝试分别保存结果，再按数据集的指标汇总整个 Job。[Harbor 任务规范](https://docs.harborframework.com/tasks/overview) · [数据集指标](https://docs.harborframework.com/datasets/metrics)

## 二、Harbor 有哪些功能？

### 2.1 定义任务与组织数据集

一个典型的单步任务用一个目录组织。任务指令、环境定义和验证规则分别存放，Harbor 在不同运行阶段读取对应内容。[Harbor 任务规范](https://docs.harborframework.com/tasks/overview)

| 任务包内容 | 在评测中承担的工作 |
| --- | --- |
| `instruction.md` | 向 Agent 说明任务目标、可用输入和交付要求。 |
| `task.toml` 与 `environment/` | 声明运行配置、资源和超时，通过镜像或 Dockerfile 等环境定义提供初始文件与依赖。 |
| `tests/test.sh` 与测试资源 | 检查作答产物或环境状态，按任务规则计算奖励。 |
| `solution/solve.sh`（可选） | 提供参考解。任务作者可用 Oracle Agent 执行参考解，检验环境与判分规则是否认可已知正确的作答。 |

已有数据集可以按 Harbor Hub 上的名称和版本引用，也可以从本地目录运行。创建自己的数据集时，最简单的方式是把多个任务目录放在同一父目录下。也可以通过 `dataset.toml` 引用任务目录，让不同数据集共用任务定义、分别维护选题范围。[创建 Harbor 数据集](https://docs.harborframework.com/datasets/create-a-dataset) · [运行数据集](https://docs.harborframework.com/jobs/run-a-job)

### 2.2 接入 Agent 与沙箱

Harbor 已为 Codex、Claude Code、OpenCode 等 Agent 提供适配器。同一套任务可以分别交给这些 Agent，保留题目与验证器，比较实际作答。接入自定义 Agent 时，可实现 `BaseAgent` 接口，处理初始化、接收指令和执行任务。命令行 Agent 可以安装在任务沙箱内，外部 Agent 也可以在沙箱外运行决策循环，通过环境接口执行命令和读写文件。[预集成 Agent](https://docs.harborframework.com/agents/pre-integrated-agents) · [自定义 Agent](https://docs.harborframework.com/agents/custom-agents)

沙箱决定任务实际在哪里运行。Harbor 支持本地 Docker，也支持 Daytona、Modal 等远端后端；自定义后端可实现 `BaseEnvironment`。替换后端时，需要核对它能否满足任务对镜像、硬件资源、网络访问和容器编排的要求。比较 Agent 时，应固定题集版本、验证器、可兼容的模型和资源预算，以便解释分数差异。[沙箱及能力对照](https://docs.harborframework.com/sandboxes/pre-integrated-sandboxes) · [Harbor 核心概念](https://docs.harborframework.com/core-concepts)

### 2.3 配置与批量运行评测

通过命令行运行评测时，使用 `harbor run` 选择本地任务路径（`-p`）或带版本的数据集（`-d`），并指定 Agent（`-a`）、模型（`-m`）和沙箱（`-e`）。需要重复运行同一配置时，可以将参数保存为 Job 配置文件，通过 `--config` 加载。[运行 Job](https://docs.harborframework.com/jobs/run-a-job)

批量评测需要区分**计划尝试次数**与**并发上限**。前者（`-k`）决定每个任务在给定 Agent 和模型配置下要独立作答多少次，后者（`-n`）限制同时运行的 Trial 数量。异常重试由 `-r` 单独控制。[Job 参数](https://docs.harborframework.com/jobs/run-a-job)

```mermaid
flowchart LR
    C["选定任务、Agent 和模型"] --> P["生成计划内的 Trial"]
    K["每个任务的尝试次数"] --> P
    P --> R["调度执行"]
    N["并发上限"] --> R
    R --> O["逐次记录结果"]
```

*图 3　Job 根据尝试次数生成运行计划，再按并发上限调度执行。*

平台集成还可以使用程序接口。Python 进程可根据 `JobConfig` 创建并运行 Job；若由独立服务承接作业，启动 `harbor serve` 后，可通过 `POST /jobs/submit` 提交配置，保存返回的 `job_id`，再查询 `GET /jobs/{job_id}` 和该 Job 下各次运行的结果。作业进入结束状态后，调用方仍需检查每次运行的奖励和错误类型，才能判断哪些题有有效评分。[Python 调用示例](https://docs.harborframework.com/agents/pre-integrated-agents) · [Harbor 服务 API](https://docs.harborframework.com/harbor-serve/api-server)

### 2.4 评分与查看结果

评分分为两层。**任务验证器决定一次作答得多少分，数据集指标决定如何汇总这些分数。** 验证脚本可向 `/logs/verifier/reward.txt` 写入单个数值，也可通过 `reward.json` 写入具名奖励。多维奖励保留各项评分的名称和数值。Harbor 默认按维度求均值，将缺失奖励或缺失维度计为零；题集作者也可以提供 `metric.py` 定义自己的汇总规则。[验证器输出](https://docs.harborframework.com/tasks/overview) · [数据集指标](https://docs.harborframework.com/datasets/metrics)

运行 `harbor view jobs` 可从 Job 概览进入单个 Trial。Job 概览展示整体表现，Trial 详情保留验证器输出和收集到的作答产物。若 Agent 适配器生成了标准轨迹（ATIF），还可以查看作答过程中的交互与操作记录。得分、提交物和轨迹分别回答“完成得怎样”“交付了什么”和“怎样得到这个结果”。[Harbor 结果浏览器](https://docs.harborframework.com/results/view-job-results) · [ATIF 轨迹格式](https://docs.harborframework.com/agents/atif)

### 2.5 使用与开发 Job 插件

Harbor 允许插件在 Job 和 Trial 运行期间响应事件。开发者可以继承 `BaseJobPlugin`，在 Job 启动时注册所需的回调，例如在每次 Trial 结束时导出轨迹，或在整个 Job 结束时汇总结果。插件运行在 Harbor 进程中，安装到同一 Python 环境后，可在启动评测时通过 `--plugin` 启用。[自定义插件与生命周期](https://docs.harborframework.com/plugins/custom-plugins)

官方插件 **`atif2otel`** 将 Agent 生成的 ATIF 轨迹（`agent/trajectory.json`）转换为 OpenTelemetry（OTel）链路数据。模型调用、工具调用和子 Agent 活动会映射为相应的 span。配置 `output_dir` 后，可以在 Job 结束时将各次 Trial 的轨迹导出为本地文件；配置 MLflow 服务地址后，可以在每次 Trial 结束时上传轨迹，在 MLflow 的 Trace 页面查看调用层级与耗时。[官方插件说明](https://docs.harborframework.com/plugins/existing-plugins#atif-to-opentelemetry) · [atif2otel 实现](https://github.com/harbor-framework/harbor/blob/main/packages/harbor-atif2otel/src/harbor_atif2otel/plugin.py)

## 三、集成 Harbor 对 Agent Insight 的 Benchmark 实验有什么价值？

### 3.1 复用 Harbor 已有的 Benchmark，降低新增评测集的成本

对于已经提供 Harbor 任务包的 Benchmark，题目指令、运行环境和验证规则已经准备好。Agent Insight 接入 Harbor 的价值在于，后续引入这类题集时，可以直接沿用这些资产，减少逐题构造环境、重写判分逻辑和维护专用运行流程的工作。这里可以强调**降低重复开发成本**，具体节省多少工时留给实际接入验证。

以 Terminal-Bench 为例，安装 Harbor 的 Modal 扩展并配置好 Modal 和模型凭据后，可以按版本选取已有题集，直接沿用其中的任务环境和验证器。下面的命令选取 1 道题，让 Claude Code 在支持 GPU 的 Modal 沙箱中尝试 1 次。[Terminal-Bench 官方运行说明](https://www.tbench.ai/run) · [Harbor 选题参数](https://docs.harborframework.com/jobs/run-a-job)

```bash
harbor run -d terminal-bench/terminal-bench@4.1.0 \
  -a claude-code -m anthropic/claude-sonnet-5 \
  -e modal -l 1 -k 1
```

### 3.2 独立扩展 Benchmark 和 Agent，实现双向复用

Harbor 用任务格式描述“评什么、怎么判分”，用 Agent 接口约定“由谁执行”。只要 Agent、模型和沙箱满足任务要求，题集与 Agent 就可以分别扩展。对 Agent Insight，这意味着一次新增接入可以用于多组实验。[创建 Harbor 数据集](https://docs.harborframework.com/datasets/create-a-dataset) · [自定义 Agent](https://docs.harborframework.com/agents/custom-agents)

![通过 Harbor 任务格式接入新题集，通过 Agent 接口接入新 Agent，分别复用已有 Agent 和题集](docs/images/agent/evaluation/harbor/benchmark-agent-reuse.png)

*图 4　Benchmark 与 Agent 的双向复用。新题集按统一任务格式组织后，可用于评测已有 Agent；新 Agent 按接口接入后，可运行已有的兼容题集。*

| 新增内容 | 可以复用什么 | 能回答的实验问题 |
| --- | --- | --- |
| 一套新 Benchmark | 将原有题目封装为 Harbor 任务，或按规范编写新任务，即可让多个兼容的已有 Agent 在同一套题上作答，共用验证器。 | 面对新任务，哪些 Agent 表现更好？差异集中在哪类题上？ |
| 一个新 Agent | 接入后可以选用多个已有题集，沿用各自的环境和评分规则，并在相同设置下与已有 Agent 比较。 | 新 Agent 在哪些能力上有提升？换一套题后，优势是否仍然成立？ |

这种复用也能延伸到研究者熟悉的实验流程。结合 Agent Insight 的实验展示，研究者可以先看整批表现，再打开拉开差距的题目，对照两种 Agent 的作答产物和验证证据；遇到运行中断，可以按原配置重试该题并保留两次记录。题集或 Agent 换了，研究者仍能用同一套方法比较和复核结果。[平台 Benchmark 实验指南](docs/zh/how-to/evaluation/mcts-experiments.md) · [平台重试与评测规范](docs/zh/how-to/evaluation/benchmarks/develop-benchmark.md)

### 3.3 在相同任务和运行条件下，对照评估 Skill 的效果

Harbor 可以在评测运行时向兼容的 Agent 执行程序（harness）提供 Skill。对 Agent Insight，这使同一道 Benchmark 任务可以成为一组对照：固定题集版本、Agent、模型、沙箱、运行预算和验证器，仅让实验组加载指定版本的目标 Skill，对照组保持该 Skill 不可用。两组保留相同的其他 Skills，并按相同计划独立尝试多次，就可以同时观察得分差异和运行间的波动。[Harbor 运行时提供 Skills](https://docs.harborframework.com/jobs/skills) · [任务自带 Skills 与 Agent 兼容性](https://docs.harborframework.com/tasks/skills)

```mermaid
flowchart TD
    C["同一题集、运行配置与尝试计划"] --> A["对照组：不加载目标 Skill"]
    C --> B["实验组：加载目标 Skill"]
    A --> V["用同一验证器评分，按同一口径汇总"]
    B --> V
    V --> S["比较整批指标与波动"]
    V --> D["逐题对照得分、产物与可用轨迹"]
```

*图 5　两组实验只改变目标 Skill 的可用性，既比较总体效果，也保留逐题解释差异的依据。*

**整批指标回答“总体是否改善”，逐题对照回答“哪些任务受益或退化”。** 即使两组均分接近，也可能是一类任务的提升抵消了另一类任务的退化。此时，作答产物和评测证据可以指出哪项要求的完成情况发生了变化；如果链路追踪记录了 Skill 的读取或调用，还可以核对 Agent 是否实际使用了它，并观察后续操作。将这些证据与多次尝试的得分放在一起，研究者才有依据判断这项 Skill 适合用于哪些任务、哪些行为仍值得改进。[Harbor Trial 结果与轨迹](https://docs.harborframework.com/results/view-job-results) · [Agent Insight Skill 对照实验指南](docs/zh/how-to/evaluation/skills/ab-test.md)
