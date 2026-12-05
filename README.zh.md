<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="public/brand/logo-horizontal-dark.svg" />
    <img src="public/brand/logo-horizontal-light.svg" alt="Agent Insight" width="400" />
  </picture>
</p>

<p align="center">
  <strong>让每一个 Agent 可靠运行、行为可观测、故障可定位、质量可度量、能力可进化。</strong>
  <br/>
  <em>面向 Agent 全生命周期的开源AgentOps平台 — 观测 · 评测 · 诊断 · 优化 · 可靠性 一体化</em>
</p>

<p align="center">
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-Apache--2.0-blue.svg" alt="License" /></a>
  <a href="https://nodejs.org/"><img src="https://img.shields.io/badge/node-%3E%3D20.9.0-43853d.svg" alt="Node" /></a>
  <a href="https://gitcode.com/openJiuwen/agent-insight"><img src="https://img.shields.io/badge/repo-gitcode-1f7ae0.svg" alt="Repo" /></a>
</p>

<p align="center">
  <a href="README.zh.md">简体中文</a> |
  <a href="README.md">English</a>
</p>

---

## 免责声明

本产品仅作为流程编排工具，不包含 AI 模型能力；用户在连接 AI 模型用于特定业务场景时，需自行承担欧盟 AI 法案等相关合规义务。

---

## 📖 简介

随着 Agent 在各行业的落地，开发者面临五大痛点：① Agent 运行链路如同黑盒，难以追溯完整执行过程；② 可靠性缺少体系化量化评估，业务可用度难以判定；③ 隐性质量退化无法提前感知，多为事后才发现问题；④ 故障根因定位全靠人工，诊断经验无法沉淀复用；⑤ 缺少评测与自动化优化闭环，Agent 无法实现持续进化。

**Agent Insight** 是开源 AgentOps 平台，致力于构建「观测 → 评测 → 诊断 → 优化」持续运转的能力闭环，以及贯穿全流程的可靠性保障能力，将黑盒化的Agent转化为可观测、可度量、可治理的可信资产，使生产级Agent做到"行为看得清、故障诊得准、服务跑得稳"，并持续进化。目前，Agent Insight已适配OpenCode、Claude Code、Hermes、Trae IDE、JiuwenSwarm等10+个主流Agent平台。

---

## 🤖 交给你的 AI 助手（推荐）

不想手动配置？把下面整段复制给你的编程助手（Claude Code / Codex / OpenCode 等），它会装好平台、接入本机 Agent，并告诉你怎么打开：

```text
请把 Agent Insight 装到本机，并接入我常用的 Agent。命令你自己执行。
1. 读 https://raw.gitcode.com/openeuler/agent-insight/raw/master/README.zh.md 的「支持平台」表，查 Agent Insight 支持哪些 Agent、接入参数名是什么，对照本机装了哪些（也算上你自己）。
2. 在空目录（如 ~/agent-insight）里执行 npx agent-insight install --frameworks <匹配到的参数名，逗号分隔>；末尾「步骤 5」添加技能失败可忽略；报 Invalid framework list 就按 docs/zh/how-to/platform/qa.md 里的可选值改正重试，其它失败也读这一页的排查方法。
3. 自检后告诉我怎么打开使用。
```

---

## ✨ 功能特性

- 🔭 **链路追踪** · 采用白盒追踪机制完整还原Agent端到端执行链路，提供调用树、时序时间线等视图，全局视角分析Agent行为轨迹。
- 🛠️ **多维评测** · 覆盖Benchmark、结果、轨迹、可靠性四大评估维度，预置 20 + 评估器，支持自定义扩展，实现全面、精准评测，支撑 Agent 上线质量校验。
- 🧠 **智能诊断** · 记忆、反思、规划、行动、系统五维认知归因，搭配预检‑检测‑归因三阶段分析，融合确定性规则与 LLM 语义判别，实现分钟级故障精准定位。
- 🔁 **闭环优化** · 以问题为驱动，融合问题归并（问题去重排序，降本提效）、编辑范围约束（规避优化器误删、大幅改动基线脚本）、自验证闭环能力，实现 Skill 持续迭代，保障优化后效果不劣于基线。
- 🛡️ **可靠保障** · 覆盖事前 Agent 故障注入与可靠性评估、事中故障检测与恢复、事后可靠性自演进，保障 Agent 稳定可靠运行。
- 🔌 **生态兼容** · 基于 OpenTelemetry 等业界标准协议，通过原生插件或 OTLP 上报无缝兼容 OpenCode、Claude Code、Hermes、JiuwenSwarm 等多种 Agent 平台。
- 🏠 **自主部署** · 支持本地或服务器部署，运行数据自主可控；需要模型推理的功能连接用户配置的外部模型服务。

---

## 🏗️ 架构简介

平台由 Agent 接入、应用服务和数据存储三部分组成：

- **Agent 接入**：通过原生插件、Hook、文件采集器或 OTLP 接收 Agent 执行数据，不同平台采用各自支持的接入方式。
- **应用服务**：使用 Next.js、React 和 TypeScript 提供 Web 看板与 API，组织链路查询、评测、诊断、Skill 生成和优化流程。
- **数据存储**：通过 Prisma 和数据库适配层管理运行记录与任务数据，默认使用本地 SQLite；其他数据库配置见开发者指南。

需要模型推理的步骤调用用户配置的模型服务，平台不内置 AI 模型。架构与模块说明见[开发者指南](docs/zh/explanation/platform/developer-index.md)。

<p align="center">
  <img src="docs/images/architecture.png" alt="Agent-Insight 架构图" />
</p>

### Agent Insight 在 openJiuwen 架构中的位置

Agent Insight 是 openJiuwen 架构中负责观测、评测、诊断和优化的组件，对应下图右下方的高亮区域。

<p align="center">
  <img src="docs/images/openjiuwen-architecture.png" alt="openJiuwen 整体架构，右下方高亮显示 Agent Insight" />
</p>

---

## 🔌 支持平台

Agent Insight 已接入以下 Agent 平台，更多平台持续接入中：

| Agent 框架              | 采集方式       |
|:--------------------- |:---------- |
| OpenCode              | 原生插件       |
| Claude Code           | OTLP 上报    |
| Qwen Code             | Hook 采集器   |
| QwenPaw               | Hook 插件     |
| Hermes                | 原生插件       |
| Trae IDE              | VS Code 插件 |
| JiuwenSwarm           | OTLP 上报    |
| LangChain / Langgraph | OTLP 上报    |
| LlamaIndex            | OTLP 上报    |
| Dify（Workflow / Agent 轨迹） | OTLP 上报 |
| OpenClaw              | OTLP 上报    |
| Codex                 | Hook 采集器   |
| Pi Agent              | Hook 采集器   |
| Qoder CN              | 原生插件       |
| DeepSeek Harness      | 原生插件       |
| xiaoO                 | Hook 采集器   |
| CodeAgent             | OTLP 上报    |
| AcTrail               | OTLP 上报    |
| WorkBuddy             | 文件采集器     |

## 🚀 快速开始

### 1. 安装服务端

**环境要求**

- Node.js >= 20.9.0
- 3000 端口未被占用

提供以下三种安装方式，可根据实际应用场景任选其一：

#### 方式一：使用 npm 快速部署（推荐）

通过包管理工具直接安装，适用于快速启动及基础使用的场景。

```bash
npx agent-insight install
```

一键安装会启动平台并执行 Agent 接入流程；选择 OpenCode 时，接入脚本会同时安装
Agent RAS inproc 插件。RAS runtime 保存到 `~/.agent-insight/ras/runtime/`，重复安装
会复用当前版本。平台与 OpenCode 不在同一运行环境时，应先启动平台，再在 OpenCode
实际运行的机器执行看板“安装指导”生成的命令。也可以稍后单独执行
`npx agent-insight install-ras`。

**平台服务管理命令参考：**

| 命令                                    | 说明               |
|:------------------------------------- |:---------------- |
| `npx agent-insight install`           | 一键安装平台及所有组件      |
| `npx agent-insight start`             | 启动服务（默认 3000 端口） |
| `npx agent-insight start --port <端口>` | 指定端口启动           |
| `npx agent-insight stop --port <端口>`  | 停止指定端口的服务        |
| `npx agent-insight restart`           | 重启服务             |
| `npx agent-insight status`            | 查看服务运行状态         |
| `npx agent-insight logs`              | 查看服务日志           |
| `npx agent-insight install-ras`       | 安装或更新 Agent RAS  |

#### 方式二：基于源码构建

适用于需要二次开发或深度定制的场景。

```bash
git clone https://gitcode.com/openeuler/agent-insight.git
cd agent-insight
npm install
# 构建 Trae IDE 采集器插件（生成 scripts/trae-collector/agent-insight-trae-collector-0.1.0.vsix）
(cd scripts/trae-collector && npm install && npm run build)
```

#### 方式三：使用 Docker 镜像部署

适用于服务器部署或希望应用容器与数据目录分离的场景。镜像已发布为多架构，`x86_64` 服务器会自动拉取 `linux/amd64`，`aarch64` 服务器会自动拉取 `linux/arm64`。

**用法一：在线拉取 Docker Hub 镜像**

```bash
docker pull karaggagent/agent-insight:latest

mkdir -p ~/.agent-insight/data
chmod -R 777 ~/.agent-insight

docker run -d \
  --name agent-insight \
  --restart unless-stopped \
  -p 3000:3000 \
  -v ~/.agent-insight:/data/agent-insight \
  karaggagent/agent-insight:latest
```

生产环境如需锁定版本号，可以把 `latest` 换成固定版本，例如 `karaggagent/agent-insight:0.5.0`。

**用法二：离线导入 `.tar` 镜像**

如果服务器无法访问 Docker Hub，可以先拿到离线镜像包，例如 `agent-insight-0.5.0-image.tar`，再导入运行：

```bash
docker load -i agent-insight-0.5.0-image.tar
docker images | grep agent-insight

mkdir -p ~/.agent-insight/data
chmod -R 777 ~/.agent-insight

docker run -d \
  --name agent-insight \
  --restart unless-stopped \
  -p 3000:3000 \
  -v ~/.agent-insight:/data/agent-insight \
  karaggagent/agent-insight:0.5.0
```

**用法三：挂载源码运行，代码更新后重启即可生效**

适用于服务器要跟着最新代码跑、又不想每次改动都重新打镜像的场景。给容器加一个 `AGENT_INSIGHT_SOURCE_DIR` 环境变量，指向挂载进来的源码目录：

```bash
git clone https://gitcode.com/openeuler/agent-insight.git /srv/agent-insight

docker run -d \
  --name agent-insight \
  --restart unless-stopped \
  -p 3000:3000 \
  -e AGENT_INSIGHT_SOURCE_DIR=/src \
  -v /srv/agent-insight:/src:ro \
  -v ~/.agent-insight:/data/agent-insight \
  karaggagent/agent-insight:latest
```

之后更新代码只需要 `git pull` 加一次重启，容器会按最新源码重新构建再启动：

```bash
cd /srv/agent-insight && git pull
docker restart agent-insight
```

不配置 `AGENT_INSIGHT_SOURCE_DIR` 时行为与之前完全一致，仍然直接运行镜像里打好的 `agent-insight` npm 包。依赖用的是镜像预装的那一份，所以源码改了 `package.json` 新增依赖时需要重新构建镜像，详见 [5 分钟上手](docs/zh/tutorial/platform/01-quick-start.md)。

容器内 `/data/agent-insight` 对应宿主机当前用户的 `~/.agent-insight`，默认 SQLite 数据库位于 `~/.agent-insight/data/witty_insight.db`。升级镜像时保留这个挂载目录即可复用数据。

Docker 容器只运行 Agent Insight 服务端，不会修改宿主机的 OpenCode 配置。选择
OpenCode 接入时，请在 OpenCode 实际运行的宿主机或容器中执行看板“安装指导”生成的
命令；该命令会使用与服务端匹配的 Agent Insight npm 包版本安装 RAS，不会跟随不确定的
`latest`。安装脚本只下载该版本 tarball，不会通过 `npx` 安装整套看板依赖；完成后会
只读预检 RAS 事件端点。源码联调若使用尚未发布的版本，可在平台进程设置
`AGENT_INSIGHT_CLIENT_PACKAGE_SPEC=<可由 Agent 主机访问的 .tgz URL>`。

更多部署、升级和排查说明见 [5 分钟上手](docs/zh/tutorial/platform/01-quick-start.md)。

**启动服务**

源码安装完成后，在仓库根目录执行以下命令启动服务；npm 安装使用前文的 `npx agent-insight start`：

```bash
# 启动服务端，默认端口是3000
bash scripts/start.sh
```

默认使用 `~/.agent-insight/data/witty_insight.db`；如需自定义数据库路径，可在 `~/.agent-insight/.env` 中设置 `DATABASE_URL="file:/absolute/path/to/witty_insight.db"`。

如需安装和配置 SWE-bench 等 Benchmark，请参阅[《Benchmark 整体服务安装指南》](docs/zh/how-to/evaluation/benchmarks/deploy-services.md)。

**停止服务**

如果需要停止运行，在工作目录下执行以下命令。该脚本将安全关闭 Next.js 服务端及所有相关的后台子进程：

```bash
bash scripts/stop.sh
```

**访问看板**

浏览器打开 `http://localhost:3000`，使用个人邮箱登录即可。

<p align="center">
  <img src="docs/images/login.png" alt="登录" />
</p>

### 2. Agent 平台接入

当前系统支持与多种主流 Agent 平台（包括但不限于 OpenCode、Claude Code 等）集成。为实现数据采集与能力观测，需在目标 Agent 平台中配置并安装 Agent Insight 插件。各平台的插件安装流程基本通用，以下以 Linux 环境下的 OpenCode 平台为例，说明 Agent Insight 插件的具体安装与配置方式：

1. 在看板的 **安装指导** 页面选择对应的 Agent 平台，并复制生成的插件安装命令。

   <p align="center"><img src="docs/images/guide.png" alt="安装指导" /></p>

2. 在目标 Agent 平台所在的服务器终端执行该安装命令，根据交互提示完成对应平台的插件安装配置。

   <p align="center"><img src="docs/images/guide-framework.png" alt="选择运行时" /></p>

3. 验证接入配置：在 Agent 平台中触发一次测试任务（仍以 OpenCode 为例，执行任意基础命令）。

   ```bash
   opencode run 'hello'
   ```

4. 登录 Agent Insight 看板，进入 **链路追踪** 页面。若能观测到刚才执行的测试任务链路数据上报，即表明 Agent 平台已成功接入并正常工作。

   <p align="center"><img src="docs/images/trace.png" alt="链路追踪" /></p>

   点击任意一条 Trace，可查看 Trace 详情。

   <p align="center"><img src="docs/images/tracedetail.png" alt="Trace详情" /></p>

---

## 🧭 上手演练 — Skill 生成 → 评测 → 优化

完整体验在 Agent Insight 看板中完成 **Skill 生成 → 评测 → 优化** 的闭环流程。

> 🧩 **自定义 Benchmark**：如需接入新的 Benchmark 评测，请从 [Benchmark 文档关系与开发指南](docs/zh/explanation/evaluation/benchmarks/README.md) 开始。客户只需用自然语言描述评测目标并提供已有材料，AI 会协助完成需求确认、接入包开发和验证。接入包完成后，按[《Benchmark 整体服务安装指南》](docs/zh/how-to/evaluation/benchmarks/deploy-services.md)部署 Agent Insight、Agent 执行端、Evaluator 和数据集。

### 注册模型

1. 进入 **模型注册**，单击 **注册首个模型**。

   <p align="center"><img src="docs/images/model-view.png" alt="注册模型" /></p>

2. 选择模型供应商。

   <p align="center"><img src="docs/images/model-provider.png" alt="选择模型供应商" /></p>

3. 配置 API 密钥，单击 **测试连接并保存**。

   <p align="center"><img src="docs/images/model-configkey.png" alt="配置 API Key" /></p>

### 生成 Skill

1. 进入 **Skill**，单击 **新建会话**，选择 **生成一个 Skill**，提交需求描述，例如：

   > 创建一个 Skill，当用户请求查看系统信息时，自动执行 shell 脚本收集当前系统的关键信息（操作系统、CPU、内存、磁盘、网络等），以 Markdown 报告呈现给用户。

   <p align="center"><img src="docs/images/skill-gen.png" alt="生成 Skill" /></p>

2. 单击 **保存并发布**。

### 分析 Skill

1. 进入 **Skill 评估**，单击 **开始评估**。

   <p align="center"><img src="docs/images/skill-analyse.png" alt="静态合规评估" /></p>

2. 单击 **开始评估**，查看分析结果。

   <p align="center"><img src="docs/images/skill-analyse-static.png" alt="静态合规分析" /></p>

3. 进入 **Skill 实验**，单击 **触发分析**。

   <p align="center"><img src="docs/images/skill_experiment.png" alt="Skill 实验" /></p>

4. 选择**待执行 AGENT**，单击 **AI 新建触发分析数据集**，单击**下一步：Trace来源**。

   <p align="center"><img src="docs/images/skill_exp_gendataset.png" alt="新建触发分析数据集" /></p>

5. 选择**数据集 Case**，单击 **下一步：预期答案**。

   <p align="center"><img src="docs/images/skill_exp_select_case.png" alt="数据集 Case" /></p>

6. 单击 **下一步：评估器与执行**。

   <p align="center"><img src="docs/images/skill_exp_confirm.png" alt="预期答案" /></p>

7. 单击 **开始实验**。

   <p align="center"><img src="docs/images/skill_exp_select_evaluator.png" alt="评估器与执行" /></p>

8. 浏览实验结果。

   <p align="center"><img src="docs/images/skill_exp_result.png" alt="实验结果" /></p>

### 优化 Skill

1. 单击 **Skill 优化**，系统将基于评估与实验结果启动优化流程。

   <p align="center"><img src="docs/images/skill-optimization.png" alt="优化 Skill" /></p>

2. 优化完成后，可以查看优化结果，确认无误后，单击 **发布为 v1**，系统将自动保存为新版本。

   <p align="center"><img src="docs/images/skill-optimization-result.png" alt="优化结果" /></p>

---

## 📚 文档

文档统一入口为 [docs/README.md](docs/README.md)，按用途与业务领域组织：

| 入口 | 内容 |
| --- | --- |
| [入门教程](docs/zh/tutorial/README.md) | 快速开始与第一次评测 |
| [操作指南](docs/zh/how-to/README.md) | 安装、配置、使用、开发与扩展操作 |
| [参考文档](docs/zh/reference/README.md) | API、配置、协议与数据字段 |
| [概念与原理](docs/zh/explanation/README.md) | 概念、架构、数据流与职责边界 |
| [Agent RAS](docs/zh/explanation/reliability/agent-ras/README.md) / [故障注入](docs/zh/explanation/reliability/agent-fault-injection/README.md) | 可靠性专题导航 |
| [英文文档状态](docs/en/README.md) | 英文目录已建立，正文翻译待补齐 |
| [内部需求与设计](design/README.md) | 需求、方案、开发计划和历史资料 |


> 新用户推荐从 [5 分钟上手](docs/zh/tutorial/platform/01-quick-start.md) 开始 —— 先接入真实 Agent 并产生第一条 Trace，再按需进入 Skill 生成、评测与优化。

## 🤝 参与贡献

欢迎通过问题反馈、文档改进、测试和代码提交参与项目。

请根据 PR 的目标社区选择对应的 CLA 和贡献指南：**向 openEuler 社区提交贡献，就签署 openEuler CLA；向 openJiuwen 社区提交贡献，就签署 openJiuwen CLA。**

| 目标社区与仓库 | CLA 签署入口 | 社区贡献指南 |
| --- | --- | --- |
| [openEuler/agent-insight](https://gitcode.com/openeuler/agent-insight) | [openEuler CLA](https://clasign.osinfra.cn/sign/6983225bdcbb19710248ccf0) | [openEuler 贡献指南](https://www.openeuler.org/zh/community/contribution/detail.html) |
| [openJiuwen/agent-insight](https://gitcode.com/openJiuwen/agent-insight) | [openJiuwen CLA](https://clasign.osinfra.cn/sign/68ee0908765718ad08bab9ee) | [openJiuwen 贡献指南](https://gitcode.com/openJiuwen/community/blob/main/README_CN.md) |

1. 在目标社区仓库的 Issue 中反馈问题，附上版本、复现步骤和已脱敏日志；较大的功能改动请先讨论方案。
2. 提交代码前完成对应社区的 CLA 签署，阅读该社区的贡献指南及仓库 [AGENTS.md](AGENTS.md)。
3. Fork 目标社区仓库并创建工作分支，完成改动及相关文档更新，运行 `npm run test`，然后向同一社区仓库提交 PR，说明改动目的和验证结果。

---

## 📝 开源许可证

本项目采用 [Apache-2.0](LICENSE) 开源协议。历史 MIT 声明保留于 [LICENSE-MIT-Historical](LICENSE-MIT-Historical)，独立组件按各自许可证分发；第三方信息见 [Third_Party_Open_Source_Software_Notice.txt](Third_Party_Open_Source_Software_Notice.txt)。
