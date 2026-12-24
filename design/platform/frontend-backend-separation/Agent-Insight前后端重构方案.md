# Agent Insight 前后端重构方案（评审稿）

## 1. 目标与架构

### 1.1 重构要达到什么目标

| 目标    | 设计决定                                                       |
| ----- | ---------------------------------------------------------- |
| 前后端分离 | 页面通过 REST 调用 TypeScript 后端；平台前后端同版发布与回滚。                   |
| 独立客户端 | 设备侧负责采集、RAS 和任务执行。管理员在设备上用 CLI 管理采集和 RAS；平台下发业务任务，接收状态与结果。 |
| 可扩展   | 框架、评估器、Benchmark、评测集和诊断分析器独立登记；平台内置 Agent 运行时与存储可替换。       |

### 1.2 页面、平台和设备怎样连接

```mermaid
flowchart TB
  UI["平台前端（View）"]
  subgraph CLIENT["设备客户端 apps/client"]
    CLI["本机管理 CLI"] -->|"停止采集、管理 RAS"| CAP["采集、RAS、任务执行"]
    DEVICE["与平台通信（使用 device-protocol）"] <-->|"命令与结果"| CAP
  end
  subgraph PLATFORM["平台后端"]
    API["平台 REST 接口层（Controller）"]
    subgraph BUSINESS["平台业务层"]
      OBS["E0 观测"]
      EVAL["E1 评测"]
      DIAG["E2 诊断"]
      OPT["E3 优化"]
      AUTH["E5 项目与鉴权"]
    end
    subgraph BASE["core/foundation · 平台通用能力"]
      INFRA["E4 设备命令下发与回执 · device-commands"]
      PROTO["设备与平台通信协议 · device-protocol"]
      AGENT["平台内置 Agent 运行时"]
      STORAGE["存储"]
      COMMON["日志、错误、上下文"]
      INFRA --> PROTO
      INFRA --> STORAGE
    end
    API -->|"上报、查询 Trace"| OBS
    API -->|"启动实验"| EVAL
    API --> DIAG
    API --> OPT
    API -->|"设备连接、推送、确认与回传"| INFRA
    API --> AUTH
    EVAL --> ENTRY["评测作业接口 EvaluationRequestService"]
    ENTRY -->|"首期实现"| SCHED["本地执行与评测调度"]
    SCHED -->|"需要在指定设备执行"| INFRA
    DIAG --> AGENT
    EVAL -->|"Agent 评分"| AGENT
    OPT --> AGENT
    BUSINESS -.-> COMMON
    BUSINESS -.-> STORAGE
  end
  UI -->|"页面 REST 请求"| API
  DEVICE <-->|"HTTP 请求 / 命令响应"| API
  SCHED -->|"评测需要隔离时"| RUN["Docker 或 Kubernetes"]
```

首期评测在平台进程内运行，外部系统可通过 REST 提交任务。需要隔离时由运行器启动容器。

## 2. 模块职责与目录结构

### 2.1 平台有哪些模块，各自负责什么？

一个模块是一组共同完成某项工作的代码。例如，观测模块负责接收和查询 Agent 的运行记录；评测模块负责用这些记录给测试用例评分。用户在实验里选一条已有 Trace 时，评测向观测取得指定版本的数据，再调用评估器并保存得分。

下表的目录都位于 `packages/core/` 下，对应第一章架构图中的 E0～E5。

| 模块       | 负责什么                                                                                                                        | 目录                            |
| -------- | --------------------------------------------------------------------------------------------------------------------------- | ----------------------------- |
| E0 观测    | 保存上报原文和批次回执。按项目和 Trace 标识合并落到不同实例的数据，供页面、诊断和评测查询。                                                                           | `observation/`                |
| E1 评测    | 保存实验和任务，安排执行与评分，记录取消请求。执行方领取任务、报告进度，评测模块决定中断后从哪一步恢复。                                                                        | `evaluation/`                 |
| E2 诊断    | 分析运行记录，给出问题、依据和诊断报告。对后台诊断任务，诊断模块保存进度并定义可重试的步骤。                                                                              | `diagnosis/`                  |
| E3 优化    | 根据诊断结果生成待验证的 Skill 版本，调用评测验证改动效果。                                                                                           | `optimization/`               |
| E4 设备命令  | 持久登记发给设备的命令。平台从共享记录分配命令，并通过 WebSocket 发送给持有设备连接的进程。按命令编号保存收件确认和执行结果，设备重连后补投未确认命令，客户端按编号去重。                                  | `foundation/device-commands/` |
| E5 项目与鉴权 | 负责 IAM 登录和外部账号绑定。Controller 处理跳转和回调，认证适配器验证外部身份，模块按提供方和稳定账号标识找到同一个平台用户。登录时无需选项目，访问项目时再由 `AccessService.authorize()` 检查成员权限。 | `project-auth/`               |

`foundation/` 集中放平台共用的能力，包括设备命令、设备管理与协议、故障注入、模型配置与内部调用、文档解析、平台设置、用量、快速开始、存储、日志与内置 Agent 运行时。

### 2.2 各目录分别放什么

| 位置                                  | 维护什么                                                                                                                                                                                                                 |
| ----------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `apps/web/`                         | 页面、组件、HTTP 请求和界面错误展示。`app/session/` 和 `app/client-errors/` 提供会话和错误上报的同源入口。                                                                                                                                           |
| `apps/server/`                      | `rest-interfaces/` 放 OpenAPI JSON 契约；`src/controllers/` 处理页面和设备请求，设备命令下发、收件确认和结果走同一条 WebSocket，OTLP 上报经 `observation-otlp.ts` 处理；`bootstrap/` 按配置创建服务，把服务交给对应的请求处理函数，然后启动 HTTP 服务。                                   |
| `apps/client/`                      | `src/communication/` 负责与平台可靠收发，`src/handlers/` 分派平台命令。`cli/` 提供安装、运行和本机导出等入口，`src/capabilities/` 提供设备执行及可靠性能力。                                                                                                       |
| `packages/core/`                    | 包含观测、评测、诊断、优化、项目与鉴权、Coding Agent 示例六个业务模块，以及平台通用能力 foundation。六个业务模块的公开服务、扩展接口及其输入输出放在各自的 `interfaces/` 根层。内部存储和协作契约放在 `interfaces/internal/`。业务流程实现在 `application/`，共用入参校验放 `validation/`，格式转换和存储接入实现在 `adapters/`。 |
| `packages/core/foundation/storage/` | 稳定存储接口、数据库及文件和缓存实现、表结构迁移。从本包 `index.ts` 导入。                                                                                                                                                                          |
| `packages/core/foundation/`         | 设备、运行时、模型、配置和存储等子模块按职责独立维护。`common/` 提供上下文、分页、产物引用、文档解析、错误和日志。                                                                                                                                                       |
| `extensions/`                       | 一级按所属模块划分，二级按扩展类型划分。每一类在自己的 registry.json 登记实现。框架专用采集、解析和 OTLP 转换随框架扩展维护，诊断、评测、优化的内置 Skill 随各自模块交付。                                                                                                                  |
| [`example/`](../../../example/)     | 面向用户和开发者的示例应用。每个应用单独放一个子目录，说明如何运行，以及在平台上能看到什么。                                                                                                                                                                       |
| `test/`                             | 测试用例和测试专用支撑。单测按模块归入 `UT/`，系统测试按被测模块归入 `ST/`，跨模块核心 E2E 集中在 `ST/e2e/`。夹具、测试运行辅助代码和配套资源归入 `support/`。                                                                                                                   |
| `tools/`                            | 按需运行的项目开发和维护工具，例如 Benchmark 接入、PR 自检、独立运行的数据库迁移、回填和校验工具。                                                                                                                                                             |
| `deploy/`、`docs/`、`design/`         | 部署文件、公开指南、仓内需求与设计。                                                                                                                                                                                                   |

### 2.3 新代码和测试放在哪里

| 开发时要判断什么       | 放置规则                                                                                                                                                                                           |
| -------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 页面跨模块          | 业务页面入口放在 `apps/web/src/app/(main)/`，按主要操作归入对应路由组。实验详情归评测，Skill 管理入口归优化，Trace 业务组件放 `apps/web/src/components/modules/observation/`。主导航由 `(main)/layout.tsx` 提供。括号路由组保留原 URL。                                        |
| Web 组件与辅助逻辑 | `apps/web/src/components/` 负责渲染和交互，`apps/web/src/lib/` 负责非渲染逻辑。两层在 `shared/` 放公共能力，在 `modules/<业务域>/` 放业务实现，业务域名沿用路由组名。共享代码不依赖业务页面、业务组件或业务辅助逻辑，辅助逻辑不导入组件。见 [Web 文件归属](../../../docs/zh/how-to/platform/extend-web.md#文件归属)。 |
| Web REST 客户端 | `lib/api/shared/` 处理通用请求和事件流。`lib/api/modules/` 下的模块路径与服务端契约一致。公共布局可调用所需的账号、安装和用量客户端。见 [REST 客户端归属](../../../docs/zh/how-to/platform/extend-web.md#rest-客户端归属)。 |
| 界面语言           | 登录页和主导航共用语言切换。前端 i18n 从 `apps/web/src/i18n/` 下的中英文 JSON 读取文案，并在浏览器中保留选择。词典随前端构建发布。                                                                                                             |
| Web 错误处理       | 公共请求错误类型、错误码文案及请求编号的展示放在 `apps/web/src/lib/shared/errors/`。各业务客户端直接引用公共模块。                                                                                                                            |
| Server 接口与实现 | `rest-interfaces/` 和 `src/controllers/` 按 Core 模块或 `foundation/<子模块>/` 归档。`src/http/` 负责传输层解析，`src/runtime/` 提供跨入口调度，`src/bootstrap/` 负责装配和启动。见 [Server 文件归属](../../../docs/zh/how-to/platform/refactor-module-boundaries.md#server-文件归属)。 |
| 客户端采集与执行       | 框架专用的原生数据读取、格式转换及采集器归 `extensions/observation/agent-runtimes/<框架>/`。本机导出命令在 `apps/client/cli/` 处理参数和上报。设备实验执行适配归 `apps/client/src/capabilities/execution/`。                                    |
| UT 与 ST        | 单元测试放在 `test/UT/<模块>/`。系统测试按主要被测模块放在 `test/ST/<模块>/`，foundation 用例放在 `test/ST/foundation/<子模块>/`。跨模块核心 E2E 的入口和场景集中在 `test/ST/e2e/`。测试共用辅助代码和测试夹具归 `test/support/`。Benchmark 发布的 Case 随业务资产交付。 |
| 新增文件和目录        | 新增文件先按模块和职责核对能否放入既有目录。需要在仓库结构中新增目录时，在创建前说明路径、职责和现有目录无法承载的原因，经人工评审通过后再创建。                                                                                                                       |
| foundation 的依赖 | 业务模块按需引用 foundation；其子模块内部单向依赖。客户端按需引用 device-protocol 的共享代码，交付时核对依赖。                                                                                                                          |
| 谁启动评测          | 启动实验由 Controller 调用 ExperimentService.start；直接提交评测作业则调用 EvaluationRequestService.submit。服务启动时装配对应 worker，评测模块负责执行、记录进度和返回结果。                                                                   |

快速开始的现有单测按入口分别归入 [Server 测试](../../../test/UT/apps/server/foundation/quickstart-guide-http.test.ts)和 [Web 测试](../../../test/UT/apps/web/foundation/quickstart-guide.test.ts)。

### 2.4 设备管理员怎样使用本机 CLI

当前本机 CLI 提供设备安装、运行、Trace 导出和 RAS 同步。以下统一的本机管理命令及通用采集会话管理为后续设计示例。

| 管理员在设备上执行                                               | 运行中的客户端如何处理                                             |
| ------------------------------------------------------- | ------------------------------------------------------- |
| `client collection stop <采集实例ID>`                       | CLI 通过本机进程间通信把 ID 交给采集能力。客户端停止该实例的订阅，返回停止结果，其他采集实例继续运行。 |
| `client ras start`、`client ras stop`                    | 客户端启动或停止本机 RAS，返回实际运行状态。                                |
| `client ras config show`、`client ras config apply <文件>` | 查看本机生效配置，或校验新配置并在本机应用、保存。校验失败时返回错误码，保留上次有效配置。           |

设备管理员可在平台离线时完成上述操作。平台接收设备上报的状态和结果；如提供集中配置，作为可选配置来源。已由管理员在本机明确设置的项以本机值为准。

### 2.5 完整项目目录树

下图列出当前仓库的目录和代表性文件。未来的通用采集会话管理和统一 CLI 在第 2.4 节与第 4.3 节单列。旧实现和迁移基线可在 Git 历史中查阅。

<details><summary>展开当前目录（含代表性模块文件）</summary>

```text
agent-insight/
├── .atomgit/workflows/             # AtomGit PR 验证
├── .github/                        # GitHub 仓库配置
├── licenses/                       # 第三方许可
├── apps/
│   ├── web/src/
│   │   ├── app/                    # 页面按主要工作流归类
│   │   │   ├── layout.tsx
│   │   │   ├── page.tsx
│   │   │   ├── login/page.tsx
│   │   │   ├── session/route.ts
│   │   │   ├── client-errors/route.ts
│   │   │   └── (main)/             # 共用主导航；括号目录不进入 URL
│   │   │       ├── layout.tsx
│   │   │       ├── (observation)/  # trace/、observe/collaborations/
│   │   │       ├── (evaluation)/   # experiments/（含 new、[id]、Case 详情）、dataset/
│   │   │       ├── (diagnosis)/    # fault/
│   │   │       ├── (optimization)/ # skill-workbench/、skill-opt/[name]/[version]/
│   │   │       └── (platform)/     # dashboard/、accessconfig/client/、modelconfig/
│   │   ├── components/
│   │   │   ├── shared/{layout,ui,feedback}/
│   │   │   └── modules/{observation,evaluation,diagnosis,optimization,platform}/
│   │   ├── i18n/                   # 中英文词典与加载入口
│   │   └── lib/
│   │       ├── api/
│   │       │   ├── shared/         # 通用请求和事件流
│   │       │   ├── modules/
│   │       │   │   ├── {observation,evaluation,diagnosis,optimization,project-auth}/
│   │       │   │   └── foundation/<子模块>/
│   │       │   └── coding-demo.ts
│   │       ├── shared/             # 通用工具、client/、server/、errors/
│   │       └── modules/{observation,evaluation,diagnosis,optimization,platform}/
│   ├── server/
│   │   ├── rest-interfaces/
│   │   │   ├── {observation,evaluation,diagnosis,optimization,project-auth}/
│   │   │   ├── foundation/<子模块>/        # 例如 device-protocol/device-execution.openapi.json
│   │   │   └── coding-demo.openapi.json
│   │   └── src/
│   │       ├── controllers/
│   │       │   ├── {observation,evaluation,diagnosis,optimization,project-auth}/
│   │       │   ├── foundation/<子模块>/    # 例如 device-management/device-lifecycle.ts
│   │       │   └── coding-demo.ts
│   │       ├── http/
│   │       │   ├── shared/project-request.ts
│   │       │   └── modules/
│   │       │       ├── {observation,evaluation}/
│   │       │       └── foundation/device-management/device-query.ts
│   │       ├── runtime/work-trigger.ts      # 后台任务与设备连接共用的调度工具
│   │       └── bootstrap/{http,config,builtin-skills,migrate-observation}.ts
│   └── client/                     # 独立部署在设备上
│       ├── cli/                    # 安装、设备运行和本机导出命令
│       │   ├── {install-device-client,run-installed-device,execute-evaluations,execute-benchmarks,sync-ras}.ts
│       │   └── {export-openclaw-trace,export-workbuddy-trace}.ts
│       └── src/
│           ├── bootstrap/{device-command-worker,benchmark-worker,device-control}.ts
│           ├── communication/      # 连接平台、重连、本地持久收发队列
│           ├── handlers/           # 标准设备命令处理
│           ├── install/            # 设备文件及常驻服务安装
│           └── capabilities/
│               ├── ras/            # 本机检测、处置与恢复
│               └── execution/native-opencode-evaluation.ts
├── packages/
│   └── core/
│       ├── observation/
│       │   ├── interfaces/
│       │   │   ├── trace-service.ts
│       │   │   ├── observation-browser-service.ts
│       │   │   └── internal/{storage-operations,trace-browser-index}.ts
│       │   ├── application/observation.ts
│       │   ├── validation/
│       │   │   └── observation-telemetry-input.ts
│       │   └── adapters/
│       │       ├── otlp-wire.ts
│       │       └── otlp-schema.json
│       ├── evaluation/
│       │   ├── interfaces/
│       │   │   ├── evaluation-service.ts   # 评测器及注册契约
│       │   │   ├── dataset-service.ts
│       │   │   ├── experiment-service.ts
│       │   │   ├── evaluation-requests-service.ts
│       │   │   └── internal/{dataset-persistence,dataset-generation-records,evaluation-task-records}.ts
│       │   ├── application/experiments.ts
│       │   ├── validation/
│       │   │   ├── dataset-input.ts
│       │   │   └── dataset-jsonl.ts
│       │   └── adapters/
│       │       └── dataset-transactions.ts
│       ├── diagnosis/
│       │   ├── interfaces/
│       │   │   ├── diagnosis-service.ts
│       │   │   ├── case-diagnosis-service.ts
│       │   │   └── internal/agent-debug-records.ts
│       │   ├── application/
│       │   │   └── case-diagnosis-jobs.ts
│       │   ├── validation/
│       │   │   └── diagnosis-input.ts
│       │   └── adapters/
│       ├── optimization/
│       │   ├── interfaces/
│       │   │   ├── skill-optimization-service.ts
│       │   │   ├── skill-generator-service.ts
│       │   │   └── internal/{enterprise-skill-source,skill-candidates}.ts
│       │   ├── application/
│       │   │   └── skill-candidates.ts
│       │   ├── validation/
│       │   │   └── skill-workspace-input.ts
│       │   └── adapters/
│       ├── coding-demo/
│       │   ├── interfaces/
│       │   │   ├── coding-demo-service.ts
│       │   │   ├── types.ts
│       │   │   └── internal/{coding-demo-device-runs,coding-demo-records}.ts
│       │   ├── application/
│       │   └── adapters/session-records.ts
│       ├── project-auth/
│       │   ├── interfaces/
│       │   │   ├── access-service.ts
│       │   │   ├── account-session-service.ts
│       │   │   └── internal/{account-credentials,external-identity-provider}.ts
│       │   ├── application/
│       │   │   └── project-access.ts
│       │   ├── validation/
│       │   │   └── login-return.ts
│       │   └── adapters/
│       │       └── credentials/
│       └── foundation/                 # 平台通用能力，子模块独立引用
│           ├── quickstart/                # 当前调用者的快速开始进度
│           │   └── quickstart-guide-service.ts
│           ├── device-management/           # 设备登记、凭据和安装交付
│           ├── device-commands/              # E4 设备任务下发、投递状态和回执
│           │   ├── device-command-service.ts # 对其他模块提供下发命令、查询回执的接口
│           │   └── application/
│           │       ├── commands.ts             # 任务入队、确认与回执
│           │       └── delivery-state-rules.ts  # 根据当前状态和新回执判断下一状态
│           ├── device-protocol/            # 设备与平台共用的消息格式、确认与重试规则
│           │   ├── index.ts                # 客户端与平台共用的协议入口
│           │   ├── schemas/             # 各版本的消息公共字段、收件确认、执行结果及兼容样例
│           │   ├── ports.ts                       # 消息与设备传输契约
│           │   └── {evaluation-execution,benchmark-execution}.ts
│           ├── agent-runtime/               # 平台内置 Agent 运行时
│           │   ├── interfaces/              # agent-runtime、interactive-service、background-task-service
│           │   │   └── internal/             # runtime-provider、interactive-provider
│           │   ├── application/             # 任务生命周期、并发、工作区和交互编排
│           │   └── adapters/opencode/        # OpenCode 运行时适配
│           ├── fault-injection/             # 故障目录、试验与结果
│           ├── model-config/                 # 模型配置、凭据、连接校验和内部模型调用
│           ├── settings/                     # 平台设置及持久化
│           ├── usage/                        # 平台用量统计
│           ├── storage/                    # 仓内的公共存储模块，由数据库重构专项维护
│           │   ├── index.ts                # 存储契约的统一导出入口
│           │   ├── interfaces/
│           │   │   ├── transactional/{store,session}.ts  # 快照、事务、会话和行锁
│           │   │   ├── analytical/store.ts   # 分析查询、批写和删除
│           │   │   ├── artifacts/store.ts    # 按引用保存、读取和删除持久产物
│           │   │   ├── cache/store.ts        # 读写、过期和删除可重算的数据
│           │   │   ├── storage.ts            # 四类存储的总契约与适配器装配契约
│           │   │   ├── operations.ts         # 事务和分析共用的操作定义
│           │   │   ├── operation-registry.ts # 将操作名绑定到参数校验和处理函数
│           │   │   └── maintenance.ts        # 部署侧检查、初始化和迁移
│           │   ├── runtime/                # 适配器生命周期、操作宿主、SQL 绑定和事务错误
│           │   ├── adapters/
│           │   │   ├── transactional/
│           │   │   │   ├── postgresql/       # PostgreSQL 协议驱动与事务会话
│           │   │   │   ├── opengauss/        # openGauss 方言及迁移 SQL 适配
│           │   │   │   └── sqlite/           # 单机本地事务库
│           │   │   ├── analytical/clickhouse/
│           │   │   ├── artifacts/filesystem/
│           │   │   └── cache/memory/
│           │   └── schema/
│           │       ├── schema-plan.ts      # 读取迁移文件、计算校验和及检查已执行版本
│           │       ├── transactional/
│           │       │   ├── opengauss/upgrades/  # PostgreSQL 和 openGauss 共用的迁移文件
│           │       │   └── sqlite/upgrades/     # SQLite 基线与后续迁移
│           │       └── analytical/clickhouse/upgrades/
│           └── common/                         # 各业务模块共同使用的能力
│               ├── context/call-context.ts      # 当前身份、项目、请求编号、取消信号
│               ├── shared-interfaces/{pagination,artifact-ref,document-parser}.ts
│               ├── document-parser.ts         # 平台和评测共用的文档解析
│               ├── errors/{app-error,error-code,safe-error}.ts
│               └── logging/{logger,redaction,rotation}.ts
├── extensions/                     # 模块 / 扩展类型 / 具体实现
│   ├── observation/
│   │   ├── agent-runtimes/         # 框架扩展和 registry.json
│   │   │   ├── openclaw/{setup.mjs,openclaw-session-trace.ts}
│   │   │   ├── workbuddy/local-trace.ts
│   │   │   └── opencode/collector-v1.ts、collector-v2.ts
│   │   └── processors/             # 上报数据处理实现
│   ├── evaluation/{evaluators,benchmarks,datasets,skills}/
│   ├── diagnosis/{analyzers,skills}/
│   └── optimization/skills/
├── example/                        # 面向用户和开发者的示例应用
│   └── order-lookup/               # 运行订单查询，生成可在 Trace 页面导入的文件
├── deploy/                         # 平台及采集器的构建和部署
│   ├── collectors/build-client-install.mjs
│   ├── images/Dockerfile           # API 与 Web 镜像的多阶段构建
│   └── compose/
│       ├── platform.yaml           # 平台镜像部署
│       └── observation-acceptance.yaml # 系统测试使用的隔离数据库
├── scripts/{prepare-deployment-env,start-source,start-image}.sh
├── tools/                          # 按需运行的项目开发和维护工具
│   └── skills/                     # Benchmark 接入、PR 自检
├── docs/                           # 面向使用者、部署人员和开发者的公开文档
│   ├── README.md                   # 文档导航
│   ├── zh/                         # 中文；按 tutorial、how-to、reference、explanation 分类
│   └── en/                         # 对应英文文档
├── design/                         # 仓内需求分析、方案设计和开发计划
│   ├── README.md                   # 需求清单与设计导航
│   └── <业务领域>/<主题>/           # 单项需求资料
└── test/                           # 项目测试统一放在这里
    ├── UT/                         # 单元测试，按被测模块组织
    │   ├── apps/{web,server,client}/
    │   ├── core/{observation,evaluation,diagnosis,optimization,project-auth}/
    │   ├── core/foundation/{device-commands,agent-runtime,storage,common}/
    │   └── extensions/observation/
    ├── ST/                         # 按主要被测模块归档的系统测试
    │   ├── {observation,evaluation,diagnosis,optimization,project-auth}/
    │   ├── foundation/{device-commands,fault-injection,settings}/
    │   └── e2e/                    # 核心 E2E 入口，以及场景 001–005
    └── support/                    # 测试夹具、测试运行辅助代码和配套资源
        ├── core-e2e/               # 核心 E2E 的运行辅助、场景资源及测试专用依赖
        └── observation-collector.ts # 回放采集输出，复用平台解析流程并模拟存储
```

</details>

### 2.6 业务模块内部的文件职责

| 模块内位置                  | 职责                                                                                            |
| ---------------------- | --------------------------------------------------------------------------------------------- |
| `interfaces/` 根层       | 声明模块公开的服务、扩展契约及其输入输出。模块外的业务调用从这里导入。新增评估器时，在 `extensions/evaluation/evaluators/<名称>/` 编写实现并登记。 |
| `interfaces/internal/` | 显式声明本模块需要的存储接口、外部协作接口、装配依赖及共用输入输出。供本模块的业务流程、适配器、对应的启动装配及测试使用。                                 |
| `application/`         | 实现业务步骤、调用已选的扩展、决定事务范围。实现私有的类型和辅助规则随用例放置。                                                      |
| `validation/`（按需）      | 维护调用方与模块共用的业务入参校验、错误定义和输入规范化。HTTP 路由参数与传输层解析归 `apps/server/src/http/`。                        |
| `adapters/`（按需）        | 实现存储读写、外部调用和格式转换，按 `interfaces/internal/` 中的输入输出约定实现需要装配的接口。数据库驱动和方言归存储基础模块。                  |

## 3. 模块接口怎么设计

### 3.1 哪些方法要提供给模块外的代码调用？

**“公开”是相对于当前模块而言的。** 写进模块服务接口（`interfaces/*-service.ts`）的方法，其他业务模块、平台 Controller 或本地 SDK 都可以按约定调用。是否给前端或外部系统提供 HTTP 路径，以及谁有权限调用，由 REST 和授权设计分别决定。

内部契约由业务需要定义，适配器提供具体实现。例如 `evaluation/interfaces/dataset-service.ts` 定义评测集公开服务，`evaluation/interfaces/internal/dataset-persistence.ts` 定义业务流程需要的读写操作，`evaluation/adapters/dataset-transactions.ts` 实现这些操作。内部接口使用显式签名，具体适配器的 `ReturnType` 适用于实现内部的类型推导。

A、B、D 取自现有观测页，表中服务和函数名是重构建议。C 使用后文的工具调用顺序评估器作为扩展示例。

| 设计步骤                        | A．导入 Trace 文件                                                                                                                                  | B．把已有 Trace 加入评测集                                                                                                                                                                                             | C．客户自定义评分规则                                                                                                                                                                                                                                         | D．列表和看板共用 Trace 读取范围                                                                                                                                                                                                                                                |
| --------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **1. 找到调用者：谁要完成什么事？**       | 用户在观测页选取同事发来的 Trace 文件，想把它保存到项目里供团队查看。                                                                                                         | 用户勾选项目里已有的 Trace，想把它们整理成评测用例。                                                                                                                                                                                 | 用户为实验选定评估器。评测模块执行用例时，请它判断 Agent 是否先查询工单再更新工单。                                                                                                                                                                                                       | 用户打开 Trace 列表和观测看板，希望两处都按本人的权限读取数据。                                                                                                                                                                                                                                 |
| **2. 说清成功结果：调用者在等什么？**      | Trace 已保存，页面拿到导入结果即可提示成功。                                                                                                                      | 用户先拿到可编辑的草稿，也可以放弃。只有确认保存后，才看到新增和跳过的用例数。                                                                                                                                                                       | 评测模块拿到单条用例的分数和理由，随后保存结果、更新实验进度。                                                                                                                                                                                                                     | 列表返回一页可见记录，看板显示同一权限范围内的汇总。用户翻页只重查列表。                                                                                                                                                                                                                                |
| **3. 决定方法粒度：调用几次才能得到这个结果？** | 调用一次 `importTrace()`。观测模块在一次调用内完成权限检查、文件校验和保存。                                                                                                 | 分两次调用。先用 `prepareCaseFromTrace()` 生成草稿，等用户确认后再用 `saveCasesToDataset()` 写入评测集。                                                                                                                                 | 每条用例调用选定评估器的 `evaluate()` 一次。客户可以更换判分算法，平台沿用同一套实验执行流程。                                                                                                                                                                                              | 列表和看板各有一个查询方法。两个实现都先确定调用者可读的批次，再分别分页或汇总。                                                                                                                                                                                                                            |
| **4. 确定归属：谁定义、谁实现、谁调用？**    | **定义**　观测模块定义 `TraceTransferService.importTrace()`。<br>**实现**　观测模块的 `application/` 实现导入流程。<br>**调用**　观测页发起导入请求，由平台的 Trace 导入 Controller 调用该方法。 | **定义**　评测模块定义 `DatasetService.prepareCaseFromTrace()` 和 `DatasetService.saveCasesToDataset()`。<br>**实现**　评测模块的 `application/` 分别实现草稿生成和用例保存。<br>**调用**　观测页请求预览时，评测集 Controller 调用前者。用户确认加入后，Controller 再调用后者。 | **定义**　评测模块在 `evaluation/interfaces/evaluation-service.ts` 定义 `Evaluator.evaluate()`。<br>**实现**　客户在 `extensions/evaluation/evaluators/tool-order/` 实现算法，并在评估器目录的 `registry.json` 登记。<br>**调用**　评测模块的 `application/run-evaluation.ts` 按实验选定的版本调用该实现。 | **定义**　观测模块定义 `ObservationBrowserService.listExecutions()` 和 `ObservationBrowserService.getDashboard()`。<br>**实现**　观测模块的 `application/` 调用 ClickHouse 查询适配器。适配器内部的 `requestScope()` 负责取得可读范围。<br>**调用**　观测页通过 Controller 调用两个服务方法。查询适配器的列表和看板实现调用 `requestScope()`。 |

现有实现可核对 [Trace 文件导入](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/api/observe/traces/import/route.ts#L46)、[观测页的加入评测数据集按钮](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/%28main%29/trace/page.tsx#L1264)、[从 Trace 生成草稿](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/api/agent-datasets/trace-drafts/route.ts#L70) 和 [确认后保存用例并显示结果](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/components/observe/TraceBackflowDialog.tsx#L388)。[现有 Trace 列表与统计如何使用同一批筛选结果](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/api/observe/data/route.ts#L618)

### 3.2 方法确定后，Controller、服务接口和 application 各做什么？

在 3.1 的场景 A 中，用户只需确认一次导入，因此观测模块提供一个方法 `TraceTransferService.importTrace()`。用户在页面点击“导入”时，Controller 会调用这个方法。服务接口约定怎样调用它，`application/` 中的代码负责执行它。

| 位置                                                   | 职责                               | 在这次 Trace 导入中做什么                                                                                    |
| ---------------------------------------------------- | -------------------------------- | --------------------------------------------------------------------------------------------------- |
| 平台 Controller（`apps/server/src/controllers/`）        | 把 HTTP 请求转成方法调用，把调用结果转成 HTTP 响应。 | 从请求中取得已认证的调用者身份、目标项目和上传文件，调用 `importTrace()`。成功时把导入结果返回页面，失败时按统一错误格式返回错误码。                          |
| 观测模块的服务接口（`observation/interfaces/trace-service.ts`） | 声明方法名、输入和返回结果，供调用方和实现方共同遵守。      | 在 `TraceTransferService` 中声明 `importTrace()`，约定调用方要提供调用上下文、目标项目和 Trace 数据包，成功返回表示 Trace 已保存到该项目。    |
| 观测模块的 `application/`                                 | 实现接口中声明的方法，按业务规则组织各个步骤。          | 实现 `importTrace()` 时，先检查调用者能否向该项目导入 Trace，再校验数据包。检查通过后调用存储能力保存 Trace，返回导入结果。其他模块直接调用这个方法，也会执行相同的检查。 |

评审每个公开方法时，写清调用场景、方法名和参数、成功条件，以及失败后可以重试哪一步。例如导入已成功、页面刷新列表失败时，页面只需重试列表查询。

### 3.3 Trace 页面上的操作分别调用什么方法？

下面用新版页面和已经定义的服务方法举例。列表和看板使用[观测浏览服务契约](../../../packages/core/observation/interfaces/observation-browser-service.ts)，详情、导入和导出使用 [Trace 服务契约](../../../packages/core/observation/interfaces/trace-service.ts)。[Trace 页面实现](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/%28main%29/trace/page.tsx#L835) · [SDK 草案](Agent-Insight平台SDK.d.ts)

| 用户做什么               | 后端提供什么方法                                                                                         | 为什么这样分                                   |
| ------------------- | ------------------------------------------------------------------------------------------------ | ---------------------------------------- |
| 打开列表、搜索、筛选、排序或翻页    | `ObservationBrowserService.listExecutions(context, query)`                                       | 都是要查一页运行记录，变化的只是查询条件。                    |
| 看观测看板               | `ObservationBrowserService.getDashboard(context, filters)`                                       | ClickHouse 按看板筛选条件统计所有符合权限的记录。列表翻页时只查列表。 |
| 打开一条 Trace 并检查 Span | `ObservationService.getTraceDetail(context, id)`                                                 | 一次读取当前账号能看到的 Trace 详情及 Span，供页面展开检查。     |
| 导入文件、导出 Trace       | `TraceTransferService.importTrace(input)`、`exportTrace(selection)`                               | 导入返回保存结果；导出返回可下载的文件。                     |
| 添加或移除标签             | `TraceTagService.addExecutionTags(executionId, tagIds)`、`removeExecutionTag(executionId, tagId)` | 用户要改变某条 Trace 上的标签，操作成功后就能看到更新后的标签。      |
| 勾选几行，再清空选择          | 页面保存选中项                                                                                          | 勾选只改变本页状态。等用户点击导出，再调用后端。                 |

还要检查页面之外的调用者。例如采集器向平台上报 Span，Controller 调用 `ObservationService.acceptOtlp()` 保存原文并登记该批数据。评测和诊断则调用 `TraceEvidenceService.freeze()` 选定一个版本，之后读取的始终是选定时的那份 Trace。[SDK 草案](Agent-Insight平台SDK.d.ts)

### 3.4 导入 Trace 时，后端做到哪一步？

```mermaid
sequenceDiagram
  participant U as 用户
  participant P as Trace 页面
  participant O as 观测模块
  U->>P: 选择文件，确认导入
  P->>O: 调用 importTrace
  O->>O: 检查权限，校验数据包，保存 Trace
  alt 导入成功
    O-->>P: 导入结果
    P-->>U: 显示导入结果
    P->>O: 调用 listTraces 刷新当前列表
  else 权限或格式校验失败
    O-->>P: 返回错误及定位信息
    P-->>U: 显示失败原因和错误码
  end
```

| 实际问题                        | 谁来处理                                                                                                                                                                       |
| --------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 文件能不能导入？                    | 观测模块在 `importTrace()` 中检查权限、校验文件，检查通过后保存。其他模块直接调用它也会经过相同检查。                                                                                                                |
| 导入成功了，列表没刷新怎么办？             | 页面只重试列表查询。文件已经导入，再提交一次可能重复写入。[现有页面的刷新逻辑](https://atomgit.com/openeuler/agent-insight/blob/eabde5b02f69797fe7e09b446b3f178374325d82/src/app/%28main%29/trace/page.tsx#L951) |
| 要不要单独提供 `validateBundle()`？ | 如果用户需要先拿到问题清单、修改文件、稍后再导入，就提供“预检”方法。只有导入时需要校验，校验函数就留在模块内部。                                                                                                                  |
| 用户的 Agent 上报自有格式，谁来转换？      | 接入方实现 `ObservationAdapter`，把自有格式转成平台能读的格式；观测模块决定何时调用它、何时保存数据。                                                                                                              |

### 3.5 各模块提供哪些接口，方法怎么命名？

用 TypeScript 的 `interface` 写明调用者能用哪些方法。接口名写角色（如“评估器” `Evaluator`），方法名写动作（如“评分” `evaluate`），输入输出写数据名称（如“报告” `Report`）。多种实现需要继承同一段代码或状态时，再考虑抽象类。[TypeScript 手册](https://www.typescriptlang.org/docs/handbook/2/classes.html#abstract-classes-and-members)

| 模块              | 其他模块可以调用什么                                                                                         | 谁来提供具体实现                                                                     |
| --------------- | -------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------- |
| E0 观测           | `TraceService`：登记已保存的上报批次、查询 Trace、取得指定版本的数据引用。                                                    | 框架接入方实现 `ObservationAdapter`，将来源数据转成标准 Span；数据处理扩展实现 `ObservationProcessor`。 |
| E1 评测           | `ExperimentService`：创建实验、启动运行、读取报告。`EvaluationRequestService`：提交、查询、取消评测作业及读取结果。独立调度接口后续按实际扩展需求评审。 | 评估器作者实现 `Evaluator.evaluate()`；Benchmark 接入方提供测试任务定义及所需适配。标准评测集可以直接登记数据文件。   |
| E2 诊断           | `DiagnosisService`：发起诊断、查询状态和报告。                                                                   | 分析器作者实现 `DiagnosisAnalyzer.analyze()`，分析指定数据并返回发现。                           |
| E3 优化           | `OptimizationService`：生成候选、发起复测。                                                                   | 候选生成由优化模块内部实现；复测调用 E1。                                                       |
| E4 设备命令         | `DeviceCommandService`：登记待发命令、查询收件或处理状态。                                                           | 平台实现命令服务；`DeviceTransport` 约定领取、确认、上报，设备处理函数实现 `MessageHandler.handle()`。    |
| E5 项目与鉴权        | `AccessService`：识别调用者、检查操作权限、列出项目成员。                                                               | `CredentialVerifier.authenticate()` 由平台的认证适配实现。                              |
| foundation 共享能力 | `AgentRuntime.run()` 供诊断、评测、优化运行平台内置 Agent；其他模块通过对应的存储接口读写业务记录、Trace、文件和缓存。                        | 运行时适配器实现内部 `RuntimeProvider`；存储实现分别遵守对应的读写约定。                                |

命名按[模块接口与评审规则](../../../docs/zh/how-to/platform/refactor-module-boundaries.md)检查。接口用大驼峰角色名（如 `TransactionalStore`），方法用小驼峰动作名（如 `importTrace`），文件用连字符分词。

SDK 草案中的四个方法名建议改得更明确：`report()` → `getReport()`、`results()` → `listResults()`、`identity()` → `getIdentity()`、`members()` → `listMembers()`。最终签名以评审后的 SDK 为准。[当前 SDK 契约稿](Agent-Insight平台SDK.d.ts)

### 3.6 状态归谁？下一次请求换到另一实例后怎么继续？

设计需要跨请求保存状态的方法时，模块负责人要回答三个问题：**哪个模块负责这份状态？另一个实例凭什么编号能找到它？原进程退出或请求重发时，谁接着处理？** A、B 表示运行同一版本平台的两个实例。

| 状态        | 谁保存、凭什么找到                                                                               | 请求从 A 换到 B 后怎么办                                                                        |
| --------- | --------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------- |
| 跨请求的业务记录  | 业务模块决定何时写入，存储模块提供持久读写。实验按项目和运行编号查询，Trace 批次按来源和批次编号查询，设备命令按设备和命令编号查询。                   | B 验证调用者权限后，从共享存储读取进度、回执或产物。创建请求的响应丢失时，用原幂等键和相同参数重试，返回已保存的结果。                           |
| 正在执行的任务   | 评测或诊断模块维护任务状态。执行方在共享库中领取任务，取得本次领取编号和有效期，并在执行中续期。                                        | B 可以查询或登记取消，由当前执行方处理。只有领取有效期已过，其他执行方才能接管。接管前按执行编号核对已下发的工作。写回时校验领取编号，过期执行方的迟到结果不能覆盖新结果。 |
| 登录过程和平台身份 | `project-auth` 负责将登录回调与原请求对应，并建立平台登录会话。各实例使用一致的回调配置。签名凭据由各实例用一致的密钥验证，保存在服务端的会话记录由各实例共享。 | A 发起登录，B 能验证回调并绑定到同一平台用户。后续业务请求凭已验证的身份和目标项目执行授权。                                       |
| 本机临时数据    | 解析缓存可放在各实例内存中。设备连接由建立它的进程持有，设备命令及回执另存到共享存储。                                             | B 缓存未命中时从原始数据重算。设备连在 A 时，B 发起的推送须到达 A。A 退出后，设备重连后，平台补投未确认命令，客户端按命令编号识别重复投递。            |

首期评测可以直接在平台进程内执行，同样在返回“已受理”前保存任务。以后采用独立执行进程时，继续按同一任务编号领取、查询和写回。（见数据库专项《Agent-Insight 数据库切换与表结构设计方案》）

普通实验按固定用例顺序执行。每完成一个用例，在同一事务保存该用例的全部结果并增加已完成用例数，写入时核对领取编号、有效期和用例位置。接管方从尚未完成的用例继续。取消或失败后保留已保存的用例结果。事务库升级调整结果字段的状态约束，草稿和排队状态仍无结果，完成和失败状态仍要求保存结果。升级保留已有实验记录。

普通实验的持续评估沿用创建、启动和报告接口，可从空用例列表启动，也可先评估用户选中的已有 Trace。事务库按项目、工作区、所有者和实验保存监听启用时间、分页位置、下次扫描时间和领取有效期。后台只扫描该所有者已索引的 Trace，对启动后所选主 Agent 成功完成的 Trace 固定其版本与输出 Span 后评分。以实验和 Trace ID 去重，在同一事务更新实验用例、结果和完成数。停止监听沿用实验设置接口，持久停用监听并撤回领取资格，进行中的结果在写回时会再次检查。新增监听表保留普通实验原有的数据和接口。

## 4. 扩展接入

### 4.1 平台内置 Agent 怎样接入

| 谁负责      | 约定                                                                                                                                                                                                                                            |
| -------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 评测、诊断、优化 | 使用 [公开运行时契约](../../../packages/core/foundation/agent-runtime/interfaces/agent-runtime.ts)。普通任务和工具会话调用 `run()`，文件任务调用 `runWorkspace()`。用 `capabilities()` 查询工作区支持、工具协议和超时上限。只需要任务执行的调用方依赖 `AgentTaskRuntime`。                                  |
| 运行时公共实现  | [application/agent-runtime.ts](../../../packages/core/foundation/agent-runtime/application/agent-runtime.ts) 实现 `AgentRuntime`。校验能力、申请并发名额、设置截止时间、解析模型、准备隔离工作区，按调用结果回收适配器资源、工作区和名额。                                                           |
| 具体运行时    | 实现 [内部运行时契约](../../../packages/core/foundation/agent-runtime/interfaces/internal/runtime-provider.ts) 的 `initialize`、`execute`、`cancel`、`dispose`。初始化成功的每个任务独占一个实例。适配器转换模型配置、限制工具和文件访问、管理子进程并解析输出。取消时停止执行，子进程退出后才能结束调用。初始化失败时适配器负责回收自己已分配的资源。 |
| 启动装配     | API 进程创建一个并发控制器，传给该进程的所有平台运行时。普通任务可使用固定模型或任务所属账号的激活模型。已绑定模型的诊断使用保存的配置和版本，在取得名额后才创建本机转发会话，结束后关闭会话。                                                                                                                                             |
| 独立交互     | 需要向用户提问或申请权限的远程会话使用 `InteractiveAgentService` 和内部 `InteractiveProvider`。交互记录使用 `DialogRecords`。设备执行继续使用设备协议。                                                                                                                                  |

当前平台运行时适配器为 OpenCode。新增实现时在启动处注入符合内部契约的适配器，并用相同的生命周期测试检查并发、超时、取消和清理。业务代码不解析特定 CLI 的参数和输出。

### 4.2 各类扩展在哪里实现和登记

| 要新增什么         | 开发者改哪里                                                                                                           |
| ------------- | ---------------------------------------------------------------------------------------------------------------- |
| Agent 框架      | 在 `extensions/observation/agent-runtimes/<key>/` 声明采集、RAS、执行入口，按需启用。框架专用的本地 Trace 转换放在框架包内；服务端接收私有事件时，按框架扩展契约转换。 |
| 上报数据处理        | 在 `extensions/observation/processors/<key>/` 实现 ObservationProcessor，声明阶段与版本，在该类注册表登记。框架专用格式转换由框架包的服务端入口实现。      |
| 客户端命令         | 增加版本化消息契约、handler 和相应 capability。已有命令接入新框架时复用原 handler。                                                          |
| 评估器           | 在 `extensions/evaluation/evaluators/` 声明输入要求并实现评分。输入可以是结果、轨迹或两者。                                                 |
| Benchmark、评测集 | Benchmark 组织整套评测任务；独立评测集提供可复用 Case。同格式的新数据集复用现有读取方式。                                                             |
| 诊断分析器         | 在 `extensions/diagnosis/analyzers/` 实现 `DiagnosisAnalyzer`，声明所需证据，返回发现及依据。                                       |

### 4.3 一个 Agent 框架包怎样注册和启用

<details><summary>展开新框架的目录、注册表、manifest 和启用配置</summary>

**以下全部为目标设计示例。** 假设 Example Agent 有私有事件格式、本机健康检查和运行任务的 API。整个框架包在 `extensions/observation/agent-runtimes/` 下维护。采集、RAS 和执行可分别启用，同一个包只登记一次。只实现采集的框架可以只交付 collection。部署时也可以只启用已交付能力中的一部分。

```text
extensions/observation/agent-runtimes/
  registry.json                       # 所有框架包的目录，人工维护
  example-agent/
    manifest.json                     # 本包的版本、能力与各端入口，人工维护
    client/
      collection/index.ts             # 订阅/释放框架事件，交给客户端上报
      ras/index.ts                    # 调用框架健康检查和恢复 API
      execution/index.ts              # 启动/取消 Agent，返回进度、输出，以及读取已保存文件所需的信息
    server/
      collection/normalize.ts         # 私有格式 → 标准 Span；使用标准 OTLP 可省略

test/UT/extensions/observation/agent-runtimes/example-agent/
  {collection,ras,execution}.test.ts

apps/client/cli/                             # collection.ts、ras.ts 负责本机管理命令
apps/client/src/
  local-management.ts                  # 本机 CLI 接入运行中的客户端
  bootstrap/register-handlers.ts      # 绑定标准命令处理函数，加载本机启用的框架能力
  handlers/{ras-check,ras-recover,execution-run,execution-cancel}.ts
  capabilities/{collection,ras,execution}/
  communication/                      # 接收确认、去重、重试与结果回传
```

**第一步：在分类目录根部登记框架包。** 下例是 extensions/observation/agent-runtimes/registry.json 的完整示例。每个 key 和 version 组合只出现一次。

```json
[
  {"key":"example-agent","version":"1.0.0","manifest":"./example-agent/manifest.json"}
]
```

**第二步：在框架目录根部声明包提供的能力。** 下例是 example-agent/manifest.json。包版本标识一次发布，contract 标识各能力遵守的接口版本。每个入口路径相对于该 Manifest。采集可以有客户端和服务端两个入口，仍属于同一项采集能力。

```json
{
  "key": "example-agent",
  "version": "1.0.0",
  "capabilities": {
    "collection": {
      "client": {"contract":"collection-source/v1","entry":"./client/collection/index.ts"},
      "server": {"contract":"observation-adapter/v1","entry":"./server/collection/normalize.ts"}
    },
    "ras": {
      "client": {"contract":"ras-provider/v1","entry":"./client/ras/index.ts","operations":["check","recover"]}
    },
    "execution": {
      "client": {"contract":"agent-execution/v1","entry":"./client/execution/index.ts","operations":["run","cancel"]}
    }
  }
}
```

**第三步：按部署启用。** 示例客户端配置如下。本机只加载采集和执行。RAS 代码虽已随包发布，本机上报的可用能力只包含已启用、契约兼容且初始化成功的项。平台根据客户端身份、目标框架和可用操作下发任务。平台另行选择需要加载的服务端入口。

```json
{"framework":"example-agent","version":"1.0.0","enable":["collection","execution"]}
```

**handlers/ 放处理函数。** 客户端启动时形成两份不同的运行时映射。第一份按“消息类型 + 消息版本”找到标准 handler，例如 execution.run@1 对应 execution-run.ts。第二份按“框架 + 已锁定包版本 + 能力”找到已启用的实现。两种框架都可以处理 execution.run@1，各自提供自己的运行器。消息路由由客户端统一装配，框架扩展实现公开能力接口。增加框架时只改框架目录和分类注册表；增加全新的命令语义时才扩展命令契约与 handler。采集可由本地事件主动触发，直接走上报通道。

</details>

### 4.4 扩展在启动时怎样加载，运行时怎样调用

<details><summary>A. 新 Agent 框架：同一个执行 handler 调用不同的框架实现</summary>

假设加入 Example Agent，源码位于 `extensions/observation/agent-runtimes/example-agent/`。开发者在分类根目录登记包，在包内 manifest 声明 collection、ras、execution 入口。本例部署启用 execution。图中的命令表与执行能力中的框架实现表都属于运行进程。

```mermaid
sequenceDiagram
  participant B as 客户端 bootstrap
  participant T as 通信层及命令路由
  participant H as execution-run handler
  participant C as capabilities/execution
  participant X as Example Agent 扩展
  Note over B,X: 启动时
  B->>X: 按清单和配置加载 execution 入口
  X-->>B: 返回框架执行实现
  B->>C: 登记 Example Agent 及版本 → 实现引用
  B->>T: 登记 execution.run@1 → H，向 H 注入 C
  Note over B,X: 收到平台任务时
  T->>T: 将消息存入收件箱，向平台确认收到
  T->>H: 分发 execution.run@1
  H->>C: 校验参数后调用 run(框架、输入、执行编号)
  C->>X: 按任务绑定的框架版本调用 run
  X-->>C: 返回运行结果和产物引用
  C-->>H: 返回执行结果
  H-->>T: 提交结果消息，写入发件箱回传
```

换框架时替换 C 调用的实现。主动采集走另一条路径：bootstrap 启动已启用的 collection 订阅，框架 Hook 收到新 Span 后交给采集能力，经发件箱上报。

</details>

<details><summary>B. 新客户端处理逻辑：增加一种标准命令</summary>

假设增加“采集本机诊断快照”。新增命令载荷契约 `diagnostic.snapshot.collect@1`、`handlers/collect-snapshot.ts` 和 `capabilities/diagnostic-snapshot/`。本例只读取客户端自己的诊断信息，可在不同 Agent 框架上共用。

```mermaid
sequenceDiagram
  participant B as 客户端 bootstrap
  participant P as 平台
  participant T as 通信层及命令路由
  participant H as collect-snapshot handler
  participant C as 本机快照能力
  Note over B,C: 启动时
  B->>H: 注入快照能力 C
  B->>T: 登记 diagnostic.snapshot.collect@1 → H
  B->>P: 上报已就绪的命令及版本
  Note over B,C: 平台请求快照时
  P->>T: 向支持该版本的设备发送命令
  T-->>P: 持久接收后回复 ACK
  T->>H: 分发快照命令
  H->>C: 校验采集范围，调用 collect
  C-->>H: 返回读取本次诊断数据所需的编号和版本
  H-->>T: 提交带原关联编号的结果
  T-->>P: 从发件箱回传结果
```

A 扩展的是同一命令背后的框架实现；B 扩展的是平台可向设备发出的命令。两者共用消息投递、确认和重试机制。

</details>

<details><summary>C. 新评估器：根据工具调用轨迹评分</summary>

示例包 `extensions/evaluation/evaluators/tool-order/` 实现 Evaluator，声明必需证据为 trajectory。注册记录放在 `extensions/evaluation/evaluators/registry.json`。实验提交时固定评估器版本，执行时评测处理器按同一个版本取实现。

```mermaid
sequenceDiagram
  participant B as 评分宿主 bootstrap
  participant R as 评估器目录
  participant E as E1 实验模块
  participant W as 本地评测实现
  participant X as tool-order 实现
  Note over B,X: 启动时
  B->>R: 读取清单并登记 key、版本、证据要求和加载入口
  Note over B,X: 收到评分任务时
  E->>R: 解析用户选择，检查轨迹证据并固定版本
  E->>W: 直接调用 submit，传入 Case、证据引用及评估器版本
  W->>R: 获取固定版本的实现或代理
  R-->>W: 返回 tool-order 调用入口
  W->>X: evaluate(Case、授权轨迹读取器)
  X-->>W: 返回分数、量纲和依据
  W-->>E: 宿主校验并保存，供实验报告读取
```

</details>

<details><summary>D. 新 Benchmark：组装整套测试任务</summary>

以示例 `ticket-resolution/` 为例，在 `extensions/evaluation/benchmarks/registry.json` 登记其 benchmark.yaml。包内声明 Case 格式、所需运行环境及评分方式。本例使用已有的 tool-order 评估器；需要专用 Harness 的 Benchmark 可在同一清单中指定自己的入口。

```mermaid
sequenceDiagram
  participant B as 宿主 bootstrap
  participant R as Benchmark 目录
  participant E as E1 实验模块
  participant X as Benchmark 适配实现
  participant S as 本地评测实现
  Note over B,S: 启动时
  B->>R: 校验 Benchmark 清单，登记版本与适配入口
  Note over B,S: 收到 Benchmark 实验时
  E->>R: 解析 ticket-resolution 版本和依赖
  R-->>E: 返回清单与适配入口
  E->>X: 读取并校验 Case，生成任务说明
  X-->>E: 返回公开执行输入、环境要求、评分引用
  E->>S: 提交已固定资产和版本的任务
  S->>S: 按要求运行 Agent，调用评分入口
  S-->>E: 返回任务状态和结果引用，生成实验报告
```

</details>

<details><summary>E. 新评测集：增加一份标准数据</summary>

`extensions/evaluation/datasets/support-orders/` 提供 manifest、Case Schema 和用例数据。在 `extensions/evaluation/datasets/registry.json` 登记一项。标准格式复用宿主已有的读取器，新增数据即可接入。

```mermaid
sequenceDiagram
  participant B as 宿主 bootstrap
  participant R as 评测集目录
  participant E as E1 实验模块
  participant L as 标准 Case 读取器
  Note over B,L: 启动时
  B->>R: 登记评测集版本、数据引用、摘要与 Case Schema
  Note over B,L: 实验选择该评测集时
  E->>R: 找到所选评测集版本，记录本次要读取的版本
  R-->>E: 返回读取该版本评测集所需的信息
  E->>L: 从该版本的评测集中分页读取 Case
  L-->>E: 返回本页 Case 和下一页的起点，区分可发给 Agent 的输入与仅供评分的参考答案
```

</details>

<details><summary>F. 新诊断分析器：分析 Token 使用效率</summary>

在 `extensions/diagnosis/analyzers/token-efficiency/` 提供分析实现，在同级分类注册表登记版本和入口。诊断模块登记任务和状态，调用所选分析器并保存报告。

```mermaid
sequenceDiagram
  participant B as 诊断宿主 bootstrap
  participant R as 分析器目录
  participant D as E2 诊断模块
  participant W as analyze-evidence 用例
  participant X as token-efficiency 实现
  Note over B,X: 启动时
  B->>R: 登记版本、必需证据和分析器工厂
  Note over B,X: 收到诊断任务时
  D->>R: 解析版本并检查 Token 用量证据
  D->>W: 启动本次分析，传入要读取的数据版本
  W->>R: 获取已固定版本的分析器
  R-->>W: 返回分析入口
  W->>X: analyze(证据快照、授权读取器)
  X-->>W: 返回诊断发现及依据
  W-->>D: 保存报告，返回报告引用
```

</details>

## 5. 存储与部署

### 5.1 各类数据保存在哪里

| 数据            | 目标存储                            | 关键保证                                            |
| ------------- | ------------------------------- | ----------------------------------------------- |
| 实验、任务、权限      | SQLite / PostgreSQL / openGauss | 共用逻辑模型；每种实现都验证事务、唯一约束和并发行为。                     |
| Trace、Span、聚合 | ClickHouse                      | 批量写入、分页查询。观测模块核对整批数据写入完整后才允许查询；中断时按批次补写或补记完成状态。 |
| 原始批次、报告、附件    | ArtifactStore：持久磁盘，后续可接 S3      | 保存不可变内容，引用含范围、大小及摘要；切换后历史引用仍可读。                 |
| 可重算数据         | CacheStore：内存，后续可接 Redis        | 支持读写和删除，可设置缓存多久后自动过期（TTL）；回执、任务和恢复进度写持久存储。      |

### 5.2 数据库接入、建表与迁移

**统一入口。** 业务模块以操作名、授权上下文和输入调用 `storage.transactional.read(...)` 或 `storage.transactional.transaction(...)`。业务模块声明各操作的输入、结果和权限范围，例如“保存指定版本的评测集”。foundation 只定义只读快照、事务、批写、分析查询等通用能力。宿主登记操作名并校验参数和权限。登录前的凭据验证由专用认证入口处理；普通工作区操作必须携带已验证的 workspace。

| 契约       | 上层能依赖的保证                                                                                                     |
| -------- | ------------------------------------------------------------------------------------------------------------ |
| 事务读取和写入  | 同一次只读操作内的查询共享一份快照。批写中途失败时事务不能提交部分结果。写失败区分业务冲突、确认未提交和提交结果未知。提交未知时先按原操作标识核对回执或持久状态，再决定是否重试。                    |
| 分析读写     | 登记分析操作时声明查询读最新结果还是按修订或游标读取稳定结果。批写声明重放键、摘要和可见时机。删除声明返回时已受理还是已生效。                                              |
| 操作登记和适配器 | 用 `StorageOperationRegistry` 将操作名绑定到参数解析、可信身份范围和对应的只读、事务或分析处理器。宿主按配置选择事务库、分析库、产物及缓存的提供者。事务库和分析库另向部署进程提供维护接口。 |

契约见[存储接口入口](../../../packages/core/foundation/storage/index.ts)。

**事务在哪里执行。** 对接 dev 时，一次已登记的操作可映射到 Storage Core 已有的类型化入口或批提交协议。业务流程决定哪些写入必须一起成功，拥有连接的存储宿主在同一事务内读取、判断、写入、提交或回滚。例如保存评测集时，版本头、release、别名、操作回执和 outbox 一起提交。TS 回调只用于进程内实现，跨进程调用传操作名和数据。宿主维护三种事务库的方言、驱动、迁移与备份校验；目录树中的后端位置是可选实现位置，接入 dev 时直接适配已有存储服务。[dev 事务实现](https://gitcode.com/openeuler/agent-insight/blob/c6ef915e82760472fe5492d8eefd2c4ac65b3d55/services/storage/relational.py#L196)

| dev 中的实际操作族                       | 通用契约如何承接                                                         | 业务方或适配器必须保留的语义                                                                                                                                                                              |
| --------------------------------- | ---------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| IAM、项目、评测集、资产、报告、诊断、实验状态与版本       | 只读快照 + 写事务；宿主 session 提供参数化 query、execute、executeMany 和受影响行数     | 多表提交、唯一键初建、条件更新、批量全成或全退。按真实范围复核身份；全局账号使用 principal 范围。                                                                                                                                      |
| 任务领取、续租、取消、配额、回执、outbox、导入检查点     | 一个注册写操作组织行锁、条件写和回执记录                                             | 按执行代次拒绝迟到写回。相同幂等键和摘要重放原结果，内容变化返回冲突。                                                                                                                                                         |
| ClickHouse Span、RAS、基础设施、使用量与分析事实 | analytical.append 批写，query 承接单条、分页、筛选、聚合以及按版本按块读正文，remove 承接范围删除 | 各查询定义游标、顺序和结果，删除区分受理和生效。授权范围、稳定事件 ID、修订、摘要与投影水位由对应操作校验。[dev 分析读写](https://gitcode.com/openeuler/agent-insight/blob/c6ef915e82760472fe5492d8eefd2c4ac65b3d55/services/storage/clickhouse.py) |
| 原文、制品、可重算缓存                       | ArtifactStore 流式保存和读取不可变引用，CacheStore 按授权范围读写和过期                 | 原件按摘要校验。关系库提交不能撤回已写文件或 CH 数据，可靠投递沿用 outbox、版本和回执。                                                                                                                                           |
| 就绪检查、空库初始化、升级、旧库搬迁                | 部署进程注入 StorageMaintenance；搬迁工具使用各自源快照、受控批次和检查点                   | schema 版本、历史迁移校验和、备份凭证、回滚与在线业务隔离由数据库专项维护。                                                                                                                                                   |

当前平台由 foundation 根据配置选择事务、分析、产物和缓存实现。业务适配器在装配时登记具名快照、事务和分析操作。观测批次、Span 投影和评测集版本使用类型化操作目录，其余适配器用同一宿主绑定现有类型化处理器。跨模块的原子写入登记为一个组合操作，在同一事务使用两个模块的写入实现。接入新的数据库引擎时，在存储和对应业务适配器中提供 SQL 绑定、表结构与迁移实现，`application/` 继续使用原有接口。

PostgreSQL 和 ClickHouse 各自记录已运行的迁移版本和校验和。PostgreSQL 在迁移期间持有排他锁，正常业务事务使用兼容的共享锁，可同时写不同业务资源。升级时旧版本的写入进程也要纳入部署协调。

本次映射以 dev 提交 `c6ef915e8` 为基线。核对入口包括事务内单条与批量 SQL、条件更新、快照查询和 ClickHouse 读写。按下表找实际调用方，再为其登记具体操作。新基础接口覆盖的是操作种类，每个业务操作的输入、绑定、授权和真实后端验收随该能力迁移。

| dev 源码（`services/storage/`）                                                                                     | 迁移时必须一起覆盖的写者或读取者                       |
| --------------------------------------------------------------------------------------------------------------- | -------------------------------------- |
| `iam.py`、`authorized.py`、`control.py`、`platform_controls.py`                                                    | 账号、组、授权和资产身份；草稿、别名；平台记录批量提交与授权版本       |
| `datasets.py`、`dataset_generation.py`、`evaluator_assets.py`、`experiments.py`、`trigger.py`                       | 资产版本头、发布/删除/恢复、生成任务、RunPlan、实验和复核结果    |
| `benchmark_core.py`、`benchmark_cancellation.py`、`diagnosis.py`、`diagnosis_runs.py`、`trace_reports.py`           | 下发、领取、取消、额度、诊断轮次和报告发布                  |
| `observations.py`、`collector_*.py`、`agent_traces.py`、`trace_metadata.py`、`trace_outcome.py`、`trace_transfer.py` | OTLP 和采集器并行入队、Span 版本与删除、标签、线程关联、转移与回执 |
| `clickhouse.py`、`trace_list_sql.py`、`trace_analytics.py`、`semantic_usage.py`、`infra.py`                         | 受限范围读取、聚合、分块正文、用量、基础设施和跨库投影            |
| `legacy_import.py`、`migrations.py`、`relational.py`                                                              | 离线迁移、版本核验、备份证据、分批恢复和迁移屏障               |

#### 两个请求写入同一数据库时，谁能同时提交？

dev 基线的 PostgreSQL 事务入口使用 `schema_meta` 上同一行的排他锁，openGauss 继承该行为。即使同一用户在同一工作区分别编辑甲、乙两个评测集也会排队。新契约要求 PG/openGauss 的普通写者共享迁移屏障，业务互斥只覆盖会共同改变同一规则的记录。宿主为每个写操作登记保护资源、键字段和方式（唯一键、条件写或行锁），可从 TransactionHandler.guards 反查所有共同写者。守卫描述供审查，约束仍须通过数据库语句和实际连接验证。SQLite 保留单写行为。迁移使用独占屏障并重新核验 schema 和备份；PG/openGauss 的锁模式分别在真实数据库上验证。

- **已有对象和初次创建。** 以工作区和对象键锁定版本头，或按预期版本条件更新并检查影响行数。同一对象的保存、删除、恢复、后台发布采用相同规则。首次创建使用唯一键或稳定父记录，获得保护后复查 owner、版本、回执及摘要。未找到的行无法用行锁保护。
- **真正共享的约束。** 采集的队列顺序记录和工作区容量、Benchmark 的工作区额度、组内最后一名 owner 等有各自的保护范围。所有写入口按一致顺序获取多把锁，同类记录按键排序。队首有有效租约时保持原顺序。死锁回滚和使用过期版本编辑应返回可区分的错误。受保护写入和撤权须共享可排序的授权依据。
- **跨库和恢复。** CH 写入、设备下发和模型调用放在事务外。先保存意图和稳定操作编号，再执行外部动作，最后用当前代次登记结果。提交结果未知时先查回执。重放已有 dev 路径中的外部副作用前必须证实其幂等性。
- **验收门槛。** 各后端用独立连接、受控暂停点、有界超时及最终读回验收。类型检查只证明调用形状。PG 和 openGauss 必须分别记录以下结果，SQLite 单独验证既有语义。[dev 关系库测试](https://gitcode.com/openeuler/agent-insight/blob/c6ef915e82760472fe5492d8eefd2c4ac65b3d55/services/storage/tests/test_relational.py)

| 用例                     | 必须观察的结果                                                           |
| ---------------------- | ----------------------------------------------------------------- |
| T1 独立写 / T2 同对象旧版本     | A 写甲但未提交时，先观察 B 写乙已提交，再释放 A。同写甲时只有一个新版本，过期方得到版本冲突。                |
| T3 初建重放 / T4 认领与最后一个名额 | 同键同内容返回原回执，异内容冲突。两个领取者或两个实验竞争最后一个名额，仅一个有效占用。                      |
| T5 采集                  | 并发入队遵守队首和容量，重复批次返回原回执；删除和迟到 Span 交错后不复活 Trace，indexed 可与 CH 事实核对。 |
| T6 生命周期与权限 / T7 迁移与回滚  | 取消或撤权后旧代次和旧权限均不能生效。迁移与业务写双向互斥，多表中途失败后版本、额度、回执全部回滚。                |

本地部署默认选择 SQLite。选择外置事务库由 `POSTGRESQL_URL` 或 `OPENGAUSS_URL` 决定，已配置连接失败时停止初始化。SQLite 使用独立的 schema 迁移和单写事务，将任务唤醒记录在当前事务中，提交成功后发送进程内通知。启动补查和低频扫描负责补投。数据文件归单机持久目录，跨主机部署使用共享外置事务库。旧库导入独立于启动迁移。表结构迁移 SQL 和维护接口归存储模块，源码和镜像部署通过服务端的迁移入口执行。独立运行的数据导出、转换、回填和校验工具统一归 `tools/`。

### 5.3 多架构镜像和部署文件放在哪里

`deploy/images/` 和 `deploy/compose/` 统一管理。同一发布标签支持 AMD64 / ARM64；后续 Kubernetes 放 `deploy/kubernetes/base/`，OpenShift 差异放 `overlays/openshift/`。

集群中各平台副本连接同一事务库，并能读取同一份原始 Trace、附件和报告。部署时由单个进程执行迁移，再完成首次管理员初始化。新增副本以 `GET /health` 检查进程，以 `GET /ready` 检查两库及必要表是否可读，再接收业务流量。已有任务按第 3.6 节的领取有效期判断是否接管。（见部署专项《Agent Insight 多实例部署改造分析》）

## 6. REST 契约、迁移与验收

### 6.1 REST 路径与接口清单

页面 API 按业务模块命名。项目入口形如 `/v1/projects/{projectId}/evaluation/jobs`；采集器和设备同样使用新版路径。采集器配置项目的上报 URL，发送 OTLP 数据；登录回调归 /v1/auth。九组核心工作流的参数表、输出和流程图、旧能力映射及源码统一见[REST 接口评审总表](目标REST接口总表与存量行为覆盖.md)。模块调用与扩展类型见[TypeScript 契约稿](Agent-Insight平台SDK.d.ts)。

首版部署固定使用 `default`。REST 保留项目路径段，前端和客户端自动使用该值。账号、数据和凭据在服务端仍按项目与身份校验。独立账号可在客户端安装页生成个人上报 Key，安装脚本将 Key 写入本机配置。服务端校验其账号状态及凭据修订版本，接收 OTLP 上报后按账号归属记录。旧部署在事务库、分析库和归档副本上一起迁移范围，完成历史数据和归档读回后再切换。

#### Agent 评测版本

Agent 概览的「评测版本」由评测模块提供。首次读取显示初始版本。登记外部版本号（选填）和变更说明后，平台为该项目、登录身份和 Agent 追加一个版本。历史版本可以逐个读回。使用设备执行普通实验时，可固定所选 Agent 的版本标识、修订号和摘要。实验服务核对三个字段和所选 Agent，设备继续使用实际安装的 Agent。

版本使用已有事务存储。各平台实例对同一 Agent 的登记按该 Agent 的记录加锁。相同幂等键和内容会返回原版本，复用幂等键登记不同内容会返回冲突。[Agent 评测版本 REST 契约](../../../apps/server/rest-interfaces/evaluation/agent-evaluation-versions.openapi.json)

### 6.2 重试、收件确认与任务状态

<details><summary>展开接口约定与调用示例</summary>

| 操作      | 协议保证                                                                                                     |
| ------- | -------------------------------------------------------------------------------------------------------- |
| 创建 / 启动 | 按契约携带 Idempotency-Key；同项目、身份、操作下，用相同的键和参数重试会得到首次提交的结果。沿用同一个键却改了参数，返回 409。202 表示任务已保存，执行进度需另行查询。          |
| 设备消息    | 平台经已认证的 WebSocket 推送完整命令。设备持久化后发送 ACK，在同一连接上用 RESULT 回传结果。平台按 messageId 和 attempt 校验投递，按 requestId 返回回执。 |
| 评分与取消   | score_only 按 Case ID 找到指定版本的运行数据并评分。execute_then_score 将测试输入发给指定执行端，参考答案只供评分使用。取消后查询最终状态。                |
| 断线与重试   | 按来源和消息编号识别重复消息，重发未确认的消息。平台恢复后按执行编号核对任务状态，避免重复启动。                                                         |
| 查询与错误   | 分页以各操作契约为准。ApiError 包含错误码与定位编号；400 参数、401 身份、403 权限、404 不可见、409 冲突、429/503 暂不可受理。                        |

示例：向项目 p1 的 `POST /v1/projects/p1/evaluation/jobs` 提交任务，返回 202 和任务编号。

```json
{"mode":"execute_then_score","dataset":{"id":"orders","revision":"1","digest":"sha256:example"},"executionTarget":"runner-a","evaluators":[{"key":"exact-match","version":"1.0.0"}]}
```

</details>

### 6.3 怎样从页面错误找到日志

服务入口捕获异常，响应携带错误码、`error_id` 和 `request_id`。页面展示错误码和本次错误的 `error_id`，运维可以据此找到日志，再用 `request_id` 查看同一次请求的记录。生产默认记录 WARN 及以上级别。宿主按 LoggingPolicy 选择 stdout 或文件；文件轮转按单文件上限、总量上限及保留天数配置。ErrorReporter 在入口捕获一次，已知错误沿用模块定义的稳定错误码（如 TRACE_INDEXING），未知异常使用安全通用码。响应通过 ApiError 返回，原因和堆栈由 LogRedactor 过滤后记入受控日志。

### 6.4 迁移顺序与验收

本节描述前后端分离首版迁移。旧界面的逐项对照按[首版界面验收清单](master界面逐项对照与验收计划.md)执行。

| 阶段                | 工作                                                                     | 通过条件                                         |
| ----------------- | ---------------------------------------------------------------------- | -------------------------------------------- |
| 1. 迁页面与定义 REST    | 按模块迁入页面、导航和操作，并在 OpenAPI 中定义对应请求、响应、鉴权和错误。对照旧页面与旧 API，逐项记录入口和操作的去向。    | 前端可以构建，界面的请求有对应契约。所有旧页面和操作均有迁移记录。            |
| 2. 定义模块接口并接入 Mock | 由各模块负责人定义服务方法、输入输出及调用关系。联调使用可读写的 Mock 实现，通过相同的 Controller 和 REST 契约调用。 | Mock 能演示页面所需的查询、编辑、异步状态和失败响应。错误码与定位编号沿用统一格式。 |
| 3. 用 Mock 验证界面能力  | 按模块验证主要用户操作、重要边界和跨页面跳转，并按对照表记录结果。                                      | 旧版能力在新版界面有可走通的操作路径，交互和异常状态符合契约。              |
| 4. 迁入真实实现         | 按依赖顺序接通真实业务、鉴权和存储，处理并发、重试、日志与异常，并用真实数据跑主要流程。                           | 主要流程能用真实依赖完成。实验、Trace 和 IAM 的跨实例场景按下节验收。     |

每个模块批次跑针对性检查，每个阶段结束时集中验证并汇报已覆盖、待完成和有阻塞的范围。已有 Trace 导入、实验评分及设备执行链路作为真实回归基线。

#### 第 2 步首批联调

独立轨迹评测使用 [TrajectoryEvaluationService](../../../packages/core/evaluation/interfaces/trajectory-evaluation-service.ts) 作为模块入口。REST 接口层校验项目身份、请求字段和幂等键，再调用相应的服务方法。启动平台时用 EVALUATION_TRAJECTORY_MOCK=1 显式装配内存实现，从 Skill 评测进入「独立轨迹批次」。该实现支持建立及追加批次、查询评分进度和结果、更新自动观测设置、删除批次和结果。它按项目和调用者隔离，重启后清空。评分结果由 Mock 生成。

#### 第 2 步优先能力联调

平台启动时将需要的开关设为 1。Controller 使用原有 REST 路径、鉴权和错误响应。共享入口按模拟资源编号或显式请求模式匹配，普通资源继续由原服务处理。Mock 按调用者范围保存数据，数据随平台进程重启清空。

| 能力        | 启动开关                                                          | 已接入的操作                                                                                                    | 首批联调入口                                                                                                                              |
| --------- | ------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| Benchmark | EVALUATION_BENCHMARK_MOCK                                     | 示例评测集和目标、环境准备及进度、实验创建和启动、报告、提交物和证据下载、复制和取消、Skill 样本生成、故障模式查询。配置回调密钥后，支持执行端和评估端各自上报进度、上传产物及提交终态            | /experiments/new?datasetId=benchmark-mock-dataset&amp;revision=1                                                                    |
| 实验式轨迹评测   | EVALUATION_EXPERIMENT_TRAJECTORY_MOCK                         | 按任务或用例配对创建、空批次和追加、批次与结果查询、取消和重评、移除、实验报告及用例读回                                                              | /skill-eval/trajectory?backend=experiment；可输入示例任务编号 mock-agent-debug-task                                                           |
| Skill 生成  | OPTIMIZATION_WORKSPACE_MOCK；模型选项依赖 PLATFORM_MODEL_CONFIG_MOCK | 生成会话可选模型、通用或运维场景；Tavily 配置后可启用联网搜索。Mock 保存会话设置                                                            | 开启 PLATFORM_AGENT_RUNTIME_MOCK 后，以 `[mock:question]` 或 `[mock:permission]` 开头的消息可验证追问与权限应答                                          |
| 工作台内嵌评测   | EVALUATION_WORKBENCH_MOCK                                     | 静态评测、生成触发评测集、创建与执行嵌入实验、查看报告及复用配置。失败时可发起 AI 修复、复测并发布候选版本。发布后待外部验证，登记通过后才能激活；Watch Mode 可追加一条模拟 Trace 并手动停止 | 通过样例 /skill-workbench?sessionId=workbench-mock-session-example；失败样例 /skill-workbench?sessionId=workbench-mock-session-static-repair |
| Agent 调试  | DIAGNOSIS_AGENT_DEBUG_MOCK                                    | 报告提交、进度、重跑和删除，Skills 核验，两类流程对齐，以及导入为诊断报告                                                                  | /fault?executionId=mock-agent-debug-execution                                                                                       |

手工维护的可靠性评测集与其他普通评测集共用事务存储和版本历史。创建或修改时，服务按故障模式目录校验每条用例的模式、子模式和参数。联调用 `EVALUATION_BENCHMARK_MOCK=1` 提供示例故障目录，评测集本身仍写入数据库。

补充联调开关包括 `OBSERVATION_EXECUTION_ARCHIVE_MOCK`（示例执行选择、会话和可靠性证据）、`DIAGNOSIS_WORKSPACE_MOCK`（诊断运行、会话和 SSE）和 `EVALUATION_CUSTOM_EVALUATOR_MOCK`（自定义评估器目录、版本和发布）。[启动和回调说明](../../../docs/zh/how-to/platform/refactor-module-boundaries.md#联调-benchmark实验轨迹工作台及-agent-调试)

按页面操作核对 REST、Controller、Core 方法和装配状态后，再安排浏览器验收。真实实现和 Mock 使用同一业务契约。[业务流程与接口覆盖总表](目标REST接口总表与存量行为覆盖.md#按业务流程核对-core)

第 2 步按 REST 操作核对 348 项，27 项复用真实实现，其余项通过启动参数装配联调用实现。各模块的运行条件和第三方格式范围见[接口总表](目标REST接口总表与存量行为覆盖.md#第-2-步集中验证与范围)及[开发联调说明](../../../docs/zh/how-to/platform/refactor-module-boundaries.md#完整模块联调)。

#### 第 3 步浏览器验收

对照旧版源码逐模块操作新版页面。可靠性评测集、Benchmark 子用例诊断、观测时间线和图表、Skill 生成设置与外部验证通过双语浏览器复验。关闭 Mock 后已检查 Trace、普通实验与已保存的可靠性数据。[浏览器结果及第 4 步基线](目标REST接口总表与存量行为覆盖.md#第-3-步浏览器验收记录)

#### 第 4 步真实实现迁移

保留页面现有 REST 契约。可复用旧版业务时迁入所属模块；依赖外部系统时通过模块接口装配对应实现。未接通的环节在联调表标明实际能力和错误响应。

平台设置按项目、身份及设置键保存，价格按项目保存。并发更新仅锁定对应设置记录。模型密钥和自定义请求头加密后写入，API 只返回配置摘要。连接测试仅向部署开通的服务地址发起请求。

普通实验的评论和人工分按项目、工作区、所有者及实验保存，人工分作为结果附加信息读取。自定义评估器采用目录版本处理并发写入，发布版本关联不可变 Skill 文件。评测配置保存手工要点和上传原文。重新解析通过持久化作业调用已配置的模型，实例退出后可由其他实例接管。路由补齐保留逐条结果和失败编号。Trace 回流先按幂等键保存选定版本和拟写入内容，再通过评测集版本接口保存用例。两个步骤中断后可以按原请求续做。

普通实验通过评估器目录查询当前工作区已发布的自定义 LLM 版本。Core 冻结评估器定义、关联 Skill 文件引用及 `evaluatorSettings`，供首次评分、重评及追加用例复用。执行设置按已选版本保存，评估器按受支持的匹配参数评分，单次评估使用独立期限，可重试的错误按配置重试。绑定 Skill 的自定义评估器通过已注册模型读取附件和申请执行脚本，文件由评测适配器从快照读取，脚本由 Docker 提供隔离执行，逐评分点记录在评分结果中。内部定义和文件引用不通过普通实验计划响应返回。计划和结果复用现有持久化结构。

普通实验可以按原来保存的评测集版本、Trace 和评估器复测。新实验及运行保留独立编号。提交用例诊断时保存确认的输入输出、Trace 证据版本、评分和人工修订。诊断页面可以在任务执行时查询评测证据、Trace 或 Benchmark 产物检查及报告生成的实际进度。页面选中和已记录 Skill 版本有明确关联的发现后，可使用该版本及所填约束生成候选草案。

已有 Trace 的批量评测保存选定版本、参考答案及运行回执。执行方领取任务并按注册版本调用结果评估器，另一实例可在租约过期后继续处理。依赖参考答案的评估器缺少答案时记录用例错误。零分仍表示评分过程正常完成。数据集下发执行属于另外的评测流程。

安装令牌和设备凭据只存摘要。设备登记在一个事务内消耗安装令牌并创建身份，心跳和能力版本更新锁定对应设备。设备列表按认证用户读取。故障模式目录从旧版定义迁入，保存可靠性评测集时与界面采用同一个目录。设备心跳可领取自己的待同步 RAS 配置。平台保存配置校验和、版本和投递状态，设备写入文件与运行时加载分别确认。

Benchmark 将执行用例和评分输入在平台侧分别保存。设备使用登记身份领取任务，以当前运行的凭据上报进度和产物。评分进程只领取评分输入及指定运行的产物，按实际内容计算结果。平台实例共用任务及回执，报告可跨实例读取。

独立轨迹评测和实验式轨迹评测共用 Trace 证据和模型评分。实验式评测在提交时保存配对用例的评测集版本。任务领取、评分结果与取消状态保存在事务库，Trace 数据读自 ClickHouse。

工作台保存本次评测使用的 Skill 版本、静态问题和模型产生的候选。候选用相同静态规则复测，通过后可写入待外部验证版本。内嵌用例评测使用已登记的评估器。Watch Mode 按账号、Skill 版本和用例输入匹配已索引 Trace，停止后保留已保存的结果。

Agent 调试从已索引 Trace 读取 Span 和 RAS 证据，保存报告与产物引用供其他实例读取。模型的诊断结论须引用实际证据。调试工作台的试运行由已配置的 Agent 执行。

[真实实现迁移和剩余依赖](目标REST接口总表与存量行为覆盖.md#第-4-步真实实现迁移记录)

### 6.5 跨实例验收场景

下列场景列入 `test/ST/` 的系统验收计划。使用两个平台实例 A、B，共用事务库、Trace 分析库和产物存储。测试中指定每一步由哪个实例接收，以便验证请求确实跨了实例。

| 场景               | 怎么验证                                                                          | 通过条件                                                              |
| ---------------- | ----------------------------------------------------------------------------- | ----------------------------------------------------------------- |
| 实验启动、重试和接管       | A 持久化启动请求后模拟响应丢失，向 B 用相同幂等键和参数重试。原执行方运行期间启动另一执行方，随后中断原执行方，等待接管，再模拟旧执行方迟到写回。   | 重试返回同一运行编号，只有一份实验运行。有效期内无人抢占，过期后新执行方接续任务，旧写回被拒绝。从任一实例均能查到同一终态和结果。 |
| Trace 分批上报和跨实例读取 | 将已知 Span ID 及父子关系的一条 Trace 分两批，分别报给 A、B。向 B 重发 A 已确认的那批，停掉 A，再从 B 查详情并读取原始批次。 | 重发返回同一批次回执。数据可查询后，Span ID、数量及父子关系与输入一致，原始批次可从 B 读取且摘要一致。          |
| IAM 登录和项目授权      | 为测试用户配置一个可访问项目和一个无权访问的项目。从 A 发起登录，将同一浏览器的回调交给 B，登录完成后分别经 A、B 访问两个项目。          | 回调通过校验，只绑定一个平台用户，两边识别出的用户编号相同。两个实例均允许访问已授权项目，拒绝访问未授权项目。           |

### 6.6 首轮观测验收

先迁入前端页面源码，接通 Trace 列表、详情和导入。页面通过 REST 访问观测模块。首轮以配置的项目访问凭据认证，浏览器会话和采集凭据均由服务端校验。

| 实施步骤           | 验收                                                                                      |
| -------------- | --------------------------------------------------------------------------------------- |
| 接通统一异常处理和日志    | Trace 导入失败时页面显示错误码和定位编号，以编号查到对应实例的脱敏日志。在独立的日志测试中验证分级、轮转和保留。                             |
| 接通上报、共享产物和事务受理 | 原文写入共享存储，回执及 Trace 关联在一次事务提交。跨实例重发同键、同正文时返回原回执，同键不同正文返回冲突。                              |
| 接通分析投影和查询      | 执行方在事务库领取批次及租约，向 ClickHouse 写入按批次标识的 Span。一个批次完整写入后，当前租约持有者才能将它标记为可查询。查询只读取已有事务完成标记的批次。 |
| 验证两个实例与两库故障    | 中止一个实例前后比较回执、父子关系和原文件摘要。分别中断事务库和分析库，核对受理状态、恢复及旧租约写回。                                    |

文件导入和上报沿用同一受理与索引流程。首轮使用隔离验证数据库，存储迁移与现网数据搬迁在数据库专项中演进。验收的存储命名和业务字段可以参照本轮 REST 契约及迁移。

普通账号仅可读取归属于自己的 Trace 数据和原始回执，项目管理员可以读取项目内全部数据。同一个 Trace ID 下存在多名提交者时，详情、导出和版本证据只纳入调用者有权读取的 Span。浏览列表和看板向 ClickHouse 提供 PostgreSQL 中已索引、可读取的批次范围。ClickHouse 完成搜索、排序、分页和看板汇总。

首轮 PostgreSQL 验收在真实 PostgreSQL 和 ClickHouse 上运行。验收脚本从 `schema/transactional/opengauss/upgrades/001-observation.sql` 读取两库都能执行的 SQL，在选定的事务库建立 `observation_batches`（批次回执和租约）和 `observation_trace_batches`（Trace 与批次的关联）。ClickHouse 保存 Span。该验收覆盖观测链路，PostgreSQL 专属建表和升级脚本仍待迁入。

### 6.7 按功能迁移页面和后端

以旧版页面和 API 行为为对照，按[页面迁移进度和 REST 总表](目标REST接口总表与存量行为覆盖.md#页面迁移进度)核对入口、操作和数据来源。先在 `apps/web/src/app/` 接入页面与新版 REST，再完成服务接口和 Mock。真实实现、跨实例和存储验收按 6.4 的顺序推进。历史数据迁移由数据库专项负责。

| 模块       | 本轮已接入或抽出的能力                                                                   | 后续迁入顺序                                     | 到哪个结果算迁完                                 |
| -------- | ----------------------------------------------------------------------------- | ------------------------------------------ | ---------------------------------------- |
| E0 观测    | Trace 页面支持导入、列表、详情与导出。评测和诊断可通过 Trace 版本与操作编号保存不可变证据引用。                        | 补稳定分页，再接 Agent 概览、协作关系、质量和任务观测。            | 页面能按实际筛选读取和导出数据。实验与诊断使用同一版本证据。跨实例读回保持一致。 |
| E1 评测    | 普通评测集、ROUGE、完全匹配与实体 F1、实验列表、创建与报告已接入。实验可使用已有 Trace 评分，也可通过配置的 OpenCode 运行后评分。 | 迁入专用评测集、生成、自定义与模型评估器、Benchmark、设备执行和逐用例续跑。 | 评测输入版本可核对，取消后拒绝迟到结果。                     |
| E2 诊断    | `InfrastructureDiagnosisService` 可分析 vLLM 采样窗口。                               | 将真实采样接入该服务，再迁基于 Trace 的诊断提交、进度、报告和会话。      | 从页面提交诊断能定位输入版本，重启后能查到任务或报告。              |
| E3 优化    | `VerificationService` 可汇总候选版本复测结果。                                            | 接入 E1 的实验复测结果，迁候选生成、工作台、验证、版本和发布。          | 候选版本可以复测，结果能查到固定的用例和版本。仅在发布后切换生效版本。      |
| E4 设备命令  | 实现设备命令入队、租约领取、收件确认和结果登记的核心能力。                                                 | 接入设备身份、注册、心跳和通信端，再迁入安装、设备状态及 RAS 配置页面。     | 并发领取只产生一个有效执行方。设备重连后可按投递编号恢复，重复回传得到一致结果。 |
| E5 项目与鉴权 | `AccessService` 支持通过配置的项目凭据建立当前项目身份，登录入口调用身份接口。                               | 接入 IAM、凭据管理和项目成员授权，再迁账号、组织和对应设置页面。         | 登录回调可由其他实例处理，撤销凭据和跨项目权限能正确生效。            |

平台模型、搜索、渠道、Webhook 等设置按各自使用方迁入。实验、诊断和优化的自动执行路径在相应凭据、运行时和数据接口接通后验收。

#### 实验执行与评分

- 创建实验时核对评测集版本、摘要和评估器版本。使用已有 Trace 时，为用例选定 Trace 的版本和包含输出的 Span，并保存快照引用及输出。可以按 Trace 输入批量导入参考答案和缺少的 Tool/Skill 目录。已有标注及目录继续使用。本次导入的目录由评测后端读取指定的来源评测集版本，随用例保存并传给评估器。执行后评分使用平台登记的运行时和固定的用例输入。
- 启动请求在事务库登记一次运行。平台实例领取带有效期的执行权，执行期间续期。失效实例无法写回。取消使当前租约失效，后台检测后中止执行。首轮在同一事务发布整份评分，实例退出时接管方从头执行该运行。
- 页面通过实验列表、创建、启动、取消和报告接口访问。验收同时覆盖复用已有 Trace、用 OpenCode 执行后评分、重复启动、跨实例读回和跨项目拒绝。
- 当前实验报告提供每个用例与评估器的得分或未评分原因。源码和 API 镜像均内置 OpenCode v2。平台运行时按任务所属账号读取模型注册配置，按次生成隔离配置，用后清理。同一 API 进程的 OpenCode 调用共享并发上限（`AGENT_RUNTIME_MAX_CONCURRENCY`，默认 2），普通执行、工具会话和工作区执行按调用顺序等待，取消时退出等待，清理后释放名额。设备下发和直接模型调用独立执行。普通平台文本用例禁用工具，诊断仅授权专用工具，设备执行沿用设备本机配置。 [实际 REST 契约](../../../apps/server/rest-interfaces/evaluation/evaluation.openapi.json)

#### 设备执行与 Trace 归档

普通实验、故障试验和 Benchmark 通过同一设备命令路径建立双向 WebSocket，使用设备专用 Bearer。设备空闲时通过 `READY` 声明本次可接收的命令类型及版本。平台按设备能力和账号权限从共享记录领取任务，发送包含完整命令的 `COMMAND`。设备持久化后发送 `ACK`，执行完成后发送 `RESULT`。平台用对应请求编号返回 `RECEIPT`。命令载荷由选定的业务处理器校验，两端的通信层处理信封、确认、重连和去重。故障试验的停止请求可通过 `CANCEL` 送达正在运行的设备。

设备通过 `REQUEST` 上报心跳、能力、RAS 配置回执和独立 RAS 事件。平台通过 `EVENT` 推送已持久化的 RAS 配置。写入回执校验设备、配置版本及校验和。重连时补发仍待确认的配置和客户端暂存的事件，平台按设备和事件投递编号去重。首次注册、OTLP 遥测和 Benchmark 产物上传使用 HTTP。

Benchmark 在同一连接使用 `PROGRESS` 回报进度，并通过 `RESULT` 引用已上传产物。平台校验设备、投递次数和产物所属运行，外部评分器继续使用独立的评分回调。

实例批量检查本机就绪设备对应已提交的可投递任务，按命令类型调用对应的任务模块。普通实验、故障试验和 Benchmark 均由事务保证原子领取和确认。任务入库唤醒连接所在实例，低频扫描兜底。设备重连后，未确认的任务可使用原命令编号和新投递次数补发。设备按命令编号和负载摘要恢复已保存的状态及回执。故障试验已确认执行但逾期仍缺结果时，平台将其标记为中断。现有 REST 入口可供已有客户端和一次性执行使用。

普通设备实验由注册设备在配置的本地工作目录发起新 OpenCode 会话。会话沿用本地配置的模型、Agent、Skill、MCP 和工具权限。现有 OpenCode 采集器收集模型、工具及子 Agent 事件，设备复用采集器的编码将完整 OTLP Trace 通过现有任务回执提交。设备适配用例命令指定的 Trace 和根 Span 标识，保留其余 Span 的父子关系。

评测模块校验归属、投递次数、唯一根、Span 标识和父子关系，随后复用观测归档与既有用例证据读回。仍可受理此前设备提交的单 Span 回执。验收覆盖真实工具及子 Agent、跨实例读回、现有回执重放以及不属于该命令或断开的 Trace。

普通评测统一下发 `evaluation.execute` 版本 5，设备通过 Harbor 执行已发现的 OpenCode、xiaoO 或 JiuwenSwarm。OpenCode 和 xiaoO 回传 OTLP，JiuwenSwarm 回传原生会话编号和回答，企业版同时回传请求编号。成功回执包含源 Trial，平台核对证据后在安全沙箱内评分。升级要求见[客户端本机作答](../../../docs/zh/how-to/platform/harbor-benchmark.md#客户端本机作答)。

实验按运行和用例生成稳定的命令编号及 Trace ID。设备使用独立凭据领取命令，持久保存后确认收件，再运行 OpenCode。设备保存包含起止时间和回答的根 Span，以及实际采集到的子 Agent、工具与模型 Span，再通过设备入口回传。平台核对命令编号、投递次数和 Trace 标识，受理归档后保存结果引用。评测模块等到指定回执索引完成，再从该回执的原始批次取输出评分。同一 Trace 新增的其他上报不会改变已选定的评分输入。报告从用例结果链接到 Trace 详情。

设备使用本地记录恢复已确认但未回传结果的命令。重放同一结果复用原归档回执。当前部署通过配置绑定一台设备，取消实验会停止等待并阻止其评分发布。设备本地记录丢失时，平台无法自动把已确认的命令重投给另一台设备。

已实现接口见 [Trace REST](../../../apps/server/rest-interfaces/observation/observation.openapi.json)、[评测集 REST](../../../apps/server/rest-interfaces/evaluation/evaluation.openapi.json)和[项目身份 REST](../../../apps/server/rest-interfaces/project-auth/access.openapi.json)。Trace 导出使用新版路径 `GET /v1/projects/{projectId}/observation/traces/{traceId}/export`，下载文件保存当前已索引的 Span。重新导入后生成新的 Trace ID。

#### 设备产物上传

设备通过 `POST /v1/projects/{projectId}/artifacts` 流式提交文件。请求的 Bearer 限定到具体业务资源，`X-Artifact-Purpose` 选择已注册的业务处理器，`X-Artifact-Resource` 指定资源，`X-Artifact-Name` 和 `X-Artifact-Sha256` 声明文件名和摘要。`Content-Type` 和 `Content-Length` 声明媒体类型和字节数。Benchmark 评分证据使用 `X-Artifact-Kind` 声明证据类型。

通用上传层校验请求格式、大小及摘要，通过 `ArtifactStore` 写入文件。业务处理器校验凭据和任务状态，登记上传与业务记录的关联。文件校验完成后才登记名额，内容写入后才返回可用的业务 `artifactId`。同一次运行用同名、同摘要文件重试可得到同一 ID，结果回执只能引用本次运行已保存的文件。Benchmark 旧上传路径供已部署的调用方兼容，OTLP 继续走独立的遥测入口。

验收覆盖上传响应丢失后的重试、拒绝其他运行的产物引用、结果关联与文件读回，以及五个核心 E2E。

#### 客户端一键安装

安装页生成一条 `curl` 命令，从平台的 `GET /install` 下载 Linux 和 macOS 共用的启动脚本。下载内容仅包含公开安装程序和部署的规范源地址。普通 Agent 的 Linux、macOS 和 WSL 接入默认安装采集器和常驻客户端。页面在原有安装授权响应中返回固定安装 Key。同一平台、账号和框架配置下生成相同的命令。固定安装 Key 绑定平台及账号，沿用现有账号凭据版本，仅可换取一次性设备注册令牌或下载普通采集安装脚本。脚本运行时通过既有 REST 接口换取一次性令牌，注册失败时仍可用安装 Key 下载采集器脚本。采集器最终使用个人上报 Key。采集器安装失败时已登记设备仍尝试启动服务。RAS 事件队列初始化失败时设备仍可上线处理普通任务，安装器报告 RAS 部分失败。

设备用令牌在默认项目登记。只有含采集安装权限的令牌才能在注册响应中领取同一账号的采集 Key。已登记的设备保存身份，重跑原命令继续使用同一身份。重新签发了令牌时，安装器同时提交现有设备凭据，平台校验令牌与设备归属同一账号后原子消费令牌，并返回原设备身份。双方不匹配时保留原身份。

发布流程生成共用启动脚本和常驻程序，源码与容器部署使用同一产物清单。安装器在 Linux 通过 systemd 用户服务、macOS 通过 LaunchAgent 启动进程。当前进程通过已认证的 WebSocket 获得心跳回执并保存本次启动确认后，安装器才提示设备上线。设备身份、采集凭据和服务配置分别保存，重试沿用已持久化的身份。

用户名免登录安装默认关闭。仅在受控内网的独立账号模式下设置 `PLATFORM_USERNAME_INSTALL_ENABLED=true` 后，外部系统（如 ucode）可只提交用户名，通过 `GET /v1/platform/installers/{standard|auto}?platform=<平台>&frameworks=<框架>&username=<用户名>` 免登录获取安装脚本。平台先校验安装器、平台和框架组合，再按规范化用户名（去空格、转小写）查询或创建无密码账号，拒绝管理员账号（409）和被禁用账号（403），为账号签发采集 Key 后生成脚本。仅 `standard` 和 `auto` 支持。未开启开关或非独立账号模式返回 503。调用方同时携带 Bearer 时以凭据为准并忽略用户名。该入口是有副作用的 GET，未登录时会创建账号，不要放在会被浏览器预取或安全扫描的位置。旧单体 `/api/ingest/setup` 不迁移。

验收包括源码和镜像分发、重复安装、跨账号拒绝、未连通时的失败结果，以及从平台通过 WebSocket 下发本机 OpenCode 任务并读回结果。

### 6.8 统一 Agent 遥测上报

原生 OpenTelemetry SDK、Collector 使用下列 OTLP/HTTP 地址，三类信号均使用有权写入该项目的采集凭据。平台根据路径及凭据确定项目、工作区和上报者。

| 信号      | HTTP 入口                                                     | 持久化和读取                                                    |
| ------- | ----------------------------------------------------------- | --------------------------------------------------------- |
| Traces  | `POST /v1/projects/{projectId}/observation/otlp/v1/traces`  | 原始请求进入共享产物存储，PostgreSQL 登记批次及索引状态，ClickHouse 保存可查询的 Span。 |
| Logs    | `POST /v1/projects/{projectId}/observation/otlp/v1/logs`    | 产物库存储日志及 OpenTelemetry 资源和采集范围，PostgreSQL 登记归档。           |
| Metrics | `POST /v1/projects/{projectId}/observation/otlp/v1/metrics` | 产物库存储指标及 OpenTelemetry 资源和采集范围，PostgreSQL 登记归档。           |

三类信号支持 JSON 和 Protobuf，可用 gzip 压缩。批次受理后使用请求的编码返回 HTTP 200 和空的 OTLP 响应。错误响应使用 OTLP 的 Status 格式，响应头 `X-Error-Code` 和 `X-Error-Id` 用于关联平台日志。Trace 完成异步索引后可查询。

框架自有格式由框架处理器生成同一套 Span，走相同的批次受理和索引流程。RAS、协作事件、命令收件和结果回传按各自的业务接口处理。日志和指标先做归档，按属性及时间查询可复用独立的分析投影。新版以 OTLP 信封归档，已保存的批次保留原样，旧批次跨格式重传可能形成一份新归档。

Dify 原生 OTLP 使用同一个项目入口。观测适配器保留 Span 标识、父子关系和原始字段，从 Dify 的模型节点、工具节点、输入输出和用量字段生成平台统一字段。Langfuse 的入口负责专用凭据校验，读取统一受理接口返回的 Span 数和 Trace ID 生成响应。 Dify Agent 的独立轨迹导出也使用同一项目入口。平台按 OTLP 自带的 Trace ID 和父子关系展示轨迹，Dify 自带的租户、应用和节点执行 ID 作为业务属性保留。

已有 Agent Insight 采集器可将 OTLP 目的地址和凭据指向此入口。观测层识别采集器声明的框架，将其会话、模型、Token、工具及输入输出字段映射到平台统一字段。显式上报的 GenAI 字段优先，原始属性仍可在 Trace 详情查看。

OpenCode 采集器的发布资产 `opencode` 保留 v2 插件，`opencode-v1` 提供仅默认导出插件工厂的 v1 插件。安装脚本根据本机主版本选择其一，两个入口共用 `opencode-uploader`，将工具调用和子 Agent 会话关联到同一条 Trace。

Claude Code、CodeAgent 和 DeepSeek Harness 在统一 Logs 入口归档事件。含有效会话标识和时间的事件按已鉴权的项目、工作区、上报者、框架及会话生成稳定 Trace ID，并生成可重复提交的事件 Span。原生日志中的模型、工具、用量和输入输出用于统一观测页面，原始日志保留在归档。OpenCode 和 Trae 在客户端生成 OTLP Span。OpenCode 通过调用和会话 ID 还原工具、模型和子 Agent。Trae 沿用本地 Hook 与队列，把多轮消息、工具和子 Agent 归到同一个根会话。同一平台和个人 Key 升级时沿用原队列目录，断线和追加事件保持 Trace 与 Span 标识。Claude Code 用原生日志中的提示和 Agent 来源关联子 Agent。DeepSeek Harness 用父会话 ID 连接同一上报者的 Trace。OpenClaw 可以使用原生 Span，旧版也可从指定本机会话导出模型、工具和子 Agent。存在实际模型调用时用实际调用统计 Token，只有用量汇总时保留汇总值。

已安装的采集器若需要旧地址或旧认证头，可通过设备上的本机转发进程接入项目入口。转发进程从本机收到并校验旧采集器凭据，使用配置的项目 Bearer 凭据发送请求。平台的 REST 契约保持项目级路径。发布包生成、安装和框架运行验收跟随各采集器的交付进度。

验收时用 JSON 和 Protobuf 上报 Trace、Log、Metric，从另一实例读取 Trace 并核对两库和共享归档。覆盖错误请求、无权项目和重发。

### 实验 Agent 身份

普通评测和 Benchmark 以 Harness 与实际 Agent ID 组成候选主键。设备仍按各自支持的执行模式上报模型和能力。设备实验计划持久化设备、Harness、Agent 和模型。普通设备命令在 v2 运行时选择中传递 Agent，Benchmark 作业通过已固定的设备选择传递相同身份。旧命令与既有 Case 仍可读取。

已有 Trace 的筛选、自动追踪和模型对比支持 Agent 名与 Harness。xiaoO 默认 Agent 和 JiuwenSwarm 个人版沿用历史别名。企业 Agent 通过目录中明确且无冲突的 Trace 名称匹配历史。没有可确认 Harness 的历史记录单独保留。新查询参数和设备上报字段见 [评测 REST 契约](../../../apps/server/rest-interfaces/evaluation/evaluation.openapi.json)、[观测执行索引契约](../../../apps/server/rest-interfaces/observation/fault-history.openapi.json)及[设备生命周期契约](../../../apps/server/rest-interfaces/foundation/device-management/device-lifecycle.openapi.json)。
