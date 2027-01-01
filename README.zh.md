<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="apps/web/public/brand/logo-horizontal-dark.svg" />
    <img src="apps/web/public/brand/logo-horizontal-light.svg" alt="Agent Insight" width="400" />
  </picture>
</p>

<p align="center">
  <strong>让每一个 Agent 行为可观测、故障可定位、质量可度量、能力可进化。</strong>
</p>

<p align="center">
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-Apache--2.0-blue.svg" alt="License" /></a>
  <a href="https://nodejs.org/"><img src="https://img.shields.io/badge/node-%3E%3D22.13.0-43853d.svg" alt="Node" /></a>
  <a href="https://gitcode.com/openeuler/agent-insight"><img src="https://img.shields.io/badge/repo-gitcode-1f7ae0.svg" alt="Repo" /></a>
  <a href="https://gitcode.com/openeuler/agent-insight"><img alt="AtomGit G-Star" src="https://gitcode.com/openeuler/agent-insight/star/badge.svg?style=flat-square"></a>
</p>

<p align="center">
  <a href="README.zh.md">简体中文</a> |
  <a href="README.md">English</a>
</p>

---

## 📖 简介

随着 Agent 规模化落地，可靠性直接关系到业务连续性和用户体验。执行过程难以追溯，又缺少对可靠性的量化评估和持续监测，质量退化往往难以及时发现。故障发生后，开发者还需要定位原因、修复缺陷，并通过回归评测验证修复效果。

**Agent Insight** 是开源 Agent 可靠性平台，致力于构建「观测 → 评测 → 诊断 → 优化」的可靠性保障闭环。平台让原本难以追溯的 Agent 可观测、可度量、可治理，帮助生产级 Agent 做到「行为看得清、质量评得全、故障诊得准、服务跑得稳」，并通过持续验证不断改进。

<p align="center"><img src="docs/images/reliability-loop.png" alt="可靠性闭环" /></p>

---

## ✨ 功能特性

- 🔭 **观测** ：查看 Agent 的执行轨迹，追踪模型请求、工具与 Skill 调用、子 Agent 的执行过程，以及受支持框架上报的异常事件。

- 🛠️ **评测** ：支持 Benchmark、结果评测、轨迹评测和可靠性试验。可对已有轨迹评分，也可在受支持的设备上重跑任务，并使用内置或自定义评估器比较结果。

- 🧠 **诊断**：关联执行轨迹、运行上下文和异常事件，定位失败环节并查看诊断依据。

- 🔁 **优化**：根据诊断结论生成 Skill 优化草稿，检查文件差异，复测原用例并逐条对比实验结果。

- 🔌**生态**：通过插件、Hook 或 OTLP 接入 JiuwenSwarm、xiaoO、OpenCode、DeepSeek Harness 等 Agent 框架和工具。

- 🏠 **部署**：支持在本机或服务器上通过源码或容器部署。需要模型推理的功能使用用户配置的模型服务。

<p align="center"><img src="docs/images/logic-arch.png" alt="Agent Insight逻辑架构" /></p>

---

## 🏗️ 架构简介

Agent Insight 采用前后端分离架构。Web 前端提供控制台，并将业务请求转发给后端 REST API，由后端调用 Core 业务服务。Agent 采集器通过 OTLP 上报运行轨迹，设备客户端通过 WebSocket 接收平台任务，在本地执行并回传进度和结果。

<p align="center"><img src="docs/images/impl-arch.png" alt="Agent Insight实现架构" /></p>

---

## 🔌 支持平台

| 安装页选项                                                                                                 | 接入方式                      |
| ----------------------------------------------------------------------------------------------------- | ------------------------- |
| OpenCode、Claude Code、CodeAgent、OpenClaw、Hermes、xiaoO、JiuwenSwarm                                      | 选择对应的采集器，在 Agent 运行环境执行命令 |
| Qoder CN、Trae IDE、AcTrail、Pi Agent、Qwen Code、Codex、DeepSeek Harness、QwenPaw、MCTS（xGovernor）、WorkBuddy | 按平台提示配置插件、Hook 或会话采集      |
| Dify                                                                                                  | 配置原生 OTLP 上报              |
| LangChain / LangGraph、LlamaIndex、AutoGen                                                              | 单独选择框架，按说明配置 Python 应用    |

支持采集的框架范围大于可下发任务的范围。操作系统和安装包以[客户端安装页](docs/zh/how-to/platform/client-install.md)为准，实验能否执行请查看目标设备上报的能力。

[各框架接入检查表](docs/zh/how-to/observability/collectors.md) · [各 Agent 平台功能支持矩阵](docs/zh/how-to/agent-platform-support-matrix.md)

---

## 🚀 快速开始

你可以[手工部署](#手工部署)，也可以[通过 AI 助手安装部署](#通过-ai-助手安装部署)。两种方式都包括服务端安装、Agent 接入和链路验证。

### 手工部署

#### 1. 安装并启动服务端

在本分支仓库根目录选择一种方式。已有镜像或需要离线安装，请看[部署指南](docs/zh/how-to/platform/deploy.md)。

**镜像部署**

准备 Docker、Compose v2、Buildx 和 Python 3。以下示例在 x86-64 主机构建配套的 API、Web 和评分镜像。API 通过部署用的 Docker 套接字按需启动评分容器，拥有该 Docker 的管理权限。ARM64 主机请将所有 `amd64` 换成 `arm64`。未配置外部 ClickHouse 时，启动脚本会启用配套容器。

```bash
bash scripts/build-images.sh amd64 --version demo --load-only
AGENT_INSIGHT_API_IMAGE=agent-insight-api:demo-amd64 \
AGENT_INSIGHT_WEB_IMAGE=agent-insight-web:demo-amd64 \
EVALUATION_HARBOR_VERIFIER_IMAGE="agent-insight-verifier:$(python3 -IB deploy/images/verifier_version.py)-amd64" \
bash scripts/start-image.sh
```

**源码部署**

准备 Node.js ≥ 22.13、npm、Bash、Python ≥ 3.11、pip 和可访问的 ClickHouse。默认连接 `http://127.0.0.1:8123`。源码脚本不会安装 ClickHouse。

源码启动会检查服务端 Harbor 的评分接口和数据集导出命令。优先复用已有环境，缺失时通过 uv 或 Python 3.12 的 venv 和 pip 自动安装，安装失败会停止启动。

源码启动不会构建评分镜像。API 根据运行环境版本和自身架构，从[默认的华为云 SWR 仓库](extensions/evaluation/benchmarks/harbor/verifier-image.json) 拉取本地缺失的镜像。需要更换仓库或使用本地镜像时，在部署目录的 `.env` 中设置 [`EVALUATION_HARBOR_VERIFIER_IMAGE`](docs/zh/how-to/platform/deploy.md#准备评分镜像)。

```bash
bash scripts/start-source.sh
```

**停止服务**

源码部署在运行脚本的终端按 Ctrl+C。镜像部署沿用启动时的目录和环境文件，按[停止容器示例](docs/zh/how-to/platform/backup-and-restore.md#执行备份)执行 Compose 的 `stop`。保留数据库和文件卷。

> **执行实验前，请确认哪些机器需要 Docker。**
> - **服务端**运行普通实验、给已有 Trace 评分、为 Skill 实验评分或执行 Benchmark 追加评估器时，需要安装并启动 Docker，确保 API 能访问 Docker 并已[准备评分镜像](docs/zh/how-to/platform/deploy.md#准备评分镜像)。源码部署同样适用。
> - **执行设备**运行 [Harbor Benchmark](docs/zh/how-to/platform/harbor-benchmark.md) 时也需要 Docker。仅采集 Trace 或执行普通实验的本机作答时，设备无需安装 Docker。

#### 2. 访问看板并接入 Agent

首次启动自动准备部署目录的 `.env`。打开 `http://服务器IP:4311`，默认管理员为 `admin`，初始密码见 `PLATFORM_LOCAL_ACCOUNT_PASSWORD`。请妥善保管环境文件。远程设备接入时，要用该设备可访问的地址打开页面。

<p align="center"><img src="docs/images/login.png" alt="账号密码登录" width="680" /></p>

1. 使用采集数据所属的账号登录，打开 **配置 → 客户端安装**，选择 **OpenCode**。下图已遮挡安装凭据。
2. 点击 **复制安装命令**，在实际运行 OpenCode 的用户和环境下执行。Linux 和 macOS 默认同时安装常驻客户端，需要 Node.js ≥ 20.3。重新打开 Agent，使用已经配置好的模型。

![选择 OpenCode 并复制安装命令](docs/images/install.png)

#### 3. 运行任务并查看链路追踪

在终端运行 `opencode run '请计算 37 × 3 - 8，只返回整数'`。在 **运行观测 → 链路追踪** 搜索任务内容，点击对应记录，核对返回值 `103`。下图展示了[订单实战](docs/zh/tutorial/order-workflow.md)中进一步使用 Skill 的例子。

![按任务内容搜索订单 Trace](docs/images/trace.png)
![订单 Trace 的模型、Skill 与工具调用树](docs/images/trace-detail.png)

### 通过 AI 助手安装部署

把下面的提示词复制给能在本机执行命令的编程助手（如 Claude Code、Codex 或 OpenCode）。

```text
请在本机安装 Agent Insight 并接入我使用的 Agent，直接执行命令。
1. 阅读 https://raw.gitcode.com/openeuler/agent-insight/raw/master/README.zh.md 的「快速开始」和「支持平台」。检查已有部署、依赖和本机支持的 Agent（包括你自己），复用已有服务，保留原配置和数据。
2. 如需新装，将官方仓库的 master 检出到空目录。按同一版本的 docs/zh/how-to/platform/deploy.md 选择一种满足条件的部署方式。需要我登录时暂停，登录后按 docs/zh/how-to/platform/client-install.md 在对应 Agent 的运行环境执行「客户端安装」页生成的命令。不要在回复中展示密码、密钥或含凭据的命令。
3. 验证看板可访问，用无敏感信息的小任务检查「链路追踪」。告诉我访问地址、已验证的接入项和未完成的步骤，失败时按上述指南排查。
```

---

## 🧭 上手演练 — Skill 生成 → 评测 → 优化

### 注册模型

打开 **配置 → 模型注册**，新增模型，选择供应商，填写模型名、地址和所需凭据，点击 **测试连接并保存**。这份配置供平台分析使用。设备上的 OpenCode 继续使用自己的模型配置。

![模型连接配置](docs/images/model-config.png)

### 生成 Skill

在 **配置 → Skill 管理中心** 新建 Skill，选择上传或生成。例如，输入“生成一个订单查询 Skill，缺少订单号时先追问，查不到订单时禁止编造物流信息”。检查 `SKILL.md` 和脚本后保存并发布。

### 分析 Skill

1. 在指定版本的 **静态合规分析** 页面点击 **开始扫描**，查看分析标准、证据和建议。[打开方式](docs/zh/how-to/optimization/skills.md#创建和检查)
2. 在 **评测集** 中创建 Skill 触发分析评测集，核对“应触发”和“不应触发”的用例。在 **实验** 中选择该评测集并运行。
3. 要比较两个版本，复制实验，只改 Skill 版本。勾选两次实验，设定基线并[逐条对比](docs/zh/how-to/evaluation/skill-experiments.md)。

![订单 Skill 静态扫描入口和六项分析标准](docs/images/static.png)

### 优化 Skill

在故障诊断的根因报告中点击 **前往 Skill 优化**，确认优化点并配置策略。数据集实验沿用原执行配置，轨迹实验补充执行配置后可以复测。没有可复测实验或下发失败时，可下载 ZIP 自行验证。[查看优化和验证流程](docs/zh/how-to/optimization/skills.md)

---

## 🎯 实战教程 — 观测 → 诊断 → 修复 → 评测 → 优化

跟随[订单优惠实战](docs/zh/tutorial/order-workflow.md)核对每个环节。需要完整代码工程时，可跟做[内置 Coding Agent 示例](docs/zh/how-to/platform/coding-demo.md)。

| 步骤  | 操作                                                     | 验收依据                |
| --- | ------------------------------------------------------ | ------------------- |
| 00  | [准备环境](docs/zh/tutorial/README.md)                     | 采集器生效，能打开 Trace     |
| 01  | [观察执行](docs/zh/how-to/observability/view-traces.md)    | 找到 Skill 与脚本调用      |
| 02  | [检查诊断](docs/zh/how-to/diagnosis/diagnosis.md)          | 区分执行异常和业务答案错误       |
| 03  | [修复并下载](docs/zh/how-to/optimization/skills.md)         | 核对实际修改文件            |
| 04  | [评测新结果](docs/zh/how-to/evaluation/experiments.md)      | 固定用例和评估器，检查实际输出     |
| 05  | [比较版本](docs/zh/how-to/evaluation/skill-experiments.md) | A、B 两组分别核对分数和 Trace |

---

## 📚 文档

| 入口                                                          | 内容                       |
| ----------------------------------------------------------- | ------------------------ |
| [文档中心](docs/README.md) · [入门教程](docs/zh/tutorial/README.md) | 中英文指南和首次接入               |
| [操作指南](docs/zh/how-to/README.md)                            | 部署、账号、模型、观测、实验、诊断、优化及可靠性 |
| [参考文档](docs/zh/reference/README.md)                         | 配置、REST 契约、OTLP 和设备通信    |
| [概念与原理](docs/zh/README.md)                                  | 执行身份、数据流和开发导航            |
| [二次开发指南](docs/zh/develop-guide/README.md)                   | 接入新的 Agent 平台，开发数据库适配器、评估器和 RAS 组件 |
| [内部需求与设计](design/README.md)                                 | 模块设计及演进记录                |

---

## 项目生命周期

Agent Insight 目前处于**活跃开发和维护**阶段。`master` 是主要开发分支，用于合入新功能、缺陷修复和安全修复。

- **版本支持**。项目默认只维护最新官方发布版本。缺陷修复和安全修复随新的官方版本交付。旧版本如有延长支持安排，以项目公告为准。
- **停止维护与升级**。受支持版本停止维护时，维护者将在发布说明或仓库公告中列出受影响的版本、停止维护日期和建议升级的目标版本。升级前请参阅[升级与回滚指南](docs/zh/how-to/platform/upgrade-and-rollback.md)。
- **问题反馈**。缺陷、功能建议和安全修复均通过项目仓库的 Issue 提交。

## 🤝 参与贡献

欢迎通过问题反馈、文档改进、测试和代码提交参与项目。

请根据 PR 的目标社区选择对应的 CLA 和贡献指南：**向 openEuler 社区提交贡献，就签署 openEuler CLA；向 openJiuwen 社区提交贡献，就签署 openJiuwen CLA。**

| 目标社区与仓库                                                                  | CLA 签署入口                                                                   | 社区贡献指南                                                                             |
| ------------------------------------------------------------------------ | -------------------------------------------------------------------------- | ---------------------------------------------------------------------------------- |
| [openEuler/agent-insight](https://gitcode.com/openeuler/agent-insight)   | [openEuler CLA](https://clasign.osinfra.cn/sign/6983225bdcbb19710248ccf0)  | [openEuler 贡献指南](https://www.openeuler.org/zh/community/contribution/detail.html)  |
| [openJiuwen/agent-insight](https://gitcode.com/openJiuwen/agent-insight) | [openJiuwen CLA](https://clasign.osinfra.cn/sign/68ee0908765718ad08bab9ee) | [openJiuwen 贡献指南](https://gitcode.com/openJiuwen/community/blob/main/README_CN.md) |

1. 在目标社区仓库的 Issue 中反馈问题，附上版本、复现步骤和已脱敏日志；较大的功能改动请先讨论方案。
2. 提交代码前完成对应社区的 CLA 签署，阅读该社区的贡献指南及仓库 [AGENTS.md](AGENTS.md)。
3. Fork 目标社区仓库并创建工作分支，完成改动及相关文档更新，运行 `npm test`，然后向同一社区仓库提交 PR，说明改动目的和验证结果。

---

## 📝 开源许可证

本项目采用 [Apache-2.0](LICENSE) 开源协议。历史 MIT 声明保留于 [LICENSE-MIT-Historical](LICENSE-MIT-Historical)，独立组件按各自许可证分发；第三方信息见 [Third_Party_Open_Source_Software_Notice.txt](Third_Party_Open_Source_Software_Notice.txt)。

---

## 免责声明

本产品仅作为流程编排工具，不包含 AI 模型能力；用户在连接 AI 模型用于特定业务场景时，需自行承担欧盟 AI 法案等相关合规义务。
