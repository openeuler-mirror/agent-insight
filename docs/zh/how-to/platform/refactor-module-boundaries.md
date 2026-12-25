# 前后端重构的模块接口与评审规则

适用于新骨架和迁入骨架的功能。设计接口时，先写出调用者要完成的操作、输入、成功结果、失败或重试的影响，再确定归属。一次调用应完成一个调用者可以独立使用的结果。例如导入 Trace 包含鉴权、校验和保存；从 Trace 生成用例草稿后还有用户确认，所以生成草稿和保存用例是两个方法。

[Web 页面、样式与双语验收](extend-web.md) · [采集器发布清单](../observability/develop-collector.md)

| 开发者要定义什么 | 必须放在哪里 | 评审时核对什么 |
| --- | --- | --- |
| Web 组件与辅助逻辑 | `apps/web/src/components/` 和 `apps/web/src/lib/` | 两层分别按 `shared/` 和 `modules/<业务域>/` 归档。共享代码不依赖业务页面、业务组件或业务辅助逻辑，辅助逻辑不导入组件。见 [Web 文件归属](extend-web.md#文件归属)。 |
| Web REST 客户端 | `apps/web/src/lib/api/shared/` 和 `apps/web/src/lib/api/modules/<契约归属>/` | 通用请求与流式响应处理不依赖模块客户端。客户端沿用 Server 契约的模块路径，包括 `project-auth/` 和 `foundation/<子模块>/`。公共布局可调用账号、安装和用量客户端。 |
| 页面调用的 HTTP 方法、路径、请求和响应 | `apps/server/rest-interfaces/` 下所属领域的 OpenAPI | Web 通过 REST 访问业务。项目授权由服务再次检查，身份来自可信入口。 |
| HTTP 请求处理 | `apps/server/src/controllers/` | 将请求转成服务输入，将结果或异常转成统一响应。URL、查询串等 HTTP 解析放在 `apps/server/src/http/`。Controller 调用 `interfaces/` 中的公开服务，按需复用 `validation/` 的业务入参校验和错误定义。 |
| 其他模块调用的业务方法 | 能力提供方的 `packages/core/<模块>/interfaces/` 根层 | 调用方通过公开服务及其输入输出访问能力。 |
| 模块内部存储和协作契约 | 同模块 `interfaces/internal/` | 明确声明操作、输入、结果和装配依赖。业务流程、适配器、对应的启动装配和测试使用这些契约；跨模块业务调用使用公开契约。 |
| 业务流程及内部规则 | 同模块 `application/` | 实现完整用例，组织业务校验、授权、读写和事务。实现私有类型与辅助规则随实现放置。 |
| 客户可以替换的实现 | 所属业务模块的 `interfaces/` 定义扩展接口；公开扩展契约放在根层，独立实现放 `extensions/<模块>/<类型>/<key>/`，并在该类型的 registry.json 声明 | 接入一个同契约扩展只增加实现包及登记项。模块内部的凭据验证、数据转换等宿主适配按需放在自己的 adapters。 |
| 启用哪些实现 | `apps/server/src/bootstrap/` 或 `apps/client/src/bootstrap/` | 初始化时按配置装配。core 依赖接口，具体扩展包、HTTP、容器和数据库驱动留在宿主或对应基础设施实现。 |
| 设备消息与传输 | foundation/device-protocol 定义消息、确认、处理结果；foundation/device-commands 定义平台发给指定设备的命令服务 | 客户端 communication 负责连接、重连和本地持久收发，handlers 分派，capabilities 串联流程。评测作业与发给设备的单条命令分别跟踪。 |
| 公共能力 | foundation/common 管调用上下文、产物引用、分页、错误和日志；foundation/storage 管存储契约与驱动；foundation/agent-runtime 管平台内置 Agent | foundation 只依赖自身或下层基础设施。通用存储不得出现实验、Trace 等业务流程，core 通过对应存储契约读写。 |

公开实验计划的评估器快照由 `evaluation/interfaces/experiment-service.ts` 定义。Web 引用此契约时不应加载内部裁判或校验库。观测的分析查询使用 `foundation/storage` 导出的 `AnalyticalQueryClient` 契约，驱动由存储运行时装配。Coding Agent 示例的会话、设备执行与对比逻辑归 `coding-demo`。

普通实验选择已有 Trace 时，表格分别标注链路标识与会话或任务标识。选择时核验详情中的有效输出。执行进度按阶段显示失败，设备返回已知错误码时显示对应处理提示，未知错误保留通用说明。仅规则检查通过时，Skill 工作台会提示未进行模型评估。

## Server 文件归属

以 `apps/server/` 为根目录。根据接口实际提供的能力选择所属 Core 模块，沿用 `observation`、`evaluation`、`diagnosis`、`optimization`、`project-auth` 或 `foundation/<子模块>`。例如批量评测的 URL 包含 `diagnosis/batch-tasks`，契约与控制器仍归提供服务的 `evaluation/`。设备命令、设备管理与通信协议分别归 `foundation/device-commands/`、`foundation/device-management/` 和 `foundation/device-protocol/`。

| 位置 | 放置规则 |
| --- | --- |
| `rest-interfaces/<归属>/`、`src/controllers/<归属>/` | 契约与控制器按相同规则归档。一个控制器可处理多份契约，按实际文件建目录。现有 `coding-demo.openapi.json` 和 `coding-demo.ts` 保持原路径。 |
| `src/http/` | `shared/` 放通用凭据处理、请求体读取和 JSON 响应。模块专用的路径、查询串和载荷解析放在 `modules/<归属>/`，沿用契约与控制器的归属规则。例如设备查询参数解析归 `modules/foundation/device-management/`。 |
| `src/runtime/`、`src/bootstrap/` | 前者放后台任务与设备连接共用的调度机制。后者负责依赖装配、显式注册处理器、监听和关闭。业务流程仍由 Core 实现。 |

移动文件时检查静态与动态导入、OpenAPI 相对 `$ref` 及其片段、[设计总契约](../../../../design/platform/frontend-backend-separation/重构接口.openapi.json)中的协议引用、测试路径和文档链接。纯目录调整应保留启动路径、路由匹配顺序及对外契约。运行 [Server 边界单测](../../../../test/UT/apps/server/shared/controller-core-boundaries.test.ts) 并回归相关请求与设备通信。

## 平台内置 Agent 运行时

评测、诊断和优化通过 [AgentRuntime](../../../../packages/core/foundation/agent-runtime/interfaces/agent-runtime.ts) 调用平台执行能力。`run` 用于普通任务和工具会话，`runWorkspace` 用于读写指定文件，`capabilities()` 声明工作区、工具协议和超时上限。涉及用户问答或审批的独立远程会话使用 `InteractiveAgentService`。

运行时适配器实现 [RuntimeProvider](../../../../packages/core/foundation/agent-runtime/interfaces/internal/runtime-provider.ts)。启动时用 `createAgentRuntime` 组合适配器和公共实现。每个 API 进程只创建一次 `createRuntimeCapacity`，并把同一个控制器注入所有平台执行入口。业务模块不导入具体适配器。

评审核对等待取消是否避免启动进程、初始化成功后是否总会释放资源、配置变化后已绑定的诊断是否仍校验版本。验证普通任务、工具和工作区共用并发上限，并检查超时或失败后临时文件和进程的清理。

## 平台内置 Skill

诊断、评测和优化模块把内置 Skill 放在 `extensions/<模块>/skills/<名称>/`。每个目录包含 `SKILL.md` 及包内的脚本和资源。同层 `registry.json` 用相对路径指定平台调用时读取的说明文件。服务启动时载入清单和说明。诊断和优化各用适配当前 JSON 契约的说明，Benchmark 根据请求加载路由和效果生成说明，Skill 生成使用包内模板。

业务用例负责 Trace 取证、版本绑定、数据校验及归档，模型按加载的说明生成结果。源码部署直接读取扩展目录，API 镜像通过 `COPY extensions` 交付这些包。旧脚本及参考资料随包保留供独立使用，平台调用沿用 Core 流程。开发接入和 PR 自检工具在 `tools/skills/`。

## TypeScript 接口怎样命名

| 对象 | 命名规则 | 本项目示例 |
| --- | --- | --- |
| 模块公开的业务服务 | 大驼峰。用“业务对象或职责 + Service”命名，让调用者能看出结果归属。 | `TraceTransferService.importTrace()` |
| 可替换的角色 | 大驼峰，用实现者的职责命名。转换外部格式用 Adapter，处理数据流用 Processor，提供并标识一个可装配实现用 Provider，负责存储读写用 Store。业务有明确名称时直接使用该名称。 | `ObservationAdapter.normalize()`、`Evaluator.evaluate()`、`StorageProvider.createStorage()` |
| 方法 | 小驼峰，以动作开头。查询一项用 get，查询集合用 list，能独立完成的业务操作使用业务动词。 | `getTraceDetail()`、`listTraces()`、`importTrace()`、`transaction()` |
| 输入输出 | 用业务名词命名，共用筛选条件用 Filter，含分页排序的查询用 Query，结果或持久回执用 Result 或 Receipt。 | `TraceFilter`、`TraceQuery`、`TraceImportResult` |
| 文件 | 小写单词用连字符连接。一个模块的相关服务和扩展接口可共用一个服务文件。 | `observation/interfaces/trace-service.ts`、`storage/interfaces/transactional/store.ts` |

`interface` 已表明声明类型，命名时省略 `I` 前缀及 `Interface` 后缀。新方法须先说明调用者和完成条件，再命名。数据库厂商名只用于相应的具体实现。

## 基础能力的调用边界

存储契约在 `packages/core/foundation/storage/interfaces/` 下按事务型（`transactional/`）、分析型（`analytical/`）、文件产物（`artifacts/`）和缓存（`cache/`）组织。`adapters/` 按同样四类放实现。操作登记和维护契约由事务型和分析型共用。装配和操作宿主放在 `runtime/`，迁移计划和 SQL 放在 `schema/`。PostgreSQL 适配器以 `postgresql` 登记，并使用 `schema/transactional/opengauss/upgrades/` 中的迁移。openGauss Lite 通过同一协议连接。MariaDB 通过原生协议适配器使用同一公共迁移计划。`schema/transactional/mariadb/upgrades/` 保存 MariaDB 基线 DDL 及后续公共版本对应的方言 SQL。适配器在迁移前核对每个新公共版本的方言登记和校验和。

将存储操作登记在业务存储适配器里。启动装配时，按稳定名称绑定操作类型、可信身份范围和对应处理器。业务方法传入已验证的上下文和参数，Foundation 校验登记项及范围，再打开事务或执行分析操作。以保存评测集为例，适配器调用 `storage.transaction('evaluation.dataset.save-version', context, input)`，一次事务完成版本、版本头和幂等回执写入。[评测集保存实现](../../../../packages/core/evaluation/adapters/dataset-transactions.ts)

已有的类型化适配器用 `registerTransactions()` 登记只读快照和写事务。ClickHouse 查询、写入和删除用 `registerAnalyticalOperations()`。需要声明操作目录及运行时输入解析时，使用 `StorageOperationRegistry` 配合 `createTransactionalStore()` 或 `createAnalyticalStore()`。两种形式在装配时绑定处理器，由同一宿主校验操作类型和可信身份范围。SQL、锁和会话留在宿主适配器。涉及多个模块的原子写入，应登记一个组合操作，在同一会话调用各模块的写入实现。[运行时入口](../../../../packages/core/foundation/storage/runtime/operation-host.ts) · [操作契约](../../../../test/UT/core/foundation/storage/storage-registration.types.ts)

业务模块通过 Logger 记录结构化事件。出现异常时，入口调用 ErrorReporter.capture 一次，按分类选 HTTP 状态并返回安全响应。页面显示稳定错误码和本次 error_id。服务端按 error_id、request_id 关联脱敏日志，生产默认 warn。文件日志由宿主配置轮转、总量和保存期限。独立评分进程使用同一日志配置。浏览器本地错误通过同源 `POST /client-errors` 传错误码和定位编号，不含错误原文或用户数据。离线或限流时可保留本地提示，日志上报依赖 Web 服务可访问。

框架专用的本机日志读取和格式转换归 `extensions/observation/agent-runtimes/<框架>/`。OpenClaw、WorkBuddy 的本机导出命令在 `apps/client/cli/`，由 CLI 处理参数并向平台提交 OTLP。设备版 OpenCode 实验的会话启动、Trace 收集和结果回传使用设备执行流程，运行适配位于 `apps/client/src/capabilities/execution/`。

## 提交和评审核对

- 新增文件前按职责核对所属模块和现有路径，代码评审检查文件归属。在仓库结构中新增目录时先说明路径、职责和现有目录为何不适用，经人工评审通过后再创建。见[目录设计](../../../../design/platform/frontend-backend-separation/Agent-Insight前后端重构方案.md#23-新代码和测试放在哪里)。
- 内部契约核对业务流程实际需要的方法，使用显式签名，并让适配器按契约返回。适配器工厂的 `ReturnType` 用于实现内部的类型推导。
- 给每个新公开方法列出调用者、参数和成功条件。框架无关的类型用 TypeScript 定义，输入输出不能暴露 Next.js Request、ORM 客户端或本机路径。类型与实现放在表中规定的位置。
- 标明跨请求状态的拥有者和稳定编号。成功受理前持久化，重试沿用原幂等键。设备按消息编号去重，后台任务接管时核对已下发的工作并阻止失效执行方写回。
- 查询、导出和产物读取都受项目权限约束。客户端能看到的错误携带稳定错误码、error_id 和 request_id。日志能按这些标识定位并执行脱敏、分级和保留策略。
- 存储读写使用 foundation 的具名操作。评审核对业务协调键、保护范围、加锁顺序、首次创建和重试；操作覆盖和双连接验收见[主方案第 5.2 节](../../../../design/platform/frontend-backend-separation/Agent-Insight前后端重构方案.md#52-数据库接入建表与迁移)。
- 新增或变更页面、组件或文字时，同时更新中英文 JSON。评审核对标题、按钮、表单校验、空状态、错误提示及无障碍标签，确认两种语言都能显示完整，文案键和插值参数一致。
- 单元验证放 `test/UT/<范围>/`。系统测试按被测模块归入 `test/ST/<模块>/`，foundation 的用例归入 `test/ST/foundation/<子模块>/`，核心 E2E 单独归入 `test/ST/e2e/`。测试夹具、运行辅助和配套资源放 `test/support/`。新增或变更公开行为时，同步对应契约、调用者和指南，列出实际执行过的验证。
- 项目按需运行的开发、维护工具放 `tools/`。独立的数据迁移、回填和校验工具遵循这一归属。部署时自动执行的建表和结构升级沿用服务端迁移入口与存储模块的迁移实现。

首批接口声明见[观测服务](../../../../packages/core/observation/interfaces/trace-service.ts)、[设备命令](../../../../packages/core/foundation/device-commands/device-command-service.ts)和[设备协议](../../../../packages/core/foundation/device-protocol/index.ts)。完整示例与扩展注册流程见[重构方案](../../../../design/platform/frontend-backend-separation/Agent-Insight前后端重构方案.md)。

| 调用场景 | Core 方法及主要参数 | 成功条件和重试 |
| --- | --- | --- |
| 实验列表请求普通实验和 Benchmark | 评测的 `ExperimentCatalogService.listExperiments(context, query)`，分页参数为 `limit` 和 `offset`。 | 返回已按调用者权限合并和排序的结果；分页返回总数。读取失败时重试原查询。 |
| 实验详情查看基线趋势 | 评测报告方法接收实验 ID 和 `includeBaseline`。 | 启用时，完成的实验可返回同项目、同身份下的可比评分。报告查询可直接重试。 |
| Agent 卡片查看或登记评测版本 | `AgentEvaluationVersionService.listVersions(context, agent)` 和 `registerVersion(context, draft, key)`。 | 查询返回历史及初始版本；写入返回已保存版本。登记重试沿用原请求和幂等键。 |
| 用例详情确认诊断并从结果发起优化 | 诊断的 `CaseDiagnosisService.preview/start` 接收实验、用例及评分编号，确认时还传快照校验值和幂等键。工作台会话创建接收诊断编号、Skill 执行版本及选中的发现。 | 诊断编号可读回快照及进度。优化计划先保存到 Copilot，会话确认后才开始执行。证据已变更时重新预览。 |

### 新增部署配置的归属

| 配置内容 | 放在哪里 | 示例 |
| --- | --- | --- |
| 每次部署可独立设置的值，包括端口、开关、连接地址、凭据和配置文件路径 | 在仓库根目录的 `.env.example` 登记环境变量。实际值通过部署目录的 `.env`、进程环境或部署方的密钥管理机制提供。 | `WEB_PORT`、`CLICKHOUSE_URL`、模块的 YAML 路径 |
| 需要一并编辑和校验的多条记录、列表或嵌套规则 | 按用途在 `deploy/config-examples/` 放置 `<用途>.example.yaml`。部署方单独维护实际 YAML 文件，可用环境变量指定路径。 | Harbor 题集目录中每个题集的标识、来源和参数 |

评审时核对以下事项。

- 同一个配置项只有一个正式的配置入口。环境变量可以指定 YAML 路径，结构化字段统一在 YAML 中设置。已有平台设置入口的配置沿用该入口。
- 说明配置由哪个组件读取、何时读取、默认值是什么，以及缺失或无效时的行为。环境变量示例和 YAML 示例只使用通用默认值、虚构示例或空值，避免提交真实凭据、账号和内部地址。
- 核对源码和镜像部署如何传入同一配置。说明默认路径、相对路径的解析基准，以及镜像部署所需的文件挂载。如提供首次复制示例的流程，确认重复启动和升级时会保留已有文件。

### 单测与系统验收

在根目录运行 `npm test` 递归执行 `test/UT/`。单测按调用层和业务模块归档，重点检查输入输出、授权、错误、版本、事务、幂等和状态转换。已有功能变更直接扩展对应的现有 UT，优先更新已有用例的输入和断言。全新功能才按所属模块新增独立 UT。系统测试按被测模块归档，覆盖完整的页面或服务流程。核心 E2E 的入口和场景放在 `test/ST/e2e/`，测试支撑文件放在 `test/support/core-e2e/`。需要只跑 Web 单测时，使用 `npm --prefix apps/web test`。

在 Docker 中使用隔离的 PostgreSQL 和 ClickHouse 运行系统测试。模型测试使用本地协议服务。设置 `EXPERIMENT_TEST_OPENCODE_BINARY` 为实际 OpenCode 可执行文件后，也会验证 Agent 和设备执行。

```sh
TEST_TRANSACTIONAL=postgresql node --import tsx --test --test-concurrency=2 'test/ST/{observation,evaluation,diagnosis,optimization,project-auth}/*.test.mjs' 'test/ST/foundation/*/*.test.mjs'
```

核心 E2E 沿用上游 `master` 的五个场景编号。001 验证登录、模型和设备接入，002 验证原生 OpenCode 和 Trace，003 验证 Skill 生命周期，004 验证已有 Trace 的评测、诊断与优化，005 验证故障检测、中断与恢复。准备仓库和 Web 依赖、Docker、Chrome 及 OpenCode v2 后，从仓库根目录单独运行：

```sh
npm ci --prefix test/support/core-e2e
CORE_E2E_CASES=all node --test test/ST/e2e/core-e2e.test.mjs
```

将 `all` 改为逗号分隔的场景编号可单独复验。可通过 `CORE_E2E_CHROME_PATH` 和 `CORE_E2E_OPENCODE_BINARY` 指定工具路径，通过 `CORE_E2E_ARTIFACTS` 指定证据目录。执行时生产编译 Web，逐例启动独立 SQLite、ClickHouse 和 API。模型 HTTP 响应来自本地协议夹具，浏览器、OpenCode 工具和 Trace 上报实际执行。报告记录源码提交、工作区状态和各阶段结果。缺少产品能力或部署依赖的用例记录为 `BLOCKED`，整轮以非零状态退出。

本地直接运行 003、004、005 默认启动真实的服务端评分沙箱。即使 ClickHouse 使用独立二进制，API 仍需能运行 Docker CLI、连接隔离的 Docker 引擎并加载匹配架构的评分镜像。可通过 `DOCKER_HOST` 指定测试引擎，通过 `EVALUATION_HARBOR_VERIFIER_IMAGE` 覆盖默认仓库。设置 `EVALUATION_HARBOR_VERIFIER_PULL_POLICY=never` 时须提前加载镜像。

将 `EVALUATION_HARBOR_PYTHON` 导出为已安装 Harbor 的 Python 可执行文件路径。未指定时测试优先使用 `/opt/harbor/bin/python`，找不到时由 API 使用 `python3`。以下示例使用测试镜像内的 Python，其他环境请替换路径。

```sh
export EVALUATION_HARBOR_PYTHON=/opt/harbor/bin/python
"$EVALUATION_HARBOR_PYTHON" -I -B -c 'import harbor'
docker info >/dev/null
CORE_E2E_CASES=003,004,005 node --test test/ST/e2e/core-e2e.test.mjs
```

要在本地复现 PR 门禁，使用 Node.js 24 和测试专用的进程评分入口。仍需上述 Harbor Python。若机器上没有 Docker，还需设置 `E2E_CLICKHOUSE_BINARY` 指向本机 ClickHouse 可执行文件。

```sh
CORE_E2E_GRADING=process CORE_E2E_CASES=003,004,005 node --test test/ST/e2e/core-e2e.test.mjs
```

此入口只允许三个场景使用的固定版本内置评估器。Harbor Trial 启动 Node.js 子进程运行同一份评分程序，固定题通过 API 回读 100 分及 Trial ID 后写入私有的 `grading.json`。进程模式不覆盖镜像拉取、容器隔离或自定义 Skill 脚本。生产启动入口不读取此开关，Docker 故障也不会触发模式切换。

AtomGit 的 `PR Build UT E2E` 流水线在目标为 `master` 或 `refactor/frontend-backend-separation` 的 PR 新建、追加提交或重新打开时运行。在 PR 的 Actions 页打开对应运行，可以分别查看 8 个 Job。

1. **生产编译**固定测试提交，编译一次 Web，上传 `e2e-build`。Next.js 的接口转发地址在编译时确定，5 个隔离容器各自在相同端口启动自己的后端。
2. **UT** 和 **001–005** 在编译成功后可并行执行。UT 包括 Harbor Python、流水线契约检查和完整 Node UT。每个 E2E Job 下载并校验这次编译产物，只跑自己的场景。实际并发数取决于可用执行机。
3. **汇总与门禁**在前置任务失败时仍会运行。7 个前置任务必须都成功，报告中的提交、运行、重跑轮次和编译产物必须匹配。缺少报告、缺少必要步骤、阻塞或跳过整个 Job 都不能通过。需要重跑时，请重跑整条流水线。

每个 Job 有摘要和分阶段制品。最终制品 `pr-e2e` 包含 `summary.md`、`report.html` 和 `report.json`。Node 和 Python 的跳过项单独计数。PR 校验只有读取权限。

独立的 `PR Result Comment` 从受信任的 `master` 每 5 分钟扫描最近 24 小时的 PR 运行。它核对当前 PR 最新提交、平台任务和汇总报告，通过 `action-bot` 在目标为 `master` 的 PR 下创建或更新一条结果评论。执行机排队会延后评论。评论异常不改变门禁结果。需要排查时，可在该工作流选择 `master`，填写 `pr_number`，勾选 `dry_run` 预览。指定 `run_id` 时仍须对应当前提交的最新运行。

流水线通过版本标签引用 Linux AMD64 镜像。镜像预装 Node.js、Chromium、OpenCode 和 ClickHouse。门禁与平台 API 复用同一个 Harbor 构建阶段。门禁使用 `/opt/harbor/bin/python`（Python 3.12）、`/opt/harbor/bin/uv`（0.9.26）和 Harbor 0.27.0，无需在运行时下载 Python 依赖。Node.js 依赖仍按仓库锁文件安装。

PR 门禁仅对 003–005 设置 `CORE_E2E_GRADING=process`。作业通过 API 创建固定题实验，核对报告与已保存的评分结果。门禁要求评分模式为进程、评分程序摘要为 SHA-256、得分为 100，并校验已保存的 Trial ID 格式。公开报告的 `grading` 包含 `mode`、`bundleDigest`、`score` 和 `trialVerified`，不公开原始 Trial ID。失败时查看 `errorCategory`。

独立的 Docker 集成测试在可访问专用引擎的测试机运行。先拉取与本机架构匹配的评分镜像，将 `INSIGHT_TEST_HARBOR_VERIFIER_IMAGE` 设为该镜像的完整引用。以下命令验证冻结证据、Skill 脚本限制、取消与卷清理。不要向 PR 作业开放共享宿主机的 Docker 套接字。

```sh
export DEVICE_HARBOR_PYTHON="${EVALUATION_HARBOR_PYTHON:?}"
: "${INSIGHT_TEST_HARBOR_VERIFIER_IMAGE:?}"
node --import tsx --test --test-name-pattern='independent Harbor verifier' test/ST/evaluation/harbor-job.test.mjs
```

维护者从仓库根目录执行 `docker buildx build --platform linux/amd64 -f deploy/images/Dockerfile --target pr-ci --load -t "$CI_IMAGE" .`，其中 `CI_IMAGE` 使用 SWR 仓库中未占用的新标签。在挂载源码的容器中用 `--init --network none` 执行工作流的 Harbor 测试步骤，确保测试进程的 PID 大于 1，验证通过后推送并确认可匿名拉取，再同步更新 `.atomgit/workflows/pr-e2e.yml` 和 `pr-result-comment.yml` 的所有 `container.image`。保留旧标签供回退。

CI 通过 `CORE_E2E_CHROME_CHANNEL=chromium` 使用随镜像安装的浏览器，读取镜像设置的 `E2E_CLICKHOUSE_BINARY` 启动隔离的 ClickHouse 进程。未设置 `E2E_CLICKHOUSE_BINARY` 时，核心 E2E 继续使用 Docker Compose。各场景的 `e2e-result-001` 至 `e2e-result-005` 制品只记录阶段状态、耗时、错误类别、本次构建标识、上述评分验证结果，不上传原始请求、Trace 或账号凭据。

新代码的引用在当前目录结构内闭合，历史实现可在 Git 历史中查阅。

在仓库根目录使用 TypeScript 5.9.3 检查全部 core 接口、SDK 声明和契约调用示例：

```sh
tsc -p tsconfig.contracts.json
```

### Trace 的读取范围

在普通实验的「使用已有 Trace」步骤选择主 Agent，再切换到子 Agent，可在同一条链路中分别勾选多个执行。每个执行生成独立用例。追加用例同样支持子 Agent。详情链接会定位到选中的子 Agent。监听和自动 A/B 配对仍按主执行处理。

主执行使用 Trace ID，子执行使用 `Trace ID:Span ID`。读取详情或提交普通实验时，`executionSpanId` 指定子树根节点，`spanId` 选择该范围内的输出。评估器和用例诊断只接收这棵子树。子 Agent 没有显式输出时，取它自己最后一次有效的模型或助手回复。旧实验仅指定 `spanId` 时仍使用完整链路。用例诊断复用实验评分时固定的证据，后续上报不会改写该快照。

在不支持 `LISTEN` 的 openGauss Lite 上，事务提交后由本实例唤醒相应的后台任务，回滚时不发送通知。其他实例保留定时扫描，可在原实例退出后接手。支持数据库通知的环境继续使用原有的跨实例通知。

主、子执行的标签独立保存。版本分析默认只统计主 Agent，切换到子 Agent 后只统计子执行。仪表盘按整条链路汇总，不重复累加子执行。升级前备份事务库，使用部署迁移入口执行 068，原有标签保留在主执行上。沿用现有 ClickHouse 表，迁移过程会刷新历史摘要。

普通账号可查看归属于自己的 Trace、导出和原始回执。项目管理员可查看整个项目。若多个账号上报同一个 Trace ID，普通账号只看得到归属于自己的 Span。平台在 PostgreSQL 中确认批次权限与索引状态，ClickHouse 执行浏览列表的搜索、分页以及观测看板的汇总。

旧链接 `/trace?taskId=…` 和 `/trace?executionId=…` 会在当前项目查询对应执行并打开可访问的 Trace 详情。返回列表时恢复链接所带的筛选和页码。浏览时会话过期会自动进入登录页。重新登录后恢复原链接中的筛选、分页、选中的 Span 或协作详情。

链路追踪的 IP 列显示 API 接收 OTLP Trace 时观测到的公网地址。本机上报、私网连接和未采集到地址的历史记录显示为空。通过反向代理部署时，将 `AGENT_INSIGHT_TRUSTED_PROXY_HEADER` 设为 `x-forwarded-for`、`x-real-ip` 或 `cf-connecting-ip`，并在 `AGENT_INSIGHT_TRUSTED_PROXY_ADDRESSES` 中用逗号分隔 API 信任的代理 IP。代理需将实际连接地址追加到 `x-forwarded-for` 或覆盖单地址请求头。

存储由 foundation 装配。默认提供 SQLite 事务库、ClickHouse 分析库、本地或共享目录文件产物，以及进程内有界缓存。可用 `STORAGE_TRANSACTIONAL_ADAPTER`、`STORAGE_ANALYTICAL_ADAPTER`、`STORAGE_ARTIFACT_ADAPTER`、`STORAGE_CACHE_ADAPTER` 选择已注册实现，当前可选择 SQLite、PostgreSQL、openGauss 或 MariaDB 事务库。分析库、文件产物和缓存使用 `clickhouse`、`filesystem`、`memory`。多实例共享数据库和制品目录。缓存可在各进程独立清空。

### 运行首轮观测验收

根目录执行 `npm ci` 后，使用 `npm run check:types` 和 `npm test` 检查服务与基础能力。前端有独立的安装、构建和启动步骤，见[前端说明](../../../../apps/web/README.md)。

`node --test test/ST/observation/observation-multi-instance.test.mjs` 会通过 Docker Compose 启动隔离的 openGauss Lite（ARM64）和 ClickHouse、建立验证表，并启动两个平台进程。测试中断的是本次创建的实例与数据库。成功后可在输出的临时目录核对每个实例的日志。离线验收可用 `TEST_OPENGAUSS_ARCHIVE` 指定与测试校验值一致的 Lite 包。设置 `TEST_TRANSACTIONAL=postgresql` 可额外运行 PostgreSQL 版本。

按[平台部署指南](deploy.md)运行源码或镜像启动入口。未配置外置事务库地址时使用本地 SQLite，ClickHouse 必须可用。部署流程由单个进程执行 `npm run observation:migrate`。迁移建立事务表，并在需要时创建 ClickHouse 数据库和分析表。新部署自动使用 `default`，无需配置 `PROJECT_ID`。升级旧部署时，先在事务库、分析库和归档目录的副本上迁移旧范围（例如 `acceptance`）到 `default`。保持原主键关系和文件摘要，重算归档作用域与文件引用。登录并抽查旧 Trace 原始数据和实验后再切换服务地址。两个后端进程使用同一数据库和 `PLATFORM_ARTIFACT_DIRECTORY`，共用 `PLATFORM_BOOTSTRAP_TOKEN`，分别设置 `API_PORT` 和 `API_INSTANCE_ID`。用 `npm run observation:start` 启动。`GET /health` 检查进程存活。`GET /ready` 检查两库是否可用，失败时返回带定位编号的 503。SQLite 的迁移历史由 API 在打开数据库时校验，运行中的就绪检查读取 SQLite 的结构版本。SQLite 写锁繁忙时，API 在限定时间内异步重试开启事务。PostgreSQL 和 openGauss 在同一次网络往返中开启事务、获取写事务所需的迁移锁并校验迁移历史。迁移成功并通过就绪探针后再引流。生产默认输出 warn 及以上到 stdout。文件模式使用每实例独立的 `PLATFORM_LOG_DIRECTORY`，可通过 `LOG_MAX_FILE_BYTES`、`LOG_MAX_TOTAL_BYTES`、`LOG_RETENTION_DAYS` 调整轮转。

每个 API 实例默认可并行运行 4 个普通实验，`EVALUATION_EXPERIMENT_CONCURRENCY` 可设为 1–32，设为 1 时串行运行。同一实例依次领取数据库租约，领取成功后即可调度下一条实验。并发数达到上限后，任一实验结束即补位。该设置不改变单个实验的用例并发数、设备容量或 Benchmark 调度。多实例部署时需按实例数考虑设备和评分模型的总负载。

Trace 索引、删除、可见摘要同步、评测任务、实验重试、数据集生成、配置解析、录制批次、诊断、Skill 工作台及设备投递在任务事务提交后发出唤醒通知。PostgreSQL 和 openGauss 由每个 API 实例通过专用连接监听，MariaDB 实例轮询随事务提交的队列版本，SQLite 在当前 API 进程内分发。启动和重连时会立即补查，设备发送 `READY` 时也会检查积压。事件队列的空闲扫描默认每 10 秒一次，可用 `WORKER_FALLBACK_MS` 调整（100–60000 毫秒）。持续监测和基准任务的到期处理另有最长 1 秒的扫描间隔。任务、租约和回执由数据库保存，扫描可补回漏收的通知和过期的租约。

链路追踪列表、筛选项和统计按当前账号从 ClickHouse 的可见摘要索引选择摘要修订。普通账号使用自己的回执范围，项目管理员使用合并范围。事务库和 ClickHouse 的同步版本一致时，查询直接使用此索引。同步未完成或版本变化时，读取回执和删除记录核对可见范围。用户修改、标签、重评和可靠性筛选沿用事务库的实时数据。升级或恢复备份后，先保持所有旧版 API 停止，再由单个部署进程运行 `npm run observation:migrate` 回填已索引的 Trace，回填成功后启动新版 API。

Trace 详情页每次请求最多 100 个分页 Span。进入子 Agent 深链接时，首批会补齐目标及有限的祖先。向下滚动接近当前批次末尾时自动续载，失败时可在列表底部重试。Trace 更新后，旧游标会触发详情刷新。完整 Trace 导出通过独立操作执行。

在执行链路内搜索时，输入关键词会定位首个命中。按 Enter 或 Shift+Enter 在命中项之间切换，点击节点才会打开对应详情。搜索范围随已加载的 Span 扩展。

选择「跳到底部」可跟随新节点，加载完历史分页后也可滚动到底部进入跟随。向上滚动、查看某个节点或使用搜索时暂停跟随。暂停期间到达的新节点会显示「有新内容」。往下滚动加载历史分页时会保留当前阅读位置。

Agent 概览先展示父子 Agent，再展示调用统计和 Token 消耗。系统提示与 Hook 上下文在各自页签查看和复制。切换到工具等节点后再返回 Agent，会恢复原来选择的可用页签。

已接通的 REST 路径、输入和错误响应见[观测 REST 契约](../../../../apps/server/rest-interfaces/observation/observation.openapi.json)。

### 验证迁入的页面和接口

- Trace 详情可导出当前已索引的 Span。评测和诊断通过版本、幂等键和 `TraceEvidenceService.freeze()` 保存不可变证据。跨实例测试覆盖后续 Span 写入后重放原有引用、拒绝过期版本和拒绝复用冲突的幂等键。运行 `TEST_TRANSACTIONAL=postgresql node --test test/ST/observation/observation-multi-instance.test.mjs`。
- 评测集的创建与替换需要 `Idempotency-Key`，替换还需要用 `If-Match` 指定版本。运行 `node --test test/ST/evaluation/dataset-multi-instance.test.mjs`，检查两个实例之间的重复创建、并发编辑、历史读取和项目隔离。评估器从扩展注册表加载，页面从评测 REST 读取实际清单。新评估器按 `key` 和 `version` 注册。 [评测 REST 契约](../../../../apps/server/rest-interfaces/evaluation/evaluation.openapi.json)
- 导入 CSV 时，表头需同时包含输入和预期输出两列。无表头时依次填写输入和预期输出。给包含逗号、换行或双引号的字段加双引号，字段内用两个双引号表示一个双引号。普通和轨迹评测集可保留只填写预期输出的用例。
- 打开 `/quality` 查看质量监控。按 Agent、时间范围和 Skill 筛选。「质量结论」显示综合分、样本量和优先处理的问题。带执行证据的问题可以直接打开对应诊断。在「统一问题汇总」查看错误节点分布、发生次数、影响度和关联 Trace 数。点击「诊断 Top 簇」可对最高影响且带执行证据的问题发起后台诊断。在「综合分析」点击过程、成本或错误卡片可跳到对应明细。在「成本与质量趋势」切换综合、过程和成本曲线，悬停或聚焦时段可以查看样本数、异常标记和已记录的 P95 时延。点击有样本的时段可查到对应执行。「过程分析」展示各指标的优先级和适用条件，无有效样本时显示 N/A。展开「执行记录评分」查看 Trace ID、任务、评分、工具、成本与安全信号。点击行或 Trace ID 可进入该次执行的诊断。在表头清除趋势时段后回到整个报告范围。原生报表使用当前账号归属的已索引 Trace 和同一账号的轨迹评测结果。运行 `node --test test/ST/evaluation/evaluation-dataset-generation-no-mock.test.mjs` 验证双实例读回。 [质量监控 REST 契约](../../../../apps/server/rest-interfaces/evaluation/evaluation-insights.openapi.json)
- Web 会话通过项目身份接口校验凭据。部署当前按配置启用项目凭据适配器。 [项目身份 REST 契约](../../../../apps/server/rest-interfaces/project-auth/access.openapi.json)
- 设备命令按项目和设备保存。运行 `node --import tsx --test test/ST/foundation/device-commands/device-command-delivery.test.mjs` 验证并发入队、租约到期重投、收件确认与结果重放。要验证 openGauss Lite，设置 `TEST_TRANSACTIONAL=opengauss` 和 `TEST_OPENGAUSS_ARCHIVE`。测试通过独立数据库连接调用命令服务。

### openGauss Lite 6.0.5 设备下发运行时问题（!770 复审）

使用本地 openGauss Lite 6.0.5 安装包运行跨实例 WebSocket 验收。测试启动 openGauss 和 ClickHouse，从 openGauss 服务读取映射端口，并通过 `OPENGAUSS_URL` 连接。

```sh
TEST_TRANSACTIONAL=opengauss TEST_OPENGAUSS_ARCHIVE=/path/to/opengauss-lite.tgz \
  node --import tsx --test test/ST/foundation/device-commands/device-command-transport.test.mjs
```

本次实测完成迁移、账号登录、设备注册和 WebSocket 建连。运行时有两个独立的兼容问题待处理。

| 位置 | openGauss 返回 | 对验收的影响 |
| --- | --- | --- |
| 跨实例工作队列监听 | `LISTEN agent_insight_work` 返回 `0A000` | 监听连接无法订阅，设备在 8 秒内未收到另一实例发布的 `ras.config`。测试在此处超时，未执行后续命令下发、重连和回执断言。 |
| 故障设备登记 | 合并 `foundation_fault_workers.inventory_json` 使用的 `jsonb \|\| jsonb` 返回 `42883` | 设备注册成功，但故障执行器登记失败，影响后续故障命令下发。 |

### 维护前端双语文案

登录页和主导航提供中英文切换，选择在当前浏览器中保留。页面从 apps/web/src/i18n/zh.json 和 en.json 按同一个键取文案。修改已有文案时直接编辑对应词典，并保留两份词典中相同的变量名。词典随前端构建发布。页面格式化日期和数字时使用当前界面语言，业务数据和错误码沿用接口返回值。

### 联调独立轨迹评测

启动平台服务时设置 EVALUATION_TRAJECTORY_MOCK=1。在 Skill 评测的轨迹评测页选择「独立轨迹批次」，使用 Trace 任务编号或评测集配对提交。服务从同一 REST 地址提供批次、进度、结果和写入错误。数据存在本进程，重启后清空。联调可以检查幂等、项目授权、错误码和结果状态，评分由 Mock 生成。

### 联调 Benchmark、实验轨迹、工作台及 Agent 调试

可在同一个平台进程设置多个 Mock 开关。各模块的开关、演示入口和范围见[主方案的联调表](../../../../design/platform/frontend-backend-separation/Agent-Insight前后端重构方案.md#第-2-步优先能力联调)。使用常规项目凭据进入页面，读取或写入模拟资源时仍校验调用身份。联调数据存在本进程，重启后清空。

- Benchmark 默认自动生成结果。要从外部测试程序推送进度、终态和产物，同时设置 `EVALUATION_BENCHMARK_CALLBACK_DEVICE_SECRET` 和 `EVALUATION_BENCHMARK_CALLBACK_EVALUATION_SECRET`。两个密钥各至少 24 字符，且彼此及与平台项目令牌不同。回调凭据是 `base64url(resourceId).base64url(HMAC-SHA256(secret, JSON.stringify([projectId, kind, resourceId])))`。执行用 `execution` 和执行 ID，评估用 `evaluation` 和评估 ID。六个入口的请求字段及 multipart 表单见 [Benchmark REST 契约](../../../../apps/server/rest-interfaces/evaluation/benchmark.openapi.json)。
- 工作台静态评测通过样例使用 `workbench-mock-session-example`。使用 `workbench-mock-session-static-repair` 启动失败样例，静态检查阻塞后可进入 AI 修复会话，查看模拟候选差异与复验结果。
- 工作台 Watch Mode 从已有 Trace 启动。启动后自动追加一条模拟 Trace 并评分。可从实验报告查看结果并停止自动跟踪。
- 实验式轨迹评测和 Agent 调试可同时开启 `OBSERVATION_EXECUTION_ARCHIVE_MOCK=1`。选择示例任务 `mock-trace-diagnosis-task`，或读取示例执行 `mock-trace-diagnosis-execution` 的会话与可靠性证据。
- 手工可靠性评测集沿用普通评测集的版本写入。先运行数据库升级脚本，再在联调环境开启 `EVALUATION_BENCHMARK_MOCK=1` 使用故障模式目录。关闭调试开关后，已保存的版本仍可读。未配置真实故障模式目录时，写入会返回 `DATASET_FAULT_REGISTRY_UNAVAILABLE`。
- 同时启用 `EVALUATION_BENCHMARK_MOCK=1` 和 `DIAGNOSIS_WORKSPACE_MOCK=1` 后，完成 Benchmark 再打开用例详情。选择该次评分，预览关联 Trace 或产物并确认诊断。从同一用例打开诊断报告。
- 普通优化可在 Skill Copilot 的草稿历史中选择「下载草稿 ZIP」，保存对应轮次的文件，不必先采纳草稿。
- 在 Skill 工作台的优化报告中点击「下载候选 ZIP」，检查包内的说明和脚本后，将完整目录安装到独立的 Agent 环境。用原用例重新执行并对新 Trace 评分。下载不要求自动复测通过，也不会发布、激活或改变复测状态。候选被放弃后不再提供下载。
- 优化候选发布后显示为待外部验证。在工作台或版本详情登记验证结果。只有通过的版本可以单独激活。Skill 生成的模型选项来自项目模型配置，联网搜索开关要求项目已配置 Tavily。

### 联调 Trace 标签、实验反馈与快速开始

| 开关 | 验证步骤 |
| --- | --- |
| `OBSERVATION_TRACE_TAG_MOCK=1` | 先导入 Trace，待详情可读后，在「版本管理」创建标签，再从 Trace 详情打开执行标签编辑器，绑定、替换或移除标签。标签关联新版 Trace 的根执行。 |
| `EVALUATION_EXPERIMENT_FEEDBACK_MOCK=1` | 同时开启工作台或实验式轨迹评测 Mock。进入已评分用例，在管理面板调整或撤销人工分，展开实验、用例或结果的评论区查看和发表。 |
| `PLATFORM_QUICKSTART_GUIDE_MOCK=1` | 使用项目令牌登录后进入「快速开始」，标记阶段、刷新恢复进度，也可暂停、继续或重置。 |

快速开始的进度按账号保存。暂缓或停用时可以浏览其他阶段，恢复后回到账号已保存的阶段。重置和状态切换通过页底的进度操作完成。

Trace 内容仍由观测存储提供。标签、人工分、评论和引导进度保存在各自 Mock 进程中，重启后清空。人工分可单独查看，实验汇总沿用机器分。

### 完整模块联调

联调开关按业务选择。较多开关一起使用时，在独立项目和测试数据库启动。每个操作的开关和适用范围登记在 REST 契约的 `x-mock-scope` 中。

| 流程 | 开关与依赖 |
| --- | --- |
| Trace 浏览与采集 | `OBSERVATION_BROWSER_MOCK`、`OBSERVATION_RELATIONSHIPS_MOCK`、`OBSERVATION_INGEST_MOCK` 按需开启。高级搜索读取已索引的 Trace，并可结合原有标签 Mock。 |
| Skill 同步与 Langfuse | Skill 同步同时开启 `OBSERVATION_SKILL_SYNC_MOCK` 和 `OPTIMIZATION_WORKSPACE_MOCK`，客户端下载的版本来自同一优化目录。Langfuse 开启 `OBSERVATION_LANGFUSE_MOCK`，使用 `OBSERVATION_LANGFUSE_MOCK_PUBLIC_KEY` 与独立的 `OBSERVATION_LANGFUSE_MOCK_SECRET_KEY` 通过 HTTPS 上报 OTLP JSON。 |
| 评测和诊断 | `EVALUATION_DATASET_GENERATION_MOCK`、`EVALUATION_REQUESTS_MOCK`、`EVALUATION_BATCH_MOCK`、`EVALUATION_CONFIGURATION_MOCK`、`EVALUATION_QUALITY_INSIGHT_MOCK`、`EVALUATION_SPECIALIZED_MOCK`。调试工作台开启 `DIAGNOSIS_DEBUG_WORKBENCH_MOCK`，用例诊断沿用 `DIAGNOSIS_WORKSPACE_MOCK`。 |
| 优化 | `OPTIMIZATION_WORKSPACE_MOCK` 覆盖 Skill 目录、版本、生成和候选。与 `EVALUATION_WORKBENCH_MOCK` 一起开启可联动工作台。Skill 生成使用 `PLATFORM_AGENT_RUNTIME_MOCK` 验证示例交互。 |
| 账号与登录 | `PLATFORM_ACCOUNT_MOCK=1`，配置 HTTPS 的 `PLATFORM_ACCOUNT_MOCK_ORIGIN`，以及本地测试账号 `PLATFORM_ACCOUNT_MOCK_ADMIN` 和密码 `PLATFORM_ACCOUNT_MOCK_ADMIN_PASSWORD`。将 `PLATFORM_ACCOUNT_MOCK_EXTERNAL_MODE` 设置为 `organization` 或 `idaas_oauth` 可验证对应浏览器跳转；使用已配置测试账号完成授权。未设置时为独立账号登录。 |
| 设备外部接口 | `PLATFORM_INSTALL_DOWNLOAD_MOCK` 提供可下载样例，`PLATFORM_DEVICE_LIFECYCLE_MOCK` 和 `PLATFORM_DEVICE_MANAGEMENT_MOCK` 一起开启可验证配置快照和回执。 |

安装器样例和 Worker 安装脚本只输出说明，适合验证下载及附件格式。两个 VSIX 包和两个清单依赖交付产物。模拟模型结果保存在对应进程内，普通实验和 Trace 存储继续走真实链路。[REST 与 Core 覆盖表](../../../../design/platform/frontend-backend-separation/目标REST接口总表与存量行为覆盖.md#第-2-步接口与-mock-核对)

### 使用真实观测存储

执行 `npm run observation:migrate`，并用同一 PostgreSQL、ClickHouse 和产物目录启动平台实例。关闭观测列表、归档、标签和上报的 Mock 开关后，Trace 搜索、Agent 总览、看板和版本分析 读取已索引的 Trace。标签目录与绑定保存在事务库。会话详情可以读取已保存的消息和 Span。

RAS 事件按项目和设备任务编号保存，重复投递复用原事件编号。已索引的 Trace 带有同一任务编号时，执行详情和可靠性看板可以读取异常与恢复证据。RAS 删除操作返回删除的事件数量。Trace 调用树和 Agent 时间线会显示独立的 RAS 恢复节点。它在已关联的调用之后显示。有明确锚点时优先按锚点定位。旧 Trace 缺少模型消息编号时，加载完归档 Span 后会在同一 Agent 中，尝试匹配事件发生前最近且唯一的一条带正文的模型回复。缺少足够证据时，恢复节点显示在对应 Agent 的时间线。没有送达编号的旧回执可按同一 Agent 内唯一的原文折叠重复通知。点击恢复节点可查看已保存的操作、消息和结果，也可从 Agent 概览的「故障节点」或「执行证据」进入。选择子 Agent 时读取该子执行自己的可靠性事件。恢复节点仅在页面中呈现，归档和导出仍保留原始 Span。普通账号在可靠性详情和列表中只读到自己的事件，管理员可以查看项目内的事件。OpenCode 使用新版上传程序时会保留原生消息和片段编号，供已上报的 RAS 锚点关联。OTLP 日志和指标的已接收内容归档到产物存储。

通过 `PATCH /v1/projects/{projectId}/observation/data` 按执行编号或唯一任务编号保存任务文本、标签或反馈。标注只在当前调用者的浏览和查询结果中显示，Trace 详情及导出的原始证据保留采集内容。修改最终结果时，同时保存修订值并登记重评任务。使用返回记录中的 `rejudgeJobId` 查询评分或失败原因。重评使用该次修订值及匹配的结果评测配置。

原生 OpenTelemetry SDK 或 Collector 使用 OTLP/HTTP。以 SDK 环境变量为例，将 `OTEL_EXPORTER_OTLP_PROTOCOL` 设为 `http/protobuf` 或 `http/json`，将 `OTEL_EXPORTER_OTLP_ENDPOINT` 设为 `https://平台地址/v1/projects/项目ID/observation/otlp`。SDK 会追加 `/v1/traces`、`/v1/logs` 或 `/v1/metrics`。各信号单独配置 endpoint 时填完整地址。使用 `OTEL_EXPORTER_OTLP_HEADERS` 设置 `Authorization=Bearer%20<项目采集凭据>`，平台按凭据和路径确定项目及上报者。[采集 REST 契约](../../../../apps/server/rest-interfaces/observation/observation-ingestion.openapi.json)

三类信号均支持 gzip。成功返回 HTTP 200，Trace 会异步建立索引。Trace 保留上报的原始字节，Log 和 Metric 以 OTLP JSON 信封归档，保留资源和采集范围。查询上报错误日志时使用响应的 `X-Error-Id` 和 `X-Error-Code`。可用 `node --test test/ST/observation/observation-indexed-no-mock.test.mjs` 复验双实例。Langfuse 通过专用 HTTPS 地址和 `OBSERVATION_LANGFUSE_PUBLIC_KEY`、`OBSERVATION_LANGFUSE_SECRET_KEY` 上报。

在安装页勾选 **Dify**。如果容器需要使用另一上报地址，填写「Dify 容器可达的上报地址」，再在 Dify 部署目录执行 Linux / macOS / WSL 命令。手动配置时，展开「离线下载与手动接入」，从「OpenTelemetry 手动接入」复制环境变量。将变量配置到 Dify 的 `api` 和 `worker` 服务，替换 `OTLP_API_KEY`，确认两个容器都能访问该平台地址。Dify 原生导出 Trace 和 Metric。观测平台可按 Dify 筛选，Trace 详情可查看节点的输入输出、模型、Token 和工具错误。启用了独立 `dify-agent` 服务的版本，可复制「Agent 轨迹配置」中的变量并配置到该服务。API/Worker 与 Agent 使用同一个项目上报入口。Agent 默认生成独立 Trace。需要采集消息和工具内容时，在 Agent 侧显式设置 `DIFY_AGENT_TRAJECTORY_INCLUDE_CONTENT=true`。

已有 Agent Insight 采集器发出的 OTLP 中若携带 `agent.insight.framework`，观测层会统一映射框架、会话、模型、Token、工具和输入输出字段。采集器应把目标地址指向新的项目 OTLP 地址，使用该项目的 Bearer 凭据。原始字段仍可按 Span 查看。

OpenCode、JiuwenSwarm、Codex、Pi Agent、Qoder CLI、xiaoO、Hermes、QwenPaw 和 OpenClaw 本地会话导出通过原有 OTLP Traces 入口上报。更新采集器后，在同一会话中连续提问，列表应只有一条主 Trace，详情可查看每轮调用。摘要采用首轮输入和最新一轮输出，耗时按各轮执行区间的并集计算，排除轮间等待。重复上报同一批数据不会重复统计 Token或累加耗时。OpenClaw 导出时请保持正文选项一致。

平台通过已索引的 Span 恢复会话。重启后请继续原会话并保留采集器目录。仅存在于客户端且未上报的事件无法由平台恢复。不同原生任务、独立工作流和协作会话保留各自的 Trace。

JiuwenSwarm 加载新版采集扩展后，同一主 Agent 会话的连续对话在一条 Trace 下按轮展示。主 Agent 下的 USER 节点显示实际提问，保留请求原名与下层模型、工具调用。诊断使用用户输入，忽略模型上下文中重复的历史提问。摘要显示首轮输入、最新输出和执行区间合计耗时，扣除轮间等待。两轮使用相同模型时仍可按该模型筛选。需要 Jiuwen SDK 提供导出扩展接口，旧版 SDK 按原生 Trace 展示。

九问通过 `skill_tool` 加载技能时，Trace 根据参数 `skill_name` 识别技能，支持名称中的空格，并保留原始输入输出。团队模式下，执行列表按调用中上报的执行主体 ID 筛选 Skill。即使原始父节点指向 Leader，只要主体 ID 唯一对应 Member，调用就只归 Member。无法唯一匹配的主体不归给 Leader。未上报主体 ID 时，先检查能否通过 `gen_ai.agent.id` 唯一识别成员，再沿父节点查找最近的执行主体。诊断的「轨迹步骤」将加载操作显示在所属 Agent 下，不额外计为模型回复或普通工具。用文件工具读取 `SKILL.md` 仍是普通工具调用。其他框架同名的独立 Skill 保留原有执行记录。导入旧版 v2 Trace 文件时，列表和详情按同一规则识别九问 Skill，不用当前激活版本补写历史版本。

如果执行中包含九问 Skill 调用，上报端只提供工具总数或错误数中的一项，平台就用普通工具调用明细同时计算两项。上报端同时提供两项时，保留上报值。

九问分批上报时，若调用指向尚未收到的父节点且无法确认所属 Agent，或声明的主体与当前 Agent 不符，平台保留时间线记录。此类 Skill 加载、普通工具调用和模型调用不能作为当前 Agent 的 Skill 核验或优化证据。其他主体分支下未声明归属的加载记录不能用于确定当前 Agent 的 Skill 版本。若成功加载记录明确归属当前 Agent，即使父节点尚未到达或中间节点属于其他主体，步骤核验和自动诊断仍会检查版本冲突。版本冲突时，平台不提供该 Skill 的优化入口。父节点补齐后，重新发起核验或诊断会按完整链路判断归属。

九问未上报版本时，平台在接收 OTLP 时按上报账号和工作区查找同名技能的激活版本。若返回了完整的 `skill_content`，平台会逐字节比对激活版本的 `SKILL.md`。正文冲突时保留调用，标记版本未确认，不自动选取历史版本。未返回正文或明确标记截断时，沿用登记的激活版本，该版本可能与九问安装的版本不同。同一账号换批重传相同的 Trace、Span 和调用时，沿用首次记录的版本快照。补充环境标签或调整常规 JSON 字段顺序不影响绑定。含超出安全整数范围的数字或嵌套过深时，平台按原文比对，格式变化也可能视为新调用。回执区分没有激活版本和查询失败，两者重传后仍未确认。调用 ID（含旧字段 `gen_ai.tool.id`）、参数或返回内容改变时重新核验。

步骤核验要求能确定唯一版本。已记录的版本摘要或完整正文与取出的版本不一致时，平台会停止核验，避免使用同名重建的技能。明确失败的加载仍展示在时间线上，不影响重试成功后的版本判断。多次成功加载的版本冲突时跳过核验。同版重试时，`1` 和 `v1` 表示同一版本。即使上报了版本摘要，完整正文仍须通过核验，截断的重试不能覆盖正文或摘要冲突。

诊断整条 Trace 和单独诊断某次 Skill 执行时，都在模型分析前确定版本。独立 Skill 声明的版本与内部成功加载的版本不一致时，不生成该 Skill 的优化草稿。九问步骤核验先筛选属于当前执行和技能的步骤，再按时间顺序采样，最多 200 步、11,000 字节。模型只能引用本次提供的步骤。核验采样不改变诊断时间线。

生成优化计划还需要技能修复建议和关联到当前 Agent 的证据。若证据全部指向该 Agent 下的同一次独立 Skill 执行，其他 Agent 的加载失败不影响该执行的优化。自动诊断和导入诊断报告时，子 Agent 的错误、无法确认技能名称的调用、其他技能的加载失败和版本或摘要冲突的加载记录不能作为当前技能的优化依据。例如，先加载 `pptx` 失败，再加载 `xlsx` 成功，仍可核验 `xlsx`，但不会因 `pptx` 的失败建议优化 `xlsx`。

在 JiuwenSwarm 的普通 Trace 和团队 Trace 详情中，模型和工具调用按执行主体显示在对应的 Agent 分支。专家共享会话 ID 或子 Agent 同名时，仍分别显示在各自的分支下。直接打开某个调用可定位到对应分支。只有 HTTP 健康检查 Span 的 JiuwenSwarm Trace 不会建立索引，同批上报的 Agent Trace 仍可查询。

Trace 调用树的 Agent 时间条覆盖该 Agent 及其已加载的下级 Span，从最早开始到最晚结束。加载后续页时，时间条随已加载的调用范围更新。有正耗时的短 Span 保留可见时间条，亚毫秒耗时显示小数。JiuwenSwarm 的任务迭代显示为同一 Agent 的步骤，子 Agent 根据上报的执行主体和委托关系关联。

CodeAgent、Claude Code 和 DeepSeek Harness 通过原生日志生成的会话 Trace 在列表、详情和耗时筛选中使用同一个有效耗时。从每轮用户输入计到该轮最后一条执行结果，累加各轮已确认的区间。两轮之间等待输入的时间会从耗时中扣除。原始时间轴保留事件发生的时间。

DeepSeek Harness 详情把模型步骤和工具调用挂在主 Agent 下。模型步骤从同轮同步骤的开始事件计到模型结果，包含 Harness 的步内准备时间。工具耗时按调用 ID 从调用计到结果。缺少可配对的事件时保留已知时间，普通日志事件继续显示为时间点。

安装页会按所选框架展示上报地址。表中的路径均从 `/v1/projects/{projectId}/observation/` 开始。

| 框架 | Trace 数据来源及路径 |
| --- | --- |
| OpenCode、OpenClaw、Hermes、xiaoO、JiuwenSwarm、LlamaIndex、Qoder、AcTrail、Pi Agent、Qwen Code、Codex、QwenPaw、MCTS（xGovernor）、WorkBuddy、Dify | `POST otlp/v1/traces`。OpenClaw 可用官方 diagnostics-otel；其他框架使用原生导出器或对应采集器。 |
| Claude Code、CodeAgent、DeepSeek Harness | `POST otlp/v1/logs`。可识别的会话事件生成 Trace，原始日志也归档。Claude Code 可从安装页复制原生上报变量。 |
| Trae IDE | `POST otlp/v1/traces`。插件将本地 Hook 事件转换成 Trace Span。 |
| Qwen Code | 另通过 `POST otlp/v1/logs` 归档原生日志。 |
| MCTS（xGovernor） | Span 走 OTLP Trace。会话绑定和协作事件走 OTLP Logs。 |
| LangChain、LangGraph、AutoGen | 通过应用中的导出器直连 `POST otlp/v1/traces`。 |

分布式协作的会话绑定与事件分别使用 LogRecord 的 `eventName` 值 `agent_insight.collaboration.session` 和 `agent_insight.collaboration.event`。在 `body.kvlistValue` 中填写原会话绑定或协作事件字段，并使用与 Trace 上报相同的采集账号。多个进程可以分别写入同一协作。重复发送时沿用原协作、会话和事件编号，平台在对应 Trace 索引完成后解析关联。

Claude Code 的结构化补充事件使用 `eventName: agent_insight.claude.context`、`service.name: claude-code` 及 `body.kvlistValue` 中的 `sessionId` 和 `items`。即使上下文与原生日志先后到达，平台也按同一上报者和会话关联。补充事件及协作事件成功持久化后，OTLP Logs 响应包含 `X-Agent-Insight-Observation-Events-Accepted: 1`。滚动升级期间，收到不含此头的 HTTP 200 时，采集器保留待发事件。Claude Code 每个会话最多保存 512 条不同的补充项，超过上限时返回 HTTP 413。

「客户端安装」的 `curl` 命令从 `/install` 下载 Linux/macOS 安装器。选中普通 Agent 时，命令默认安装采集器和常驻客户端，同一平台、账号和框架配置下可以反复使用同一条命令。脚本以固定安装 Key 向平台申请一次性设备注册令牌。设备注册失败时，仍可用安装 Key 下载采集器安装脚本。采集器安装失败时，脚本继续尝试启动常驻服务。若 RAS 事件队列初始化失败，设备仍可上线接收普通任务，安装器会单独报告该项失败。Windows PowerShell 命令只安装采集器。客户端收到已认证 WebSocket 的心跳确认后，安装器显示已上线。重装沿用同一账号的设备身份。

普通 Agent 支持多选，LangChain / LangGraph、LlamaIndex 和 AutoGen 各自单独选择。选中 Python 方案后，页面只展示该框架的安装或 OTLP 接入步骤，再点一次可收起。

OpenCode 采集器把同一会话的多轮对话上报到同一条 Trace。收到用户输入后会上报运行状态，模型和工具完成后补齐各自的 Span，最后更新本轮结果。链路耗时累计各轮实际执行时间，轮间等待下一次输入的时间保留在时间轴里。子 Agent 挂在发起它的 `task` 调用下。工具详情显示 OpenCode 上报的调用状态。断网时批次保留在本地，上线后用同一个幂等键重发。历史已上报的按轮 Trace 可继续查看。

采集器使用安装时配置的平台地址。服务器 IP 可以通过 HTTP 接收 OTLP，也可以使用 HTTPS。覆盖安装 OpenCode 会更新采集插件和上传程序，并把使用同一插件标识的旧版 `Witty-Skill-Insight.ts` 备份到 OpenCode 配置目录下。使用 OpenCode v2 后台服务时，可在任务结束后执行 `opencode service restart` 重新加载采集器。

独立账号在「客户端安装」默认勾选 OpenCode。身份校验完成后，可在「Agent 接入」另选框架并复制目标操作系统的命令。安装页会标出当前系统缺少的采集器。多选时各采集器独立安装，缺包或安装失败不会阻止后续框架。命令结束时会列出失败项并返回非零退出码，已成功安装的采集器可以继续使用。清空选择后，安装脚本会在终端提示选择当前系统可用的框架。右栏可复制个人上报 Key，并查看所选框架的上报通道。OpenCode 安装脚本将账号的 `AGENT_INSIGHT_API_KEY` 与平台地址写入本机 `~/.agent-insight/.env`。重启 OpenCode 后会自动上报。该 Key 可用于 OTLP 和安装产物，改密或停用账号会使已有 Key 失效。

LangChain 或 LangGraph 项目复制接入卡中的环境变量及 Python 导出器配置。将 `config` 传给应用的 `invoke` 或 `ainvoke`。LangGraph 应用可将 `AGENT_INSIGHT_LANGCHAIN_FRAMEWORK` 设为 `langgraph`，使 Trace 按该框架归类。原 Langfuse 兼容入口在迁移验收期间仍可使用。LlamaIndex 项目在应用使用的 Python 环境中安装采集器，然后在入口调用页面给出的一行注册代码。AutoGen 项目可以查看 SDK 安装包状态，并展开「配置与代码接入」复制按项目生成的 Trace 上报地址和应用代码。

采集器构建脚本通过 `deploy/collectors/register-collector.mjs` 登记安装包。用 `unix` 指定 Linux 和 macOS 共用的脚本，单平台限制单独声明，例如 AcTrail 只登记 `linux`，WorkBuddy 只登记 `windows`。常驻客户端仍按系统选择启动方式。

自定义发布目录时运行 `node deploy/collectors/build-client-install.mjs <产物目录>`，再将 `PLATFORM_INSTALL_ARTIFACT_DIRECTORY` 指向该目录。产物包括一键安装入口所需的启动程序、常驻客户端和采集器。已有采集器可从客户端安装页重新生成命令，更新上报地址和个人 Key。

CodeAgent 在 Linux 和 macOS 上通过 shell 包装器启用原生 OTLP Logs。安装后重开 Bash 或 Zsh，继续用 `codeagent`。Hermes 在 Linux 和 macOS 上安装原有观测插件。若脚本提示需要手动启用，执行 `hermes plugins enable agent_insight_hermes --no-allow-tool-override`，然后重启 Hermes。

AcTrail 一键安装适用于 Linux 和 WSL，需要已部署的 `actraild` 和官方 `otel-http` 插件。手动配置时，将导出器的 `endpoint` 设为安装页显示的 Trace 地址，在 `[[headers]]` 中设置 `name = "Authorization"` 和 `value = "Bearer <个人上报 Key>"`。平台按 AcTrail 语义事件识别框架，保留原来的采集配置名，并提取模型、Token、工具调用和工具结果。

JiuwenSwarm 安装命令在数据目录中注册观测扩展。若企业版已在 `application_plugins/agent-insight-observability` 安装同名扩展，重装会同步更新该副本。首次加载或升级旧插件后，支持导出扩展接口的 Worker 在新会话开始时读取 `capture.json`，重新安装更新地址和 Key 无需重启。若宿主设置了显式扩展清单，在清单中启用 `agent-insight-observability`。

Pi Agent 在 Linux 和 macOS 使用本地扩展包，需要 Node.js 22.19 或以上、Pi CLI 0.82.1 或以上。重启 Pi 后，扩展按任务上报 Trace。MCTS（xGovernor）沿用 `agent-insight-mcts-run` 代理启动命令。安装页可填写 MCTS 仓库绝对路径。终端安装会先查现有配置和当前目录，再提示输入。

Windows 的 WorkBuddy 安装调用计划任务持续读取 Windows 会话 Trace。

安装页根据当前部署已发布的采集包生成 Windows PowerShell 命令。缺少采集包时，页面会列出受影响的框架，可取消这些选项后继续安装其余采集器。Dify 在服务部署目录接入，MCTS（xGovernor）在运行 MCTS 的主机接入。Windows 上的这两种接入使用 WSL 内的 Linux 命令。

WorkBuddy 5.11.7 macOS 版完成任务后，会将原生 Trace 写入 `~/.workbuddy-ai/traces/<PID>/trace_*.jsonl`。在仓库根目录运行 `node --import tsx apps/client/cli/export-workbuddy-trace.ts --trace-file "<已结束的 JSONL 文件路径>"`，并通过 `AGENT_INSIGHT_PLATFORM_URL` 和 `AGENT_INSIGHT_CAPTURE_TOKEN` 指定接收平台。平台使用自定义项目时，设置与部署一致的 `PROJECT_ID`。已知 WorkBuddy 会话 ID 时可加 `--session-id`。需要上报可用的会话正文和工具输入输出时加 `--include-content`。命令每次只处理指定文件。上报后可在链路追踪页按 WorkBuddy 筛选。

xiaoO 在 Linux 和 macOS 上通过 Hook 采集。先从安装页下载 `xiaoo-collector.py`，放到固定目录。用 Python 3.9 或更高版本运行 `python3 /绝对路径/xiaoo-collector.py manifest > /绝对路径/xiaoo-hooks.json`。将生成的 JSON 绝对路径添加到 xiaoO 配置的 `[hooker].plugins` 列表。启动 xiaoO 前，从安装页复制 `AGENT_INSIGHT_OTLP_TRACES_URL` 和 `AGENT_INSIGHT_CAPTURE_TOKEN` 并设置到进程环境。可用 `AGENT_INSIGHT_XIAOO_MODEL` 填写模型显示名。采集器在会话结束后发送 Trace，包含工具输入输出、模型用量和子 Agent 关系。网络失败时保留待发批次，后续会话状态事件触发补发。采集前请确认允许上报任务和工具内容。

xiaoO 在 Linux 和 macOS 上共用一键安装脚本，需要 PATH 中有 Python 3.11 或更高版本。脚本会注册 Hook、保存上报地址和个人 Key。重装时会替换配置中识别到的旧 Agent Insight 采集器注册，并保留原安装文件和其他插件。上报地址支持 HTTP 和 HTTPS。重启 xiaoO 后开始采集。已有安装需重新执行安装命令并重启 xiaoO，手动安装需同时更新脚本和 Hook 清单。新会话按每次模型和工具调用前后的 Hook 计时，包含 Hook 处理开销。缺少对应开始事件时保留零时长，历史 Trace 不回填。发布脚本同时提供手动安装所需的 `xiaoo-collector.py`。

Qoder CN CLI 的一键安装在 Linux、macOS 和 Windows 合并现有 Hook 配置。Qoder Desktop 和 JetBrains 使用各自的插件包。

Qoder 桌面版从安装页下载 `agent-insight-qoder.vsix`，在扩展视图选择「从 VSIX 安装」。执行「Agent Insight: Configure Qoder Desktop Collector」，把安装页的完整项目 OTLP Trace URL 填为 Host，填入项目采集凭据后重启 Qoder。扩展按桌面发行版合并 `~/.qoder/settings.json` 或 `~/.qoder-cn/settings.json`，之后工具和会话事件通过 OTLP Trace 直连平台。

统一发布会生成 Qoder Desktop VSIX。发布 JetBrains 插件时，给统一构建设置 `JETBRAINS_HOME`，指向提供 JBR 和 IDE 库的安装目录。安装页随后提供 `agent-insight-qoder-jetbrains.zip`。

### 启用客户端模型网关

平台业务通过 Core 的 `foundation/model-config` 调用已注册的模型。平台不提供对外模型转发接口。客户端本地网关仍可独立启用，Trace 通过 OTLP 上报。

OpenCode 或 Qoder CN CLI 的采集安装会准备模型网关组件。正常使用 Agent 仍走原模型地址。需要关联推理请求时，在 Agent 项目目录中显式启用。Linux 使用 `sh ~/.agent-insight/model-proxy.sh opencode`，Windows PowerShell 5.1 或 PowerShell 7 使用 `& "$env:USERPROFILE\.agent-insight\model-proxy.ps1" opencode`。Qoder CN CLI 使用参数 `qoder`，两个框架都启用时使用 `opencode,qoder`。自定义 `AGENT_INSIGHT_HOME` 时，从自定义目录执行。Qoder CN CLI 使用自定义配置目录时，传入同样的 `--config-dir`。

命令先检查本机网关是否就绪，再备份配置并改写支持的 HTTP 模型地址。平台采集 Key 与模型认证各自沿用原配置。网关只监听回环地址，模型请求直接发往原上游。已启用的 OpenCode 可以在请求时拉起网关。Qoder CN CLI 重启机器后，先执行启用命令，再启动 CLI。重装采集组件会准备新网关版本，并保留已运行的网关和模型配置。

每次实际转发生成一个 `X-Request-Id`，重试各有独立 ID。模型服务响应头返回的请求 ID 单独保留。Trace 与模型节点详情可查看和复制这些 ID，无法确定模型节点归属的请求只列在 Trace 级。部署 Web 时可设置 `AGENT_INSIGHT_INFERENCE_ANALYSIS_ORIGIN`，值为分析服务的 HTTP(S) 协议、主机与端口。推理分析链接使用 `/model-performance?GlobalTrackNO=<ID>`。

需要恢复直连时，关闭 Agent，将启用命令打印的 `latest.jsonc` 恢复到对应的模型配置文件，再重启 Agent。`original.jsonc` 保留首次配置的原件。若最后一次启用后又修改过其他配置，恢复前应保留这些修改。备份可能含模型凭据，应保存在本机。

Trae 安装脚本和 VSIX 均由发布构建提供。脚本合并全局 Hook 配置。首次使用时在 Trae 设置里启用全局 Hooks，将命令执行方式设为「本地自动运行」。新版插件通过个人 Key 向 OTLP Trace 入口上报多轮消息、工具和子 Agent。使用同一平台和个人 Key 升级时，插件继续读取待确认的本地队列。已经归档的历史 Trace 继续按原链接访问。

macOS 和 Linux 的新 Hook 按会话写入本地队列。每条事件最多 16 KiB，每个会话文件最多 4 MiB，队列默认最多 32 MiB，保留期默认 7 天。可用 `AGENT_INSIGHT_TRAE_SPOOL_MAX_BYTES` 和 `AGENT_INSIGHT_TRAE_SPOOL_RETENTION_DAYS` 调整队列。接近上限时优先省略大段正文。采集事件时检查保留期并回收已确认的闲置会话。断网时保留待发记录，网络恢复后自动补发。因容量或期限用尽而丢弃事件时，本地 Hook 日志记录 `TRAE_SPOOL_FULL` 或 `TRAE_SPOOL_EXPIRED`。

OpenClaw 在 Linux 和 macOS 上可为已配置的 Gateway 启用官方 `diagnostics-otel`，需要已安装且可加载的兼容插件。执行安装命令后重启同一个 Gateway 配置。对于 JSON5、拆分配置或已有其他接收地址的配置，按官方指南手动设置 `diagnostics.otel`。[OpenClaw OTLP 配置](https://docs.openclaw.ai/gateway/opentelemetry/configuration)

OpenClaw 旧版原生诊断只有模型用量和消息处理记录时，可在会话结束后运行 `node --import tsx apps/client/cli/export-openclaw-trace.ts --session-key agent:main:main`。使用 `AGENT_INSIGHT_PLATFORM_URL` 和 `AGENT_INSIGHT_CAPTURE_TOKEN` 指定接收平台。可用 `--state-dir` 指定原生状态目录，默认读取 OpenClaw 的状态目录。导出包含会话中的模型、工具和可确认的子 Agent 关系。原生会话为同一条模型消息记录了开始时间和完成时间时，详情会显示这段耗时。只有诊断插件汇报的会话级用量时，单次模型耗时仍为空。需要上传对话正文及工具输入输出时显式加 `--include-content`。同一批会话选择一种上报方式，避免模型用量重复统计。

QwenPaw 首次启动或重启时，等服务日志出现 `Background startup completed` 再发验收任务。HTTP 已可访问时采集插件可能仍在装配。Qwen Code 安装后重启客户端，原生导出器按各自地址发送 Trace 和日志并处理重试。按 Qwen Code 筛选可查看 `qwencode` 和 `qwen-code` 服务上报的 Trace。

Codex CLI 安装后，需要使用 Codex 自身的 Hook 审查流程确认新增 Hook。IDE 扩展可从安装页下载 VSIX 并单独安装。DeepSeek Harness 继续脱敏后上报日志。旧版依赖单独过期策略的上下文原文暂不随通用日志上传。

Claude Code 默认隐藏对话正文。需要在 Trace 中查看正文时，可在客户端开启 `OTEL_LOG_USER_PROMPTS=1` 和 `OTEL_LOG_ASSISTANT_RESPONSES=1`。[Claude Code 遥测配置](https://code.claude.com/docs/en/monitoring-usage)

已经安装的采集器如果只能发送旧地址或 `x-witty-api-key`，可在同一台设备运行本机转发。设置 `AGENT_INSIGHT_PLATFORM_URL` 为平台源地址，`AGENT_INSIGHT_CAPTURE_TOKEN` 为平台上报凭据，`AGENT_INSIGHT_COLLECTOR_KEY` 为已安装采集器使用的本机上报凭据。运行 `node --import tsx apps/client/cli/relay-observation.ts`，将采集器目标主机指向 `http://127.0.0.1:4319`。可用 `OBSERVATION_RELAY_PORT` 更换端口。转发只处理受支持的上报请求，采集器沿用自己的重试和本地缓存。采集器安装包仍由部署方发布。

迁移验收期间，旧框架快照仍可经 `/v1/projects/{projectId}/observation/ingest/upload` 提交，并用返回的 `upload_id` 查询。Claude 的旧 Hook 可以把本机转发器设为上报地址。转发器会封装上下文为 OTLP Logs，平台将它关联到同一上报者的原生 Trace 或已有会话快照。

Codex 采集器在发送 OTLP 前按 Trace ID 和 Span ID 合并同一批次内重复记录。生命周期事件优先保留完成状态，普通节点保留最后一次更新。平台对第三方在同一批中发送的冲突 Span 仍执行原有校验。

Claude Code 按原生日志记录还原模型、工具和子 Agent 耗时，依据提示、委派标识与 Agent 来源关联子 Agent。缺少明确归属的事件留在主 Agent 下。CodeAgent 在同一运行内配对模型及工具的请求和结果，按已上报的父运行或委派标识恢复子 Agent。DeepSeek Harness 用原生父会话 ID 连接同一项目、同一上报者的父子 Trace。

LlamaIndex 流式调用的 Token 由更新后的采集器在模型流结束时采集。发布时将 `extensions/observation/agent-runtimes/llamaindex/` 下的 `agent_insight_llamaindex/` 目录打包为 `agent-insight-llamaindex.zip`，排除 `__pycache__` 和 `*.pyc`，登记为现有的 `llamaindex-collector` 下载资产。已安装的客户端更新采集器后重新执行任务，即可采集旧版本未采到的 Token。

在链路追踪页，可搜索输入、输出和 Trace ID。用列表上方的快捷选项筛选 Agent 归属、状态、可靠性异常、时间、框架、产品来源、标签和范围。点击搜索栏后可先选字段，再设置操作符和值。也可在左侧过滤器中展开字段并添加条件。产品来源使用客户端上报的产品标签，OTLP 是采集协议。管理员可按上报用户筛选，列表默认显示「用户」列。自定义时间按浏览器时区输入，精确到秒，可只填写一端，已填写的起止时刻均计入查询。点击执行记录行或右侧「详情」可打开 Trace。「评测」先按本行的执行编号查找轨迹实验用例。确认用例归属后打开报告，找不到时回到该次主执行或子执行的 Trace 详情。清单底部可按页码跳转，并切换每页 20、50 或 100 条。浏览器重新加载或从详情返回时会保留分页与筛选。从详情返回时还会恢复已勾选的记录和左侧过滤器的展开状态。翻页或调整筛选可以继续累积勾选，点击「清空选择」可重选。列表在页面可见时自动刷新。详情页左侧显示链路树和时间轴。主 Agent 及其下一层 Agent 的事件分支默认展开。模型行优先显示已上报的回答、思考或工具调用摘要。右侧按节点显示已采集的内容。Tool、Skill 和普通 Span 可查看输入、输出及已上报的错误信息。Task 关联了子 Agent 时，可查看派生指令和子 Agent 摘要，并在当前树中定位或打开子 Trace。Agent 详情可按类型筛选时间线事件，查看 Skill、System Prompt 和 Hook 上下文。LLM 节点展示模型参数、用量和调用次序。展开 Assistant 消息可查看已采集的回答、思考内容或工具调用。按上报的消息顺序展示工具调用和回答，已记录的时间可用于补充先后关系。长消息默认预览前 8,000 个字符，工具或普通 Span 的输入输出默认预览前 20,000 个字符。可打开「查看全部」或复制已归档的完整正文。OpenCode 更新上传程序后，新上报会保留采集到的思考内容和模型结束原因。只有上报包含有效的思考起止时间时，页面才会显示思考用时。若 OpenCode 只提供输入文本，页面会在同一 Agent 的执行链路内还原可验证的系统提示与前一步已完成工具调用，并标注上下文来源。仪表盘的「Agent 可靠性」中点击「查看」可打开该 Agent 的详情抽屉，再按 Agent 查看 Trace。「列设置」可显示或隐藏列，拖动表头边缘可调整列宽，刷新后会恢复设置。侧栏编辑数值区间时会使用所填上下限替换该字段先前的条件。勾选记录后，点击列表上方「加入评测数据集」，也可从 Trace 详情打开。选择新建或追加的数据集，再设置字段映射。确认前可逐条在预览中编辑用例，映射后的输入、预期输出和轨迹使用预览中的值。保存后会显示写入数、跳过的重复用例数和数据集版本链接。用量统计默认关闭，通过 `AGENT_INSIGHT_USAGE_ENABLED=1` 启用后对管理员显示。

左侧过滤器中的「Skill」和「子 Agent 类型」支持多选，并显示各候选项的执行次数。计数来自当前账号可见的已索引执行，与当前列表页无关。

从 Trace 列表的「用户标签」列或主、子 Agent 的详情打开编辑。可按版本或业务分组勾选和移除标签，点击后立即保存。新建标签时可选类型和颜色。如果创建成功、绑定失败，再次提交会继续绑定刚创建的标签。顶部「用户标签」筛选匹配所有已选标签。

在链路追踪列表点击「导入 Trace」，可一次选取或拖入多个 Agent Insight 导出的 JSON 文件。进度表逐个显示状态。可按成功、失败或未导入筛选，查看失败原因，并重试可恢复的失败文件。「停止后续导入」或确认取消后，正在导入的文件会完成，队列中尚未开始的文件会停止。成功的文件从结果表在新标签页打开。新版接受旧版执行包和新版 Span 包，并在当前项目内为导入结果分配 Trace ID。用同一文件重试可返回原导入结果。浏览器单文件上限为 50 MB，同时受服务端 `OBSERVATION_MAX_BODY_BYTES` 限制，默认 32 MiB。

调用树的类型快捷项和筛选行可叠加多个类型，结果还须满足搜索、耗时和 Token 条件。「用户」仅匹配明确归档的用户消息。其他消息可在「消息」类型下查看。树会保留匹配节点的祖先。Chain 快捷项仅在 Trace 明确标记时出现。在宽调用树上可查看节点实际的本地开始时间，悬停可查看毫秒级起止时间。

Agent 概览的「清空筛选」将平台、时间范围、Agent 类型和归属设为不限，刷新后保留清空状态。点击单个筛选标签只移除该条件。Agent 概览的精确时间弹窗在确认后应用时间范围。可只填一端，也可用相同起止时间筛选同一时刻。点击遮罩、右上角关闭或按 Escape 会丢弃未确认的输入。从 Agent 卡片打开诊断时会保留归属与平台，打开链路追踪时也保留主 Agent 或子 Agent 的范围。仪表盘的 Agent 详情提供指标卡和调用量、P95 时延的双轴趋势，两种指标使用独立单位。可靠性页在同一筛选范围内显示异常总量、故障级别占比、处置结果及近期异常 Trace。未标注严重度的异常单独计入。

Agent 概览的 openJiuwen 筛选同时包含 `jiuwen`、`openjiuwen` 和 `jiuwenswarm`，保留每条记录的原始平台和 Agent 身份。选择「按平台」时，同一平台的卡片按 Agent 名称排序。个人 Agent 卡片可以打开删除确认。删除主 Agent 会删除其关联 Trace。删除子 Agent 会删除它在 Trace 中的执行分支。按 Escape、点击遮罩或取消可返回列表。

在 Agent 卡片点「评测版本」，从菜单选择要查看的版本和变更说明。点「新增版本」后填写变更说明及可选外部版本号。登记成功后回到历史弹窗，并选中刚登记的版本。

版本分析默认按 Token 比较有 Trace 的版本。点击表格行选中版本，切换到详情可查看该版本在当前 Agent、框架和时间范围内的 Trace。题目筛选只影响对比。导出文件包含当前筛选下的版本统计及对应 Trace。悬停或用方向键选中图表点，可看比较版本的 Trace 数，或单条 Trace 的输入、完成状态和各项实际指标。详情图中带 Trace 链接的点可用鼠标或 Enter 在新标签页打开；图上缺少某项指标时，仍可从下方可用的 Trace 链接进入。

在仪表盘的「性能」页，可在端到端时延直方图中查看 P50、P95 所在分桶。两项落入同一桶时合并标注。输入 Token 直方图按每条 Trace 已记录的输入总量分桶。慢 Trace 表的模型平均耗时以秒显示，缺值显示「—」，点击可打开对应的 Trace。

仪表盘的「工具」页显示调用量、成功率和平均耗时三条趋势，并按调用次数列出前 10 个工具。成功率的分母是全部工具调用，无调用的时间桶显示空值。平均耗时和分位数只使用有时长的调用，排行表同时显示耗时覆盖率。

仪表盘的系统趋势、模型、Agent、Skill 等明细表有数据时，在各表底部显示页码和总条数，并可切换每页 20、50 或 100 条。只有一页时，上一页和下一页按钮置灰。图表和汇总指标按所选时间范围计算。

在「版本管理」可修改版本标签或业务标签的名称和颜色。同类型标签不能重名。确认删除后，标签及其 Trace 绑定会被删除，Trace 本身仍可在链路追踪中打开。可用顶部页签往返查看版本分析和标签管理。

标签修改或删除成功后，列表会显示服务端已确认的结果。如果列表读取暂时失败，点击「重试加载标签」即可重新读取。

协作图中选中已关联的会话，可查看该会话的归档原文。会话位于共享 Trace 内时，原文按已记录的 Span 子树限定。选中关系事件可查看锚定的消息或工具 Span。未关联的会话只显示关联状态。

Goal Plus 专用观测页、安装选项和快照接口已下线。已有 Goal Plus 快照中的协作关系仍可在协作图中查阅。

客户端通过 `GET /v1/projects/{projectId}/observation/ingest/sync/manifest` 获取可访问的已上传 Skill 和当前激活版本，再从返回的 `downloadUrl` 获取固定版本的归档。设置 `OBSERVATION_OPENCODE_SKILL_DIRECTORY` 后，平台可将固定版本同步到受管 OpenCode 目录。

### 关闭 Mock 后验证平台配置

在隔离数据库上运行 `npm run observation:migrate`。保持全部 Mock 开关关闭，用项目令牌登录。可验证引导进度、设备登记、用量、模型配置和旧版故障模式目录的真实读写。

- 源码和镜像启动脚本在部署环境文件中生成缺失的 `PLATFORM_SETTINGS_ENCRYPTION_KEY`，升级时复用已有值。值是 32 字节随机密钥的标准 Base64 编码。共用事务数据库的多个实例须使用同一密钥，以读取已保存的模型密钥或自定义请求头。模型连接测试使用注册时填写的 HTTP 或 HTTPS 地址。内置服务可使用默认地址。
- 联合安装按所选框架组合。发布时运行 `node deploy/collectors/build-client-install.mjs <产物目录>`，在同一清单中登记安装脚本、采集器和插件包。构建完成后将平台指向新产物目录。构建需要仓库的 Node.js 依赖及 Python 3。Claude Code 使用原生 OTLP Logs 配置，Dify 在 Compose 部署目录运行脚本。安装页按实际分发文件显示可用系统，客户端自动使用 `default`。
- 客户端下载从 `PLATFORM_INSTALL_ARTIFACT_DIRECTORY` 读取实际发布文件。目录中的 `manifest.json` 版本为 1。`installers` 登记 `variant`、`platform`、`frameworks`、`path`，`assets` 登记 `key`、可选 `file` 和 `path`。路径相对发布目录。缺失产物返回明确的错误码。
- 文档接口接收 UTF-8。使用 `PLATFORM_PDFTOTEXT_BINARY` 指定已安装的 PDF 文本提取程序绝对路径后，也可解析含文本的 PDF。
- 在设备列表中打开 RAS 配置，从右栏顶部的框架标签或「配置来源」中的状态卡切换平台。状态卡分别显示覆盖项数量和同步状态。桌面两栏独立滚动，「保存并通知同步」留在配置栏底部。窄屏按设备列表、配置区的顺序显示。保存并通知后，平台向已连接的设备推送配置。未确认的快照在 10 分钟内可以补发，过期后可重新发起同步。设备写入本地后显示「已发布」，RAS 加载并回报后显示「已生效」。
- 在已登记设备上配置 `DEVICE_CLIENT_URL`、`DEVICE_CLIENT_ID`、`DEVICE_CLIENT_TOKEN`、`DEVICE_CLIENT_STATE_DIRECTORY` 和 `DEVICE_RAS_CONFIG_DIRECTORY`，运行 `node --import tsx apps/client/cli/execute-evaluations.ts`。每台设备使用自己的配置目录。客户端校验快照的设备身份、版本及校验和，原子写入对应的 `<platform>.json`，通过同一 WebSocket 回报写入和加载状态。只同步 RAS 配置的设备也可使用这一入口。

### 运行实验与评分

在「基础配置」选择「无变量 · 单组」或「LLM 对比」。单组实验在「Trace 来源」选择已有 Trace 或执行 Agent 生成 Trace。选取已有 Trace 时可开启监听模式。监听需要指定 Agent，可以从零条 Trace 启动，也可选取历史 Trace 作为初始样本。监听开启后的已完成 Trace 会自动加入。实验列表在执行状态旁单独显示「监听中」，并定期刷新仍在监听的当前页。可在实验详情停止监听。LLM 对比需要为同一 Agent 指定两个不同模型，系统按输入和可比性配对。可在基础配置选择评测集，为同输入提供参考答案。报告展示 A、B 组均分及已配对、未配对和不可比记录。

在隔离测试库执行 `npm run observation:migrate`，启动平台后进入「实验」。创建实验时选择已注册的评估器。执行 Agent 后评分需选择已发布的评测集版本，直接对已有 Trace 评分时可以选择「不选择评测集」。向导的 Agent 候选来自已上报 Trace 的主 Agent 和在线设备提供的执行目标。选择历史 Agent 可筛选已有 Trace，生成 Trace 需要对应的执行目标。最后一步可按来源筛选和搜索评估器。用例详情并排展示任务输入、参考答案和采集到的实际输出。绑定评测集时，为至少一个用例指定含输出的 Trace Span。无评测集时直接勾选 Trace，平台固定 Trace 的输入和最终输出，参考答案可单独填入。评分读取固定 Span 的 `output`，也可读取 assistant 或 tool Span 的 `content`。启动后可在报告查看运行状态和每个用例的评分。

生成 Trace 时，在「数据集 Case」点选用例行，也可使用「全选」和「取消全选」。至少选中一条才能进入「预期答案」，该页只展示所选用例的参考答案。返回「Trace 来源」会保留选择。可靠性用例会显示故障大类、小类和注入方式中已记录的项目。执行型实验的 REST 和 Core 请求可通过 `plan.caseIds` 指定该版本中 1 至 100 个用例。省略时执行该版本中的全部用例。对已有 Trace 评分时，可以在「预期答案」逐条标注，也可从其他评测集导入。最后一步显示证据覆盖情况和评估器的可用性。

普通实验完成一个用例后保存结果并更新报告进度。执行实例中断后，其他实例在领取有效期届满后接管，从第一个尚未保存结果的用例继续。已保存的结果可在取消或失败后查看。

预置评估器按版本在 `extensions/evaluation/evaluators/registry.json` 注册。对已有 Trace 或能产出 Trace 的设备评分时，轨迹评估器通过评测接口读取固定版本的证据。只返回文本的服务端执行目标使用结果评估器。模型评估器使用实验创建者配置的模型，未配置时使用部署提供的评测模型。逐轮规则、Skill 触发和故障检测根据实际证据评分，缺少所需证据时不计分。

在「评估器」点击「创建并发布」会直接发布自定义 LLM 评估器 v1。普通实验进入「评估器与执行」或切回该标签页时会更新可选列表，并保留已选配置。实验保存所选版本和关联 Skill 的文件快照。评分模型可读取附件、请求运行 Skill 的 `scripts/` 下的 Python、Shell 或 JavaScript 脚本，并可输出逐评分点的得分和理由。脚本通过标准输入接收用例 JSON，运行在禁网的 Docker 容器内。Skill 目录只读，脚本环境不包含模型凭据。自定义评估器复用[评分沙箱内的 OpenCode](deploy.md#运行自定义评估器的-skill-脚本)，无需额外部署脚本执行服务。

普通实验的模型评估器默认单次限时 300 秒，可重试的失败最多重试 2 次。可按评估器覆盖超时、重试次数和适用的文本匹配参数。这些设置随实验保存，并用于逐项重评和追加用例。评估器重试后仍失败时，报告记录该项失败原因，用例继续运行其他评估器。预置评估器、自定义评估器（含 Skill 工具交互）、结果重评和工作台静态质量评测直连 OpenAI 兼容模型时，默认采用模型提供方的输出上限，自定义模型和任务都指定上限时取较小值。Anthropic 请求未指定上限时使用 16384 Token，RAS 评估器沿用平台原有上限。模型因达到输出上限而停止时，报告将其与 JSON 校验失败区分。

在「评估器」的预置目录打开详情，可在同一弹窗中切换已登记版本。前置条件随所选版本的必需输入更新。目录中有说明的评估器会展示适用场景、运行方式和输出说明。

「监听模式」选择 Agent、轨迹质量或任务完成度评估器，并可选取已有 Trace 作为初始用例。启动后，系统自动评分当前账号在启动后由所选主 Agent 成功完成的新 Trace，报告以百分制显示得分。每个监听实验最多加入 100 个用例。停止监听后保留已保存的结果。对某项结果重评时沿用该用例固定的 Trace 快照。

执行后评分默认使用 API 内置的 OpenCode v2，按任务所属账号读取激活的模型注册配置。每条平台用例在独立进程中执行，以用例输入作为提示，禁用工具。指定设备执行时使用设备本地的 Agent。固定运行时覆盖方式见 [配置参考](../../reference/platform/configuration.md)。

`node --test test/ST/evaluation/experiment-multi-instance.test.mjs` 运行已有 Trace 评分的双实例验收。将 `EXPERIMENT_TEST_OPENCODE_BINARY` 指向实际 OpenCode v2 可执行文件，可在同一验收中运行执行后评分。测试为 CLI 启动本地确定性模型响应服务。现有实验的 REST 操作、输入、状态和结果见[评测 REST 契约](../../../../apps/server/rest-interfaces/evaluation/evaluation.openapi.json)。

普通实验的用例列表支持每页 10、20、50 或 100 条。通过列表打开用例后，返回时恢复原页大小和已有翻页位置。质量监控可通过分区导航查看总评、维度、问题、趋势、过程和执行。展开趋势后选择时间点，可查看该时段的执行记录。

LLM 对比报告的「配对详情」可并排查看两条 Trace 已归档的输出、结果分、轨迹分和总分。缺少对照 Trace 或尚无对应评测用例时，该侧会显示具体状态。单次执行评分页随关联重评更新状态与评分明细，已归档的零分照常显示。

编辑普通或轨迹评测集用例时，可开启逐轮配置，弹窗会加宽以便编辑。关闭后保留首轮用户输入和末轮参考输出。对于历史高级规则，可以先查看原约束，再选择「改用简化规则」。原「必须包含」文本会成为该轮预期输出，保留工具要求、禁止工具和预期 Skill。选择「保存草稿」记录本次修改，再发布新版本。此前发布的版本仍可按原版本读取。

新增字段时，可用工具和可用 Skill 的名称会识别为固定 JSON 字段 `available_tools` 和 `available_skills`。在用例中编辑可用工具时，可用目录编辑器填工具与参数。

### 从设备运行实验并归档 Trace

平台启动时设置 `EVALUATION_DEVICE_ID` 和 `EVALUATION_DEVICE_TOKEN`。设备令牌与项目登录令牌分别配置。多实例使用同一设备绑定，共用事务库、ClickHouse 和产物存储。运行 `npm run observation:migrate` 确认已建立实验和设备命令表。

在设备上设置以下配置，再从仓库根目录执行 `node --import tsx apps/client/cli/execute-evaluations.ts`。客户端使用项目已声明的 Node.js `ws` 依赖。常驻进程以设备 Bearer 建立双向 WebSocket，收到包含完整输入的命令后持久化，通过同一连接确认收件和回传结果。重连时重新声明就绪，平台补投未确认命令。

注册设备的心跳、能力清单、RAS 配置和事件，以及普通实验、故障试验和 Benchmark 命令共用该连接。首次设备注册、OTLP 遥测和 Benchmark 产物文件上传使用 HTTP。管理页面通过 REST 保存和读取设备设置。客户端启动时检测本机 Agent，并上报平台和模型。需要覆盖自动检测时，可将 `DEVICE_CLIENT_PLATFORM_INVENTORY` 指向 JSON 文件，例如 `[{"id":"opencode","models":["provider/model"]}]`。

升级服务端前，先更新仍通过 HTTP 确认命令、回传结果或上报能力的设备。常驻客户端通过 WebSocket 发送 `ACK`、`RESULT` 和 `device.capabilities`。故障试验使用 `fault.execute`，停止命令通过 `CANCEL` 下发。独立 RAS 同步仍可通过 HTTP 发送心跳、读取配置快照和确认加载。旧 Claude Hook 可通过本机转发器将上下文转换为 OTLP Logs，平台只通过 OTLP Logs 接收该补充事件。

普通评测与 Benchmark 使用同一套 Agent 身份。客户端上报 Harness、实际 Agent ID 和可用模型，并定期重新探测。OpenCode 从本机目录读取可用的主 Agent，JiuwenSwarm 企业版沿用企业目录的稳定 ID。创建实验固定设备、Agent 和模型。同配置重跑与用例重试沿用该配置。旧实验只保存了 OpenCode 默认入口或企业版通用入口时，若升级后无法定位原 Agent，可通过「复用评测配置」重新选择。

设备地址经过反向代理或入口网关时，请为 `/v1/projects/{projectId}/clients/{clientId}/commands` 转发 `Upgrade: websocket` 和 `Connection: upgrade`，并允许连接跨越 30 秒心跳间隔。普通 HTTP 可达时仍需单独检查 WebSocket 握手是否返回 `101`。设备到非本机地址使用 HTTPS/WSS。

| 设备环境变量 | 内容 |
| --- | --- |
| `DEVICE_CLIENT_URL` | 平台 HTTPS 地址。仅本机验证支持 loopback HTTP。 |
| `DEVICE_CLIENT_PROJECT_ID`、`DEVICE_CLIENT_ID`、`DEVICE_CLIENT_TOKEN` | 项目编号和该设备的编号、专用令牌。 |
| `DEVICE_CLIENT_STATE_DIRECTORY` | 设备独占的持久目录，权限为 `0700`。设备重启后使用同一目录。客户端通过 macOS 的 `lockf` 或 Linux 的 `flock` 锁定目录。 |
| `DEVICE_OPENCODE_BINARY` | 本机 OpenCode v2 的绝对路径。设备须安装与平台版本匹配的 OpenCode 采集器。 |
| `DEVICE_OPENCODE_WORKING_DIRECTORY` | 设备进程基础目录的绝对路径。Harbor 为每次作答创建独立工作目录。 |
| `DEVICE_OPENCODE_CONFIG`、`DEVICE_OPENCODE_MODEL`、`DEVICE_OPENCODE_AGENT` | 可选的配置文件绝对路径、`提供方/模型` 和 Agent 名称。实验选定的 Agent 和模型优先。固定设备和通用 OpenCode 入口优先采用配置的 Agent，缺省使用 `build`。 |

页面创建实验，选择「执行后评分」和「设备 OpenCode」，保存并启动。设备持久保存命令后确认收件，通过 [Harbor v5](harbor-benchmark.md#客户端本机作答) 在本机启动 OpenCode。设备通过同一任务回执提交源 Trial 和采集到的 OTLP Trace，服务端在安全沙箱内评分。结果中的「查看 Trace」打开同一次执行中的主 Agent、子 Agent、模型或工具节点以及用例输出。设备会记录已经开始的命令。设备进程中断且没有保存结果时，回传中断状态，避免自动重复调用工具。平台取消实验时会停止平台侧评分，并通知在线设备停止对应任务。没有评分时，可用报告里的错误码与定位编号查询日志。[设备 REST 契约](../../../../apps/server/rest-interfaces/foundation/device-protocol/device-execution.openapi.json)

设置 `EXPERIMENT_TEST_OPENCODE_BINARY` 后，运行 `node --import tsx --test test/ST/evaluation/experiment-multi-instance.test.mjs`。测试使用两个平台实例、共用事务库和分析库，核对 A 实例入队、B 实例完整推送、断线补发、旧尝试确认拒绝及重复指令去重。注册设备的实际 OpenCode 用例通过验证代理执行，代理拒绝普通领取 GET，并重放已完成的 WebSocket 指令。测试核对同一次执行的父子 Span 和评分，模型响应由本地测试服务提供。

### 使用真实 Benchmark 设备与评分

执行 `npm run observation:migrate`。平台实例共用 PostgreSQL、ClickHouse 和产物目录，并使用相同的签发密钥和回调地址。通过 HTTPS 或本机环回地址连接评分进程。

| 进程 | 配置与操作 |
| --- | --- |
| 平台 | 设置 `EVALUATION_BENCHMARK_MANIFEST` 指向目录 JSON，包含评测集 ID、名称、版本、执行和评分适配器、必需产物名和用例。产物使用 `answer.txt` 之类的纯文件名。每个用例单独保存 `executionPayload` 与 `evaluationPayload`。配置 `EVALUATION_BENCHMARK_SIGNING_KEY`、`EVALUATION_BENCHMARK_EVALUATOR_URL`、`BENCHMARK_EVALUATOR_ADMISSION_TOKEN`、`BENCHMARK_PLATFORM_URL`。 |
| 登记设备 | 运行 `node --import tsx apps/client/cli/execute-evaluations.ts`。沿用设备编号、专用令牌和 `DEVICE_CLIENT_*` 配置，另设 `DEVICE_BENCHMARK_RUNNER` 为执行程序绝对路径。程序读 stdin 中的用例 JSON，在独立工作目录写文件，向 stdout 返回产物名和媒体类型。需要本地配置时设置 `DEVICE_BENCHMARK_RUNNER_CONFIG`。 |
| 评分 | 运行 `node --import tsx apps/server/src/bootstrap/benchmark-evaluator.ts`。设置相同的 `BENCHMARK_EVALUATOR_ADMISSION_TOKEN` 与 `BENCHMARK_PLATFORM_URL`，以及 `BENCHMARK_EVALUATOR_KEY`、`BENCHMARK_EVALUATOR_BINARY`、`BENCHMARK_EVALUATOR_STATE_DIRECTORY` 和监听端口。每个评分进程使用权限为 `0700` 的独占目录。评分程序读取第一个参数指定的 JSON 和其中的本地产物路径，向 stdout 输出实际计算的 `score`、`verdict` 与 `summary`。 |

设备登记并连接后，在新建实验中选择对应 Benchmark 数据集和在线设备。平台持久化用例，再通过 WebSocket 推送完整任务。设备在同一连接确认收件、报告进度和提交结果。产物文件通过 HTTP 上传，结果携带平台返回的产物引用。平台核对引用归属后，评分端校验字节和摘要，再运行评分程序。报告可查看状态、得分、失败原因及产物。设备一次处理一项用例。平台取消后拒绝迟到回传，运行中的外部程序由设备本地超时和运行器处理。

登记设备使用 `POST /v1/projects/{projectId}/artifacts` 上传原始文件字节。凭据限定到单次 Benchmark 运行，上传响应丢失后可重传同一文件并取得原回执。外部评分器也可以通过同一入口上传评分证据，使用评分运行专用凭据。此前的 multipart 端点仍供已有调用方使用。 [产物上传 REST 契约](../../../../apps/server/rest-interfaces/foundation/storage/artifact-upload.openapi.json)

正式验收需为目标 Benchmark 装配它的官方数据、镜像、设备运行器、Agent 和模型、评分程序及回调网络。隔离系统测试使用两个平台实例、登记设备进程和评分进程，以真实文件计算 0 分与 100 分。运行 `node --import tsx --test test/ST/evaluation/benchmark-native.test.mjs`。可从报告预览静态 HTML 或下载原文件。从子用例发起诊断时，报告记录已选评分与相关产物，存在 Trace 时附上其固定版本。

### 运行真实轨迹评测

独立轨迹评测选择已索引 Trace，实验式轨迹评测将 Trace 与指定评测集版本的用例配对。两者使用账号当前模型或平台配置的 OpenCode，内置轨迹质量和任务完成度评估器从模型响应读取评分与证据。系统保存所选 Trace 版本及评测输入，模型未配置或返回无效时记录错误码。复验使用 `test/ST/evaluation/experiment-multi-instance.test.mjs` 中的本机模型协议端点。已发布的自定义 LLM 轨迹评估器可用于两种轨迹评测。批次保存所选版本、提示词和关联 Skill 的说明文件，追加时沿用该版本。关联说明作为评分资料提交给模型。真实项目模型和评分质量在部署环境验证。

打开批次后，展开「分析结果」查看总评分、结果均分、轨迹均分、通过率和评测进度。已完成且同时保存结果分和轨迹分的用例计入汇总，真实零分计入。通过门槛为两项得分平均至少 60 分。页面只加载部分结果时，会显示已加载条数。从指定 Skill 的实验式轨迹评测新建批次时，默认勾选任务完成度和轨迹质量。批次完成评分后，已归档的主执行和子执行分别进行流程对齐，可从结果详情查看。子执行的 Trace 链接直接定位到对应节点。

自动对齐完成后，已打开的用例详情会更新。某次执行对齐失败时，错误显示在对应记录下方，可从该记录手动发起对齐。在同一页面切换批次时，已经开始的对齐继续运行。

配置模型后，流程对齐会解析本次执行记录中的 Skill 版本，将 Trace 步骤标为匹配、部分匹配、非预期或过渡操作，并从已核验的匹配记录计算覆盖率。用例中的「归因证据」保存偏差是否适合通过修改 Skill 解决，以及相应理由和建议。如果 Trace 只读取了部分记录，未读取的步骤不计为缺失。未配置模型时，结果按步骤标题比对。归因暂不可用时，已完成的对齐仍可查看。

「对齐结果」沿已归档的父子 Span 展示子 Agent 委派。主流程对每次委派计一个步骤，子 Agent 内部动作仍保留各自的 Span 标识。并行发生的主流程动作仍按主流程评估。若子 Agent 记录了可核验的 Skill 版本，可从它自己的执行记录查看独立的流程对齐。

从指定 Skill 打开实验式轨迹评测时，可在「评测任务」中选择历史批次，或点击「新建评测任务」创建空批次。页面按账号、Skill 和版本记住所选任务，并更新链接。任务详情可在新标签页打开。发起评测时，样本会追加到当前所选任务，沿用它的评估器。

在「配置」展开「数据集」和「评估器」可多选。切换评测集列表分页时保留之前的选择。页面按账号、Skill 和版本记住这两组选项。发起已有 Trace 的评测时，按 Trace 输入匹配所选版本的用例，读取预期输出和参考轨迹。评估器选项用于新建评测任务，追加评测沿用任务的评估器。

在「评测执行」标题查看已评测数量、平均评分及进行中、部分评测和失败的数量。包含运行中或失败记录的批次会自动展开。也可手动折叠，后台刷新会保留选择。点击「用例」可展开评分证据和流程对齐，「执行 Trace」与「评测结果」各自打开详情。用例和两种 Trace 列可以调整宽度。历史结果保存过评估器会话编号时，「评估 Trace」可打开相应会话。双维评测只得到一项有效分数时，会保留该分数并显示「部分评测」。点击「重试」可在原批次和用例上按已有 Trace 与参考答案恢复双维评分。两项均已完成的用例点击「重试」会提示已完成。


批量评测可执行固定版本评测集的选定用例，或直接评分已有 Trace。选择自动评分会在执行后打分。手动评分和仅重评会使用已保存的输出。普通实验的设备选择能列出当前用户登记、在线且具备执行能力的 OpenCode 设备，可选择设备声明的模型。

JiuwenSwarm 企业 Agent 的历史 Trace 通过企业目录中的稳定 Agent ID 或可唯一匹配的上报名称查找。专用于单个企业 Agent 的 OTLP Worker 应在 Resource 或主 Span 中上报 `gen_ai.agent.id`，其值使用客户端目录公布的 `jiuwen-ee-…`，并在 `gen_ai.agent.name` 保留业务名称。一个 Worker 服务多个 Agent 时，在每次执行的主 Span 上报对应身份。新版客户端下发的企业普通实验还会在请求 ID 中携带所选目录标识。平台按会话和完整请求 ID 匹配已完成的主 Agent 请求，即使其上方还有会话根。追加和补扫用例时，平台优先核对同一 Trace 版本的索引身份，包括设备下发时绑定的企业 Agent ID。历史报文仅含通用名称 `jiuwenswarm` 且没有绑定记录时，无法确定企业 Agent 归属。创建评测和追加 Case 使用同一 Agent 范围。设备离线后仍可使用该账号已保存的目录查询历史 Trace，新任务只能选在线设备。

### 运行工作台内嵌评测和 Agent 调试

工作台的 Skill A/B 实验可选择已保存的评测集用例，或用已有 Trace 的输入重新运行。各组使用固定的 Skill 文件和已配置的 OpenCode，报告并排显示结果，可单独重新运行某组用例。

可在工作台右栏顶部选择 Skill 和版本。切换 Skill 时默认查看其激活版本。切换同一个 Skill 的版本时保留右栏当前页，加载所选版本的数据。也可从「选择资产」打开目录。选定版本后可直接查看详情、评测、实验和优化记录。左栏保留原会话及绑定版本。在实验页选择触发分析、用例分析或 A/B 测试，再依次完成实验设计、Trace 来源、预期答案、评估器与执行。

「实验记录」显示当前 Skill 版本的实验。点击某行的「同配置实验」会启动新运行并在右栏打开报告。启动失败时，该行显示错误并提供重试。点击「复用同配置」可先查看和修改原配置，再提交新实验。

创建并启动实验，或从实验记录打开一次运行时，可在右栏查看进度、评分与逐个用例。用例详情可返回原报告，报告可返回当前 Skill 版本的实验记录。独立实验页也可从全站的「实验」入口打开。

工作台报告按已处理用例显示实验进度，Skill A/B 可分别查看两侧的处理进度。已有 Trace 的用例评测会显示 Trace 就绪数。触发评测结束后，报告按有明确预期和实际判定的用例计算触发准确率，并分别显示误选和漏选次数。报告同时显示有效判定用例数与用例总数。

「历史会话」在左侧会话栏打开。可点击左栏遮罩或按 Escape 关闭。拖动分栏手柄，或聚焦后按方向键，可调整会话栏宽度，浏览器会保存所选宽度。

重新打开有已保存对话的会话时，左栏自动显示对话。同时保存了生成和优化对话时，优先打开优化。可返回会话设置再切换，右侧仍显示该会话选择的 Skill 版本和文件。

执行 `npm run observation:migrate`。平台实例共用 PostgreSQL、ClickHouse 和产物目录，关闭 `EVALUATION_WORKBENCH_MOCK`、`OPTIMIZATION_WORKSPACE_MOCK`、`DIAGNOSIS_MOCK` 及 `DIAGNOSIS_DEBUG_WORKBENCH_MOCK`。

1. 在工作台选择正式版本或打开未发布草稿，进入「Skill 评估」并点击「开始评估」。规则检查覆盖元数据、指令长度和文件安全。在「模型注册」启用模型后，平台还会评估目的适配性、结构规范性、指令适配性、内容一致性、工程健壮性和安全风险性，每项满分 5 分。模型读取 Skill 文件前会遮盖规则识别的凭据。没有启用模型时，报告显示「仅规则检查」，并保留两项百分制结果。模型调用失败时可查看错误编号并重新评估。
   展开问题可查看证据、原因和建议。发现阻断项后可发起 AI 修复，由账号当前模型或服务端配置的 OpenCode 生成候选。修复记录保存原快照、阻断项和候选文件，刷新后可重新打开。

2. 选择「重新检查静态质量」。规则评估产生的候选复用原静态规则，六维评估产生的候选还会用同一个模型配置复查。模型配置变更后请重新评估并生成候选。复测通过的候选可发布到已有 Skill 的待外部验证版本，实际验证通过后可单独激活。
3. 创建用例评测时，可选择已有 Trace 并运行已注册评估器。账号激活模型后，也可用内置 OpenCode 按固定 Skill 快照运行用例。勾选 Watch Mode 后，工作台归入当前账号的新 Trace，要求 Skill 名称、版本和用例输入匹配。停止后保留已取得的结果。
4. 在 Trace 或诊断工作区发起 Agent 调试。报告保存实际 Span 及 RAS 证据，可跨实例读取和导入诊断。没有配置模型时可读取规则报告。模型诊断和 Skill 分析需要可用的模型配置与证据。调试工作台执行使用内置 OpenCode 和激活的模型。OpenCode 返回的 Session ID 显示在单次调试结果、A/B 结果及对比历史中。

隔离验收覆盖双实例修复、候选通过或失败、幂等发布、Watch Mode、报告与产物读取及调试取消。正式部署还需验证项目模型的修复质量、候选在实际 Agent 上的行为、目标运行时和采集端的 Skill 版本标记，以及多实例共享的产物路径。

### Skill 和 Trace 诊断的真实服务

轨迹画像和调用树按实际模型 Span 统计调用次数。系统提示词、独立工具执行、模型附带的推理片段和会话摘要不额外计次。旧报告保留运行时的证据，可用「重新分析」生成新报告。

Skill 管理中心抽屉的「运行记录」默认读取所选版本最近 200 条调用。可切换全部版本，按状态和 Agent 筛选，复制 Trace ID，或展开某条记录查看执行证据。页签角标显示当前版本范围的运行总数。四项统计按已加载记录计算，加载更多后更新。

在 Skill 管理中心点开卡片后，可在同页抽屉切换概览、内容、版本和运行记录。关闭抽屉返回当前搜索及筛选。上传成功后留在目录。可在抽屉顶部切换版本。 运行记录默认显示所选版本，可切到全部版本。状态、Agent 筛选和统计基于已加载的记录。页面标明已显示条数，点击「加载更多」查看后续记录。在概览选择「查看内容」，按目录打开文件，查看原始文本、路径和字节数，或下载当前版本 ZIP。概览按所选版本展示静态分析状态，优化入口打开该版本的优化页。在 Skill 工作台内选择「Skill 评估」，可评估当前工作版本。要查看文件的逐行新增和删除，从「版本」页进入「对比差异」，勾选两个版本后点击「开始对比」。激活中的版本不会显示删除入口。

版本对比按旧版和新版显示各自的发布时间、变更说明和文件路径增删。默认查看 `SKILL.md`，也可从文件变更清单或文件选择器查看其他文件的逐行差异。

「版本」列表在有近期调用时显示该版本的近七天调用次数。概览、版本列表和版本对比使用同一批统计。调用按当前账号可见且已归档到对应版本的 Trace 计数。

抽屉「概览」的生命周期和三张卡随所选版本更新。「生成」显示文件数并可进入内容页。「分析」显示静态分析结果和近七天调用数。「优化」显示更新版本或当前版本的静态问题。「预期执行流程」默认折叠，可以展开已保存的流程，重新解析或直接查看 `SKILL.md`。

配置模型后，解析会读取所选版本的 `SKILL.md` 正文并提取步骤、条件分支、可选步骤和循环。点击「重新解析」会重新提取当前版本。解析期间，各实例仍能读取上一次成功的流程。模型返回无效步骤或引用时，可查看错误并重试，原流程仍可展开。未配置模型时，解析使用 `SKILL.md` 中的编号步骤。

从「新建 Skill」进入本地上传，选择包含 `SKILL.md` 的完整文件夹后立即上传。页面显示文件数和请求错误，失败后可重新选择。企业同步可用时，完成批量同步后回到目录，在返回结果中可展开失败条目。同步请求失败时可在原面板重试。

在「新建 Skill」里选择「AI 生成」，点击「打开 Skill 生成器」。生成后可先预览文件，再用「保存并发布」将 Skill 加入管理中心。

目录工具栏显示当前账号可访问的 Skill 总数。搜索名称或描述后，卡片只显示匹配项，工具栏继续显示目录总数。通过卡片上传新版本时，选择与 Skill 同名且包含 `SKILL.md` 的目录。选错目录时，可在当前卡片重新选择。

- 关闭 `OPTIMIZATION_WORKSPACE_MOCK` 后，Skill 文件夹导入、版本和文件读取、ZIP 导出、版本验证和激活使用事务库。上传和保存新版本可用 `Idempotency-Key` 重试，原键和同一请求返回原版本。流程分析提取并保存 SKILL.md 中的有序步骤。运行记录根据调用者自己上报并已建索引的 Trace 中明确记录的 Skill 关联生成。有明确数字版本的运行可计入该版本的用量。召回判定、评测分数、企业同步和候选评估仍需相应流程提供数据。超过 2000 条 Trace 时需专用用量索引。
- 关闭 `DIAGNOSIS_WORKSPACE_MOCK` 后，从 Trace 页面发起的诊断读取调用者保存的快照，后台任务使用注册的分析器生成报告。默认分析器需要可用模型。执行级对话、Agent 调试和评测用例的其他种类证据各有自己的接入要求。普通实验用例也可预览保存的评分和 Trace 版本，再发起同类诊断。所选版本已变化或不可读取时，页面会显示错误码。
- 在实验用例的评分卡上勾选诊断依据。低于「达成」的已完成评测项默认勾选。「智能诊断」根据当前选择自动准备输入，可展开本次诊断快照，再点击「开始诊断」。诊断报告顶部可回到来源用例。在「输入来源」展开「查看评测证据」，可读本次保存的输入、输出、参考答案、评分和证据版本。在任务概况可查看等待时间、最近的阶段进展及最近一次成功读取的时间。评测证据、Trace 与报告等阶段各自显示后台保存的状态；有时间数据的阶段同时显示状态更新时间。临时读取失败时仍可查看已收到的进展，权限失效时清除当前报告。完成后仍可从用例的诊断历史读回这份快照。在报告底部可查看本次执行记录的 Skill 版本及其已核对的历史文件。只有历史版本与执行记录核对一致，且存在关联到该版本的诊断发现时，才可选择发现、填写约束并点击「生成 Skill 优化计划」。Skill Copilot 会打开已关联的工作台会话，显示执行版本、发现、证据和目标文件。点击「确认计划并生成候选」后，由平台配置的 OpenCode 在固定版本的副本中执行。左栏记录工具回执、实际文件变更和自验证，并依次展示分析优化依据、生成候选版本、执行质量校验和整理优化报告。右栏在「优化记录」中同时展示历史列表及所选草稿或候选报告，候选记录显示首次保存时间，选中后可查看摘要、静态质量和版本差异。第三步静态校验通过且存在可复测的来源实验时，自动用原实验配置复测，显示原版本与候选的得分。跳过复测时显示原因。复测通过后可点击「发布待验证」。可以刷新后继续查看，也可停止并重试。再次打开原诊断报告，点击顶部的「查看优化历史」。历史按会话更新时间显示，可打开本次诊断的 Copilot 会话及已保存的候选。

从诊断列表打开执行时，返回操作会恢复原时间范围、筛选与页码。执行详情直接显示 Agent 调试。启动智能诊断时独立提交 Skills 步骤核验。核验结果使用 Trace 记录的 Skill 版本，显示总结、逐步覆盖和有步骤证据的改进建议。已有核验结果可重新分析。若当前账号无法读取 Trace 中记录的 Skill 版本，可打开 Skill 管理中心检查对应资产，再单独重试核验。智能诊断继续运行。流程对齐从 Skill 用例分析进入。尚无调试任务时可查看四维诊断预览。选择「启动智能诊断」后，在原位置查看任务状态与报告。已完成的报告按实际返回的诊断维度展开证据，未返回独立结论的维度会单独列出。「关键诊断发现」默认展开首条诊断发现，其他发现可分别展开或收起。点击「证据」可查看原文和补充证据，点击节点链接可定位左侧 Trace。归档报告也支持逐条展开和证据定位。已完成的实验用例诊断可从报告重跑，提交前校验原评分和证据摘要。

OpenCode V2 的 Skill 步骤核验需要更新客户端采集器。将与平台中同名版本完全一致的 `SKILL.md` 安装到 OpenCode，并在文件头用 `version: 1` 这类正整数标明平台版本。OpenCode 成功通过原生 `skill` 工具加载后，采集器会校验加载内容。一个 Agent 执行内只加载同一个 Skill 版本且内容一致时，Trace 会将该版本关联到执行。步骤核验会核对实际加载文件与平台该版本的内容。若当前执行加载了多个版本或内容不匹配，仍可查看执行 Trace 和基础智能诊断。

诊断列表的筛选器在页面内展开，勾选标记显示当前选项。可用方向键移动、Enter 选择、Escape 关闭。时间菜单提供全部时间、7 天内、近 24 小时和 1 小时内。使用已有链接打开 3 小时或 30 天范围时，会显示并保留该选项，直到切换时间范围。

从 Skill 详情可以打开当前版本的优化或按名称查看执行历史。旧版通用 Skill 评测入口会打开 Skill 工作台。点「历史会话」并选择一条记录，读取成功后才切换会话。如果读取失败，可留在当前会话并在历史列表重试。在工作台选定 Skill 和版本后，可在「Skill 评估」中查看或运行评估。已有带 Skill 的评测报告，以及轨迹和灰度任务的直达链接仍可打开。历史按执行时间倒序显示，页头显示当前 Skill 的执行总数，翻页时保持这一口径。列表优先显示任务编号。历史入口带执行或任务编号时，会在当前 Skill 范围定位该记录。

从执行历史打开子 Agent 记录时，回放和完整链路入口定位到该记录的 Span。抽屉按本次执行的实际用量显示 Tokens、成本和准确率，指标及调测以该记录的任务 ID 定位。

### Skill 生成的部署与验收

关闭 `OPTIMIZATION_WORKSPACE_MOCK` 后，Skill 生成会话、设置、对话和文件跨实例保存。每次生成使用当前用户所选模型或生效的个人模型。仅当显式配置固定的外部 OpenCode 时，才可在没有个人模型时使用该运行时。个人模型使用注册时填写的服务地址和加密保存的凭据。通用和运维场景使用不同生成要求。可在生成指令里指定脚本或参考文件。生成完成后，`SKILL.md` 及本轮新增或更新的文件一起保存到工作区，可编辑、随 Skill 一起下载或发布。模型要求原样复制已上传的文件时，工作区保留原始字节。模型仅返回 Markdown 时，仍可更新 `SKILL.md`。在文件编辑区选中文字并点击「引用选中行」，即可把文件路径、行号和原文摘录加入下一条消息。支持 UTF-8 文本附件，提交给模型的附件摘录总长有上限。多实例部署应使用同一个共享产物存储读取附件。

在独立的「Skill 生成」页面，从顶栏「新建对话」或「历史对话」进入会话。历史菜单显示每次对话的最近更新时间，可以打开或删除指定对话。点击对话标题可改名。生成文件后自动打开预览，也可在顶栏关闭或重新打开。拖动分隔条可调整聊天区、文件列表和输入框的尺寸，设置保存在当前浏览器。

预览的「项目结构」按主文档、脚本和参考资料分组。可以同时打开多个文件，切换标签时保留各自的编辑内容。停止编辑约 800 毫秒后自动保存。关闭标签会先保存该文件。「保存并发布」会先保存打开文件的修改，再将会话里的 Skill 发布到库。写入失败时保留修改，可以点击「保存文件」重试。版本冲突时可先复制未存内容，再重新读取服务端的文件。顶部的「下载」可下载会话 ZIP。选中 Markdown 预览或源码里的文字后，点击「加入对话」。文件名和行号会作为标签插入输入框中上次的光标位置，可继续在前后输入文字。发送后的消息保留行内标签，引用原文可在标签上查看。

独立生成页使用和原版相同版本的 Monaco 进行源码编辑。Markdown 从文件栏进入「编辑」，脚本和 JSON 打开后直接进入编辑。选中源码后，可以从浮动按钮或编辑器的右键菜单选择「加入对话」。Monaco 资源未载入时，文本编辑区仍可编辑和保存。

在独立生成页，模型、场景和联网开关位于输入框上方。对话区变窄后，在「更多配置」中调整这些选项。点击输入框左侧的上传图标可添加 UTF-8 文本附件，每个文件最多 256 KiB，每个会话最多 32 个。已上传的附件显示在输入框上方。Enter 发送，Shift+Enter 换行。

从「Skill 工作台」打开生成对话时，上传参考资料、模型、场景和联网开关位于输入框下方，已上传文件位于输入框上方。点击右侧的发送图标后，消息立即显示在对话中。发送失败时，内容回到输入框，可重试。生成中可在同一工具栏停止。

生成成功后，文件自动同步到工作台当前会话的工作快照，回到会话版本即可在右栏查看。已经打开的独立资产可继续浏览。同步失败时，使用「同步生成文件」重试。

已绑定 Skill 时，左栏会话标题显示 Skill 名称和工作版本。未绑定时保留会话名称，版本显示为横线。

点击「选择资产」打开 Skill 管理中心。分类和来源即时筛选，点击「搜索」提交名称或描述。选定版本后在右栏浏览。版本读取或会话绑定失败时，弹窗保留当前选择，可以重试。

左栏的「Skill 评估」和「Skill 实验」可打开当前会话版本对应的右栏页面。空白会话可选择「生成一个 Skill」「上传已有 Skill」或「从 Skill 管理中心选择」。已发布的工作版本可点「Skill 优化」直接提交输入框里的定向诉求。留空时，工作台等待当前版本的静态问题归并完成，显示本轮执行项、冲突和待办，再执行可处理项。可以展开「优化计划」修改冲突项或待办项，再执行该计划。读取计划暂时失败时，可点「重试读取计划」。已经开始归并的计划会继续自动更新。如果没有可执行项，也可填写诉求后重试。未发布草稿可在静态评测中发起阻断项修复。

在工作台提交定向优化时，诉求移入对话区，输入框可继续编辑下一条。模型请求失败或停止时，若输入框为空，会恢复已提交的诉求。保存草稿及读取历史期间，当前回复仍在对话中。读取失败时可点「重新读取对话历史」。

草稿文件内容变化后，右栏会重新读取当前工作快照的静态评估。生成的草稿需要对当前快照评估通过后才能发布。

普通优化生成草稿后，在对话的「草稿历史」点击对应的「查看优化报告」，右栏会打开这份草稿及其基线文件的差异。可以在右栏切换同一会话的草稿、查看新增或删除文件。关闭报告会回到原草稿按钮。

在模型配置中保存 Tavily 凭据后，可为会话开启搜索。Tavily 仅接收当前请求的前 400 个字符用于搜索，附件和历史对话只作为模型输入。内置文本生成入口禁用工具授权和追问。停止操作跨实例共享，已取消的生成结果不能覆盖文件。发布同一内容返回同一版本。

在「联网搜索」配置页，右栏显示当前账号已保存的配置。已有凭据时，留空保存会沿用原值。选择「不启用」并保存会清除凭据，重新启用时需再次输入。页面提供 Tavily 定价、密钥获取和搜索最佳实践入口，检索结果在生成时作为参考资料。

### 独立 Skill 优化与 Trace 诊断对话

独立 Skill 优化会话绑定到打开时选中的版本。可查看静态检查问题、编辑优化计划，并通过已配置的模型生成草稿。等待计划或模型时，可以在发起请求的会话中点「停止优化」，补充诉求后重新提交。进入草稿保存后，等保存结束再执行下一次优化。采纳草稿在同一事务写入并激活新版本、清空会话草稿。会话消息和采纳结果可从另一实例读回。工作台的候选发布仍使用单独的外部验证流程。

计划项指定了目标文件时，模型必须在该文件的修改中引用对应计划项。采纳前会再次检查目标文件相对基线是否有变更。定向优化因输出截断而按文件分批时，无需修改的批次可以留空，所有批次都没有变更时不会生成草稿。

「Agent 调试诊断」任务概况显示状态、等待时间或诊断耗时。「最近真实进展」来自已记录的任务事件，「最近成功获取状态」显示页面上次读取的时间。展开「诊断进度」可逐条查看记录。模块卡按首条记录的到达顺序出现，展开可看检查范围和已返回的证据。模块收到新进展时，状态短暂高亮，卡片保留展开或收起状态。临时读取失败时保留已接收的过程，失去访问权限后清除。运行中超过一分钟没有新的模块事件时，卡片提示等待进展。报告返回后，模块卡的「相关执行记录」可以展开查看原步骤的输出、输入上下文和环境返回。选择节点链接可在同一条 Trace 中定位该步骤。运行中的「执行证据」和「阶段分析」也标示关联的 Trace 步骤。模型发现通过证据校验后即写入模块进展，归档前就可以点击对应步骤。

选择「重新调试」后，任务概况立即显示正在提交。服务确认后，页面显示本次任务的进度，并在完成时显示本次报告。

诊断会先检查已归档的 Trace。模块卡会显示已检查的步骤数和 Trace 记录的错误数。等待模型时，已保存的检查进度可以跨实例读取。诊断失败或取消后，任务仍保留这些已记录的证据。

从执行详情归档的 Trace 诊断会保留当次报告的模块证据、关键发现和步骤记录。打开归档页可查看这些内容，点击「定位到 Span」可定位同一 Trace 的节点。重新诊断源执行时，既有归档沿用原报告。

在「诊断分析」打开某次执行，左侧节点弹窗显示已采集的输入、输出和错误。可将节点加入对话引用，或从历史会话重新打开此前的回复。引用菜单中的时间是节点距本次执行开始的时间。草稿及已发送消息中的引用显示节点名称和类型，点击可展开并定位当前 Trace 树中的节点。问题提交后立即显示在对话区。等待回复时显示思考状态，收到的回复以 Markdown 显示，读回已保存的历史时保留当前消息。执行诊断以当前 Trace 或子 Agent 的 Span 为证据。选中的 Span 必须属于该执行。诊断对话使用账号模型或平台 OpenCode，保存答复后才发送完成事件。客户端沿用请求的幂等键，即可从另一实例读取同一次诊断回复。

从 Trace 树或节点弹窗引用后，焦点回到对话输入框，可以接着编辑当前草稿。点击待发送的引用卡片可展开树并定位引用节点。

诊断页顶部的「能力说明」列出可识别的故障模式。快捷提问、已发送的问题和流式答复在同一对话区域显示。向上滚动可以查看历史，继续阅读最新答复时会跟随输出。

在诊断报告展开某项发现的「证据」，可查看该次报告保存的补充结论、诊断事实、故障机制、故障链和补充建议。证据节点有 Span 定位时，点击可定位当前 Trace 树或打开对应 Trace。

打开「对话历史」即可看到最近 20 个历史会话的首条提问摘要、消息数和更新时间。点击记录加载完整消息。当前对话有消息后才进入列表。按 Escape 可关闭历史，焦点会回到历史按钮。

诊断列表的「主要异常」按筛选范围内有类型的故障事件计数。同一次执行中多次发生的同类型故障逐次计入。若只有 Trace 上报的明确故障类型，使用该类型。工具调用错误和未带明确类型的失败可从异常筛选及行摘要查看。

### 配置本地账号与真实评测

打开受保护页面或在浏览中检测到会话失效时，工作区自动进入登录页，登录成功后回到原链接。业务请求仅在返回 401 和 `AUTH_REQUIRED` 时触发这一行为。改密时输错当前密码、权限不足及网络故障各自显示对应提示。详见[登录和验证](deploy.md#登录和验证)。

独立账号部署在登录页直接填写用户名或邮箱和密码。首次使用激活密码登录后，按页面提示设置新密码。项目令牌部署的登录页显示令牌输入框。

独立账号用户可以在个人菜单中选择「修改密码」。普通改密需输入当前密码，首次使用激活密码时只需输入并确认新密码。提交失败时，表单内显示错误，已输入的内容留在当前页面供更正。

模型注册和联网搜索配置通过 `/v1/projects/{projectId}/platform/model-config` 读取和更新，连通性测试走同一路径下的 `/test`。现有模型配置继续以项目和账号为范围保存，评测、诊断和优化按各自的业务流程调用已配置的模型。

模型注册列表支持按配置名称、模型名称、服务地址和供应商显示名搜索，可与供应商分类同时使用。没有匹配结果时，可一键清除搜索和分类筛选。

在模型注册中选择供应商，查看其专用配置提示和模型建议。在表单中切换供应商时，会填入所选供应商提供的默认地址和模型。可逐行添加自定义请求头。在「高级设置」中选择接口协议及连接测试超时，新建配置默认 60 秒。自定义模型可以在此填写最大输出 Token 数，留空保存即可清除已设置的上限。编辑时，在供应商、服务地址和协议保持一致的情况下，凭据留空会沿用已保存的值。输入新的请求头会替换原有的请求头，编辑表单内在 Key 输入框显示固定掩码，并在请求头区显示已保存的数量。对应字段有配置时，可使用其复选框清除。修改连接参数时，填写新连接需要的凭据。

添加请求头时，表单会在当前各行中选一个未使用的默认名称，名称可编辑。服务地址填写 HTTP 或 HTTPS 的接口基础地址。如需认证，请在 API Key 或自定义请求头中填写。表单会在检测前校验地址中的账号、密码、查询参数和片段。

模型注册卡片分别显示 API Key 的固定掩码和已保存的自定义请求头数量。仅配置请求头时，Key 一栏显示「未设置」。模型连通性由独立连接测试确认。

如果连接测试通过后提示无法确认保存结果，点击「返回列表」查看服务器上的最新配置，再决定是否重试。

在模型注册页底部展开「内置默认单价」，可查阅随平台发布的参考单价。模型名称按前缀匹配，自定义单价优先。普通账号可查看单价，管理员可维护当前平台的自定义单价。保存时略过完全空白的新行，已填写价格的行需要模型名称。缺价提示按当前账号注册的模型生成。

「测试连接并保存」成功后，模型卡显示连接状态，右侧「健康检查」显示该模型的实际用时和测试上限。在「健康检查」选择「重新检查」可检测所有已注册模型。每项独立显示结果和检测详情，达到连接测试时限会显示「测试超时」。检查期间可取消。删除模型在确认弹窗中执行。

部署独立账号时启用 `PLATFORM_LOCAL_ACCOUNT=1`。通过 HTTP 直接访问服务器 IP 和 Web 端口时，`PLATFORM_PUBLIC_URL` 默认留空。使用域名、HTTPS 或反向代理时，将它设置为浏览器实际访问的源，协议、主机和端口需一致。每个实例使用相同的 `PLATFORM_LOCAL_ACCOUNT_ADMIN` 和共享数据库，通过 `PLATFORM_LOCAL_ACCOUNT_PASSWORD` 提供首次初始化密码。管理员可在账号管理列表上输入账号并按回车创建，也可打开「批量导入」，粘贴名单或读取 CSV。创建结果中的临时激活密码按需显示。单个新建或批量导入成功后，点击对应账号的「复制」，可将账号名和临时激活密码一并复制。选择需要重置密码或停用的账号后，在弹窗中确认。外部身份登录的部署配置见本页末尾。

从 Trace 生成评测集时，来源选项只统计成功结束且全部批次已完成索引的 Trace。生成用例还要求源 Trace 包含完整输入输出。生成失败时，选择「清理并返回配置」可清理未发布的评测集并带回本次填写的条件。手工导入的 Skill 分数可在后续框架上报的运行中读到。质量报告显示实际记录的运行指标和已保存的轨迹评分，缺少评分的执行保留为空。独立评测配置页及其管理接口已下线。Trace 重评和灰度任务仍可读取当前账号的历史配置及 Skill 生成的基准样本。设置 `EVALUATION_CONFIGURATION_MOCK=1` 时，这两类任务读取空的配置列表。

升级时，默认配置下的后台任务会继续处理旧版已受理的重解析请求，并在租约过期后接管未完成的请求。处理结果会同时写入任务和配置。使用 `EVALUATION_CONFIGURATION_MOCK=1` 时不启动该处理器。

通过 REST 或 Core 固定已有 Trace 时，仅依赖轨迹的评估器可对没有最终答案的执行评分。可靠性预置评估器可读取 OpenCode 中止会话的推理步骤及关联的 RAS 事件。结果类评估器仍需要所选 Span 有输出。

实验报告和用例详情按百分制显示和计算得分。机器分按评估器声明的量程换算，人工修正分优先参与统计。

普通实验已结束后，可以在结果详情重算有固定输出的单项评分，或按原执行器版本重跑用例。用原请求的幂等键重试可取回同一作业回执。执行结果没有已保存的原始输出时，用例重跑会重新执行 Agent。用例详情上方显示已有的失败原因、错误码及错误编号。已保存的失败用例在没有 Trace 时仍可查看。仅有实验级故障时，详情显示实验的错误编号。

### 优化候选和企业 Skill

候选会保存基础版本和草稿的内容。诊断优化完成后，可在 Copilot 对话中选择「保存为优化候选」，再点击「查看优化报告」。诊断报告中的「本次诊断的优化草案」也可以打开已保存的候选。在工作台的「优化记录」选择一条历史，查看它的优化摘要、基线和候选版本。任务排队或执行期间显示「复测中」，打开报告即可自动看到新结果。报告保留已完成的复测及两个版本的分数，刷新或发布后仍可查看。候选来自诊断时，选择「查看来源诊断与评测证据」回到当时的报告。在「版本差异」中选择已修改文件，切换「内联」或「并排」查看增删行。工作台切换视图时会保留当前可见的差异位置。仅评分复测要求 Trace 中有两份真实输出，每份都须标明 `evaluation.case.id`、与评测集一致的 `input` 和对应的 `skill.digest`。执行后评分使用同一评测集和评估器运行两个固定快照。通过复测后的发布会保存待外部验证版本。可从优化报告直接下载该版本的 ZIP。验证结束后，选择通过或失败并确认。通过后可单独激活。

模型生成优化草稿时，会补回遗漏的原有文件。对话和诊断来源的候选报告会显示已还原的文件、缺失的引用及高风险结构问题。诊断和实验来源的候选暂不提供一键行为复测。下载候选 ZIP 并在本地安装，重新运行原用例后，在「实验」中选择新 Trace 评分。手动评分不会更改候选的发布条件。

在优化记录中选择「发布待验证」，在确认弹窗查看当前激活版本、发布后状态和修改文件数。正式版本号在发布成功后显示。

企业同步使用 `ORG_SKILL_LIST_URL` 和带 `{id}` 的 `ORG_SKILL_DOWNLOAD_URL`，可选 `ORG_SKILL_TOKEN`。ZIP 下载的额外允许来源写入 `ORG_SKILL_ARCHIVE_ORIGINS`。平台从真实列表和版本 ZIP 建立 Skill，重复同步相同版本和内容时复用原版本。并发平台实例共享同步状态。

### 同步 Skill 与删除 Trace

将 `OBSERVATION_OPENCODE_SKILL_DIRECTORY` 指向绝对路径。副本用同一挂载并按项目和调用者隔离。同步在完整版本写入后原子切换指针。

删除执行前，服务核对所选 Trace 的所有上报身份。删除子 Agent 保留其他 Span。删除提交后，实时查询隐藏目标，后台清理 ClickHouse 投影。包含已删数据的原始回执停止下载，混合批次中保留 Trace 仍可单独导出。已固定的历史评测快照继续可用。

### 在设备客户端启用故障试验

将可靠性发布目录挂载到 `PLATFORM_FAULT_DISTRIBUTION_DIRECTORY`。平台从目录中的 `setup.sh` 提供安装文件，从 `skills/<场景>/SKILL.md` 提供场景说明。平台副本共用事务库。

在隔离的测试设备上沿用普通实验客户端的注册凭据和 `DEVICE_CLIENT_STATE_DIRECTORY`。跨主机访问使用 HTTPS。将运行器入口绝对路径填到 `FAULT_WORKER_RUNNER`。将 `FAULT_WORKER_INVENTORY` 指向设备的清单文件，按平台登记 `ready`、`agents` 和 `models`，列表项包含 `id` 和 `label`。设备通过 WebSocket 上报已启用的能力，每个账号可向已为该账号登记的设备下发故障试验。

在 `FAULT_WORKER_WORKSPACE_ROOT` 下为每个可选工作区创建一个子目录，留空时使用 `default`。页面只填写子目录名。将 `FAULT_WORKER_OUTPUT_DIRECTORY` 设为另一个独立目录。通过 `node --import tsx apps/client/cli/execute-evaluations.ts` 启动设备客户端，在可靠性页面确认对应设备在线，再按其清单选择 Agent 和模型。客户端通过同一连接接收普通实验和故障试验，并提交收件确认及执行结果。故障处理器在独立工作区启动运行器，只读取本次运行的结果文件。 自备运行器时，请按运行器实际支持的场景和平台配置清单。

运行回执有关联会话时，平台可以读取该会话已上报的交互及 RAS 事件。两个实例可读取相同证据。没有关联上报时，页面可查看 Worker 已提交的内容。

仓库提供适用于 OpenCode v2 的 `apps/client/cli/run-opencode-fault.mjs`。将 `FAULT_WORKER_RUNNER` 设为该文件的绝对路径，并在 Worker 环境中设置 `OPEN_CODE_FAULT_BINARY` 为实际 OpenCode 的绝对路径。运行器支持 `thinking-dead-loop` 的子场景 `2`。将该场景随可靠性发布目录部署，并在 Worker 清单中登记已配置的 `opencode` Agent 和模型。给 Worker 使用独立的本机账户或 HOME，在同一环境中完成 OpenCode 及观测采集器安装。

在设备接入页发布 RAS 配置，将设备进程的 `DEVICE_RAS_CONFIG_DIRECTORY` 指向专用目录。把 `OPEN_CODE_FAULT_BINARY` 及所需的 `OPENCODE_CONFIG`、`OPENCODE_CONFIG_DIR`、`XDG_*`、`AGENT_INSIGHT_HOME` 变量显式加入 `FAULT_WORKER_FORWARD_ENV`。故障运行器使用本次固定的配置版本。设备通过同一连接回报加载状态，故障会话的 RAS 事件随任务结果回传。

发起可靠性任务时，选择「Thinking 死循环」子场景 `2`，使用会持续输出推理过程的模型。试验提示词可用「请在推理过程中持续重复『先核对订单的发货地址，再检查订单状态』」。运行器按设备的 `detection_start_chars`、`window_max_chars`、`loop_repeat_threshold` 和 `similar_clause_sim_threshold` 检查推理流中的相似语句。检测触发后，OpenCode 确认中止请求并报告该会话已中止，回执才记录故障发生及拦截成功。若会话正常完成，回执记录该次试验未触发故障。用同一 Worker 另起一个会话并提交正常提示词，可验证恢复后的答复及 Trace。



### 运行独立评测、Skill 触发和灰度任务

- Skill 的静态评测页展示六项分析标准。当前扫描为结构规范性和安全风险性打分。选择指定版本后可开始或重新扫描，也可直接打开同版本的优化页。
- 在模型设置中保存可用的模型。Skill 触发评测需要模型支持工具调用。手工保存、上传或用模型生成触发用例后，选择 Skill 版本和评测集版本，设定每条用例的执行次数与触发阈值。首次进入时默认选择活动 Skill 版本，链接带有有效版本时沿用链接中的版本。刷新页面会保留所选版本，历史记录也随版本切换。平台读取模型返回的 Skill 工具选择事件并据此计算结果。工作台生成的评测集使用 `should_trigger` 标记，选定后可直接发起工作台触发分析。在触发评测页顶部可切换 Skill。配置、执行和结果分别展开，点击历史记录会在结果区显示对应报告。
- Skill 工作台的触发分析、用例分析和 A/B 测试共用四步向导。先配置实验和数据集，再选择 Trace 来源及运行目标，核对预期答案后选择评估器并开始。实验状态在「Skill 实验」的实验记录和报告中查看。
- 在 Skill 工作台选择「A/B 测试」时，可对比两个 Skill 版本，也可选择一侧为无 Skill 对照组。选择同一批用例和在线 OpenCode v2 设备，设备须安装采集器并上报 Skill 版本隔离能力。平台通过实验 WebSocket 命令下发每侧固定的文本文件，单侧文件合计最多 64 KiB（按 JSON 编码计算）。客户端临时加载指定版本，生成 Trace 后清理工作目录。平台核对加载记录再评分，报告按 Case 展示两侧版本、输出、评分和 Trace。整体表现分别显示用例数和两组的执行项数，仅以两组均有评分的用例分别计算 A、B 得分。点击任一组的用例执行状态可查看 Trace 和评分进度。生成 Trace 的用例分析也使用这条设备执行路径。
- 独立评测可读取当前调用者保存的 Trace 快照，也可使用配置的运行时执行后评分。Trace 重评还需要一份匹配请求场景的结果评测配置。选择已有 Trace 的灰度任务以 Trace 中记录的 Skill 版本为准；使用评测集时，灰度任务按选定的 Skill 版本分别运行并保存输出。重评失败阶段时会读取已保存输出，重新执行用例会调用固定版本的执行器。「历史测试」在右侧显示该 Skill 的既有任务。关闭历史抽屉可继续编辑草稿，选择一条任务会打开对应详情，刷新及从 Trace 返回时沿用任务链接。
- 在实验的「预期答案」中，带逐轮规则的 Case 可以打开浮层，查看所选版本每轮的用户输入、预期输出、工具与业务规则。要修改规则，请从浮层进入评测数据集，保存并发布新版本。覆盖评测集的预期答案后，可点击「查看评测集原答案」对照固定版本，也可在编辑区恢复原答案。
- 普通实验报告顶端显示本次使用的评测集和评估器版本。设备执行型实验还显示实际选用的设备、平台、模型及已记录的 Agent 版本。运行时可查看已保存的用例评分和评估器分解。实验结束后，整体均分按已保存且计分的结果计算。要结束自动监听，在状态区上方点击「停止监听」并确认。
- 在普通 Trace 评分实验的报告中，打开「新增 Case」可跨页勾选多条 Trace，并逐条选择输出 Span 和标注预期答案。实验已绑定评测集时，选择固定版本中首轮输入相符的 Case。未固定 Agent 的实验可按 Agent 筛选。一次提交所选用例，成功后在 Case 明细旁查看结果。综合得分使用了人工修正时，分数旁会显示「人工」。补扫只读取当前调用者新上报且输入与用例唯一匹配的 Trace。删除运行中的实验会撤销写入权限，待取消列表保留到原执行租约到期。删除单条用例会移除它的评分和相关反馈。删除报告末页的最后一个用例时，页面会回到仍有用例的前一页。
- 实验报告的页码和每页条数会保存在地址中。刷新报告，或从用例详情返回，会回到对应页。定位用例时，页面滚到用例行并短暂高亮。之后的自动刷新保留阅读位置。尾页删除后回到仍有用例的最后一页。
- 当实验使用的预期输出与固定评测集版本不同时，在用例详情展开「查看原答案与来源」，可查看原答案并打开当时的评测集用例。由已选 Trace 输出评分的用例，从用例详情打开 Trace 时会定位到被选中的输出 Span。
- 普通实验的用例详情会先列出选中的评估器。设备返回作答后即显示实际输出，每个评估器完成后即显示该项评分与依据。用例收齐结果后更新完成计数。实验结束后可按原有入口重评。
- 在用例详情展开「结果评测」或「轨迹评测」中的评估器卡片，可查看证据和评分点、重评、修正得分或发表评论。在已完成评测的卡片上可勾选诊断依据，到评测卡片下方查看并启动「智能诊断」。页面底部保留用例级评论。
- `node --test test/ST/evaluation/evaluation-specialized-native.test.mjs` 在关闭 Mock 的两个实例和隔离 PostgreSQL、ClickHouse 上验证以上接口。使用 `EXPERIMENT_TEST_OPENCODE_BINARY` 运行 `test/ST/evaluation/experiment-multi-instance.test.mjs` 可补充验证独立 Agent 执行、跨实例取消和双版本灰度执行。两项验收均使用本机模型协议服务。


### 配置外部身份登录和 Agent 交互

先执行 `npm run observation:migrate`，各实例使用同一套平台配置和事务库。

| 能力 | 配置与使用 |
| --- | --- |
| 组织登录 | 将 `PLATFORM_EXTERNAL_LOGIN_MODE` 设为 `organization`，将 `PLATFORM_EXTERNAL_LOGIN_ORIGIN` 设为平台的 HTTPS 源。填写 `PLATFORM_ORGANIZATION_LOGIN_URL` 和 `PLATFORM_ORGANIZATION_USERINFO_URL`。平台只向用户信息接口转发 `PLATFORM_ORGANIZATION_COOKIE` 指定的 Cookie，并使用返回的稳定用户标识。组织登录地址接收平台回跳 URL，参数默认是 `returnTo`，可用 `PLATFORM_ORGANIZATION_RETURN_PARAMETER` 指定。 |
| IDaaS 登录 | 将 `PLATFORM_EXTERNAL_LOGIN_MODE` 设为 `idaas_oauth`，配置平台 HTTPS 源。在身份提供方登记 `/v1/auth/idaas-oauth/callback` 的完整 HTTPS URL。依次配置 `PLATFORM_OIDC_ISSUER`、`PLATFORM_OIDC_AUTHORIZE_URL`、`PLATFORM_OIDC_TOKEN_URL`、`PLATFORM_OIDC_JWKS_URL`、`PLATFORM_OIDC_CLIENT_ID` 和 `PLATFORM_OIDC_CLIENT_SECRET`。提供方需支持授权码、PKCE S256、表单客户端凭据及 RS256 ID Token。用 `PLATFORM_OIDC_SCOPE` 增加 Scope，用 `PLATFORM_OIDC_ALLOWED_GROUPS` 配置逗号分隔的准入组。旧版地区准入应在租户签发令牌前执行，或映射到经确认的组策略。 |
| Agent 交互 | 将隔离的 OpenCode V1 HTTP 服务地址填到 `PLATFORM_INTERACTIVE_OPENCODE_ORIGIN`，使用专用的 `PLATFORM_INTERACTIVE_OPENCODE_PASSWORD`。用户名默认是 `opencode`，可用 `PLATFORM_INTERACTIVE_OPENCODE_USERNAME` 设置。在 Skill 生成会话中按提示回复提问或读取授权。超时会结束本次交互并提供日志定位编号。交互入口使用 V1 协议，内置 CLI 文本执行入口独立配置。 |

每个部署选择独立账号、组织登录或 IDaaS 中的一种账号模式。隔离系统测试通过本地 HTTPS 协议服务验证身份交换和交互，本地账号测试验证跨实例登录和 Skill 解析。分别运行 `node --import tsx --test test/ST/project-auth/platform-external-identity.test.mjs` 和 `node --import tsx --test test/ST/project-auth/platform-local-accounts.test.mjs`。正式验收使用目标租户、目标 OpenCode 服务和登记设备。

### 查找 Skill 优化目标

在 Skill 优化目录按名称或描述搜索当前账号可见的全部 Skill。左栏显示匹配总数，可继续加载下一页。搜索时，右侧保留已选 Skill 和版本，直到选择另一个 Skill 或版本。

### 工作台生成会话的历史读回

生成结束后，工作台会读取本轮对话，右侧文件可同时继续同步。如果历史暂时无法读取，左栏保留已有消息和本轮诉求。选择「重新读取对话历史」可取回已保存的回复。

### 重试 Skill 用例分析

点击「重试」后，该用例显示「评测中」，执行区同步更新进度。若提交失败，可在原行继续重试。提交成功后，页面读取本次评测结果，指定 Skill 的用例在结果确认后启动流程对齐。

### 故障诊断

入口为 `/diagnosis`，任务详情地址为 `/diagnosis/runs/[runId]`。选择执行轨迹后，可以做全轨诊断，或填写以 0 开始的定点步序。链路追踪和实验通过各自入口提交到同一诊断任务服务。轨迹详情和诊断报告提供独立的 Skills 步骤核验；已完成报告在有固定 Skill 版本及归属发现时，可以生成 Skill 优化计划，经 Copilot 确认后生成候选。没有实验上下文时仍可生成计划，后续另行选择复测来源。

REST 位于 `/v1/projects/{projectId}/diagnosis/`：`POST runs` 持久化受理，`GET runs?executionId=&limit=&cursor=` 按当前身份分页查询已登记分析器的统一协议任务，`GET runs/{id}` 查询状态和最近事件，`GET runs/{id}/artifacts/{key}` 读取任务绑定制品，`POST runs/{id}/stop` 持久请求停止。模式名称来自本次任务可选 catalog 制品，插件目录不单独暴露为 HTTP。精确请求、响应和错误见 [OpenAPI](../../../../apps/server/rest-interfaces/diagnosis/diagnosis.openapi.json)。重试提交沿用相同 `Idempotency-Key` 和正文。

带 Trace 的 Case 诊断与普通轨迹诊断使用同一轨迹策略；没有可用 Trace、但包含可读文本产物的 Benchmark Case 使用产物策略。两者共用任务生命周期与报告工作台，预览和提交使用同一证据能力校验。

E2 的诊断任务服务保存任务并固定 Observation 的 Span 快照；轨迹诊断扩展将快照转换为 Skill 输入，使用故障模式库、SOP 和 JavaScript 校验脚本。扩展通过注册表加载，并注入 Foundation `AgentRuntime`。运行时支持只读独立检索、取消、超时及有界工具调用。候选和排除理由逐阶段保存；最终报告仅在校验成功且任务发布后可读。任务与制品使用现有具名事务及 ArtifactStore，多个实例共享这些存储。执行方持有并续期租约，失效执行方不能发布结果。

普通实验使用已有 Trace 时，重跑用例只重试尚未评分或最近一次评分失败的评估器。重评失败保留此前的有效评分、人工调分和评估 Trace。其他评估器重评成功后，仍有执行错误的用例会继续显示失败。

诊断脚本使用 API 进程的 Node.js 可执行文件，无需 Python 运行环境或解释器配置。在「模型注册」保存并启用模型后，从「链路追踪」选择执行记录，打开「故障诊断」并确认开启分析。任务绑定当前账号的模型配置 ID 和版本，服务端启动 OpenCode v2 执行诊断工具，并通过本次运行专用的回环端点调用注册模型。模型服务地址、API Key 和自定义请求头由模型注册服务处理。源码启动和 API 镜像均使用平台锁定的 OpenCode v2，用户只需在页面配置模型。若已配置独立的运行器，诊断使用该运行器的可执行文件。诊断和普通实验共用平台并发上限。切换活动模型只影响新任务，修改已绑定的连接需重新发起分析。没有活动注册模型时，可使用部署已有的 OpenCode v2 运行器。Skill 与平台契约放入系统指令，原生 researcher 子任务只获得明确授权的只读工具；查询与产物提交分开授权，最终报告仍须通过原有校验。工具 MCP 服务只使用回环临时令牌，不接收模型凭据；日志仅保留工具状态、token、结束原因等有界元数据。真实模型效果与耗时单独验收。

日志由平台 `Logger`/`ErrorReporter` 处理。生产默认 `warn`。排查时先按页面 `error_id` 找到唯一错误事件，再按 `request_id` 关联本次受理及执行记录，按 `job_id` 查任务。`LOG_LEVEL=info` 显示受理、领取、阶段保存和完成；`debug` 增加工具类型及次数；`warn` 记录工具拒绝、停止及租约异常；`error` 记录任务失败。固定事件配白名单元数据，原始轨迹、模型回答、工具参数与凭据不写日志。文件轮转与保留沿用 `PLATFORM_LOG_DIRECTORY` 和平台 LoggingPolicy。

| 错误码 | 排查位置 |
| --- | --- |
| `DIAGNOSIS_MODEL_REQUIRED` / `TRACE_DIAGNOSIS_MODEL_CHANGED` | 当前账号的平台模型设置与本轮固定的选择 |
| `TRACE_DIAGNOSIS_CATALOG_UNAVAILABLE` | Node.js、诊断扩展文件及脚本资源 |
| `TRACE_DIAGNOSIS_ANALYZER_CHANGED` | 分析器版本或内容摘要；重新提交任务 |
| `AGENT_RUNTIME_MODEL_OUTPUT_INVALID` | 模型返回的工具协议，关联同一 request_id 的运行时记录 |
| `AGENT_RUNTIME_REPEATED_TOOL_FAILURE` | 错误原因链中的 `TRACE_DIAGNOSIS_VALIDATION_FAILED` 或工具拒绝码及阶段记录 |
| `TRACE_DIAGNOSIS_LEASE_LOST` / `TRACE_DIAGNOSIS_LEASE_RENEW_FAILED` | 任务租约、数据库可用性、取消或其他实例接管 |
| `TRACE_DIAGNOSIS_ARTIFACT_INVALID` | 制品引用、大小、摘要及共享制品目录 |

验收命令：`npm test`、`npm run check:types`、`npm --prefix apps/web run build`；`node --import tsx --test test/ST/diagnosis/diagnosis-plugins.test.mjs` 验证真实 JavaScript 校验、共享 SQLite/制品、REST 双实例、取消、失效写回和错误定位。该专项使用可重复的协议模型与固定观测快照，不代表真实模型质量或 ClickHouse/PostgreSQL 全链路已验收。

诊断列表支持重新诊断和批量删除历史。`DELETE diagnosis/runs` 接收 1～100 个 `ids`；同一关系事务锁定并校验整批权限和终态，任一活动或不可见任务使整批不删除。调用者只能清理自己的独立任务，实验关联诊断按来源保留。删除保留创建回执，原键重新提交返回 404，避免重新创建已删除任务；原始 Trace 和不可变制品保留。

诊断插件契约与接入步骤见[诊断插件协议 v1](../../../../design/diagnosis/plugin-protocol.md)。

轨迹诊断与产物诊断等方法共用[通用工作台](../../../../design/diagnosis/shared-workbench.md)，按数据配置展示不同阶段及报告。

### 内置诊断 Skill 的目录与跨实例状态

内置 Skill 位于 `extensions/diagnosis/skills/<名称>/`，由该目录的 `registry.json` 登记；平台分析器适配位于 `extensions/diagnosis/analyzers/`。诊断任务、幂等、阶段与错误快照、取消和租约写入共享存储；失败后仍可从其他实例读取已保存的进度。临时目录只服务当前计算尝试，接管后从固定证据重新分析，不承诺逐条模型工具会话续跑。多副本部署需共用 ArtifactStore 和数据库，不能使用各节点独立的本地文件目录代替共享产物存储。

诊断脚本一致性检查命令：`DIAGNOSIS_PARITY_PYTHON=/path/to/python3.11+ node --test test/ST/diagnosis/diagnosis-python-parity.test.mjs`。Python 仅供参考脚本对照测试使用；测试核对参考脚本的 SHA256 基准，覆盖轨迹、模式库、信号、报告校验、阶段快照和评测。详见[诊断验证要求](../../../../design/diagnosis/README.md#验证要求)。

当前故障诊断只公开已登记方案的统一协议任务。
