# 前后端重构的模块接口与评审规则

适用于新骨架和迁入骨架的功能。设计接口时，先写出调用者要完成的操作、输入、成功结果、失败或重试的影响，再确定归属。一次调用应完成一个调用者可以独立使用的结果。例如导入 Trace 包含鉴权、校验和保存；从 Trace 生成用例草稿后还有用户确认，所以生成草稿和保存用例是两个方法。

| 开发者要定义什么 | 必须放在哪里 | 评审时核对什么 |
| --- | --- | --- |
| 页面调用的 HTTP 方法、路径、请求和响应 | `apps/server/rest-interfaces/` 下所属领域的 OpenAPI | Web 通过 REST 访问业务。项目授权由服务再次检查，身份来自可信入口。 |
| HTTP 请求处理 | `apps/server/src/controllers/` | 将请求转成服务输入，将结果或异常转成统一响应。URL、查询串等 HTTP 解析放在 `apps/server/src/http/`。Controller 使用 Core 公开的服务、业务入参校验或错误定义。 |
| 其他模块调用的业务方法 | 能力提供方的 `packages/core/<模块>/*-service.ts` | 调用方只引用该公开契约。已有的服务能力直接复用，避免跨模块导入 application、私有适配器或重复声明同一接口。 |
| 业务流程及内部规则 | 同模块 `application/` | 实现完整用例，组织业务校验、授权、读写和事务。可复用的内部规则按业务含义命名，如设备命令的 delivery-state-rules。 |
| 客户可以替换的实现 | 所属业务模块的服务文件定义扩展接口；独立实现放 `extensions/<模块>/<类型>/<key>/`，并在该类型的 registry.json 声明 | 接入一个同契约扩展只增加实现包及登记项。模块内部的凭据验证、数据转换等宿主适配按需放在自己的 adapters。 |
| 启用哪些实现 | `apps/server/src/bootstrap/` 或 `apps/client/src/bootstrap/` | 初始化时按配置装配。core 依赖接口，具体扩展包、HTTP、容器和数据库驱动留在宿主或对应基础设施实现。 |
| 设备消息与传输 | foundation/device-protocol 定义消息、确认、处理结果；foundation/device-commands 定义平台发给指定设备的命令服务 | 客户端 communication 负责连接、重连和本地持久收发，handlers 分派，capabilities 串联流程。评测作业与发给设备的单条命令分别跟踪。 |
| 公共能力 | foundation/common 管调用上下文、产物引用、分页、错误和日志；foundation/storage 管存储契约与驱动；foundation/agent-runtime 管平台内置 Agent | foundation 只依赖自身或下层基础设施。通用存储不得出现实验、Trace 等业务流程，core 通过对应存储契约读写。 |

## TypeScript 接口怎样命名

| 对象 | 命名规则 | 本项目示例 |
| --- | --- | --- |
| 模块公开的业务服务 | 大驼峰。用“业务对象或职责 + Service”命名，让调用者能看出结果归属。 | `TraceTransferService.importTrace()` |
| 可替换的角色 | 大驼峰，用实现者的职责命名。转换外部格式用 Adapter，处理数据流用 Processor，提供并标识一个可装配实现用 Provider，负责存储读写用 Store。业务有明确名称时直接使用该名称。 | `ObservationAdapter.normalize()`、`Evaluator.evaluate()`、`StorageProvider.createStorage()` |
| 方法 | 小驼峰，以动作开头。查询一项用 get，查询集合用 list，能独立完成的业务操作使用业务动词。 | `getTraceDetail()`、`listTraces()`、`importTrace()`、`transaction()` |
| 输入输出 | 用业务名词命名，共用筛选条件用 Filter，含分页排序的查询用 Query，结果或持久回执用 Result 或 Receipt。 | `TraceFilter`、`TraceQuery`、`TraceImportResult` |
| 文件 | 小写单词用连字符连接。一个模块的相关服务和扩展接口可共用一个服务文件。 | `observation/trace-service.ts`、`storage/storage-interfaces/transactional.ts` |

`interface` 已表明声明类型，命名时省略 `I` 前缀及 `Interface` 后缀。新方法须先说明调用者和完成条件，再命名。数据库厂商名只用于相应的具体实现。

## 基础能力的调用边界

将存储操作登记在业务存储适配器里。启动装配时，按稳定名称绑定操作类型、可信身份范围和对应处理器。业务方法传入已验证的上下文和参数，Foundation 校验登记项及范围，再打开事务或执行分析操作。以保存评测集为例，适配器调用 `storage.transaction('evaluation.dataset.save-version', context, input)`，一次事务完成版本、版本头和幂等回执写入。[评测集保存实现](../../../../packages/core/evaluation/adapters/dataset-transactions.ts)

已有的类型化适配器用 `registerTransactions()` 登记只读快照和写事务。ClickHouse 查询、写入和删除用 `registerAnalyticalOperations()`。需要声明操作目录及运行时输入解析时，使用 `StorageOperationRegistry` 配合 `createTransactionalStore()` 或 `createAnalyticalStore()`。两种形式在装配时绑定处理器，由同一宿主校验操作类型和可信身份范围。SQL、锁和会话留在宿主适配器。涉及多个模块的原子写入，应登记一个组合操作，在同一会话调用各模块的写入实现。[运行时入口](../../../../packages/core/foundation/storage/operation-host.ts) · [操作契约](../../../../test/UT/core/foundation/storage/storage-registration.types.ts)

业务模块通过 Logger 记录结构化事件。出现异常时，入口调用 ErrorReporter.capture 一次，按分类选 HTTP 状态并返回安全响应。页面显示稳定错误码和本次 error_id。服务端按 error_id、request_id 关联脱敏日志，生产默认 warn。文件日志由宿主配置轮转、总量和保存期限。独立评分进程使用同一日志配置。浏览器本地错误通过同源 `POST /client-errors` 传错误码和定位编号，不含错误原文或用户数据。离线或限流时可保留本地提示，日志上报依赖 Web 服务可访问。

## 提交和评审核对

- 给每个新公开方法列出调用者、参数和成功条件。框架无关的类型用 TypeScript 定义，输入输出不能暴露 Next.js Request、ORM 客户端或本机路径。类型与实现放在表中规定的位置。
- 标明跨请求状态的拥有者和稳定编号。成功受理前持久化，重试沿用原幂等键。设备按消息编号去重，后台任务接管时核对已下发的工作并阻止失效执行方写回。
- 查询、导出和产物读取都受项目权限约束。客户端能看到的错误携带稳定错误码、error_id 和 request_id。日志能按这些标识定位并执行脱敏、分级和保留策略。
- 存储读写使用 foundation 的具名操作。评审核对业务协调键、保护范围、加锁顺序、首次创建和重试；操作覆盖和双连接验收见[主方案第 5.2 节](../../../../design/platform/frontend-backend-separation/Agent-Insight前后端重构方案.md#52-数据库接入建表与迁移)。
- 新增或变更页面、组件或文字时，同时更新中英文 JSON。评审核对标题、按钮、表单校验、空状态、错误提示及无障碍标签，确认两种语言都能显示完整，文案键和插值参数一致。
- 单元验证放 `test/UT/<范围>/`；跨 HTTP、数据库、客户端的完整流程放平铺的 `test/ST/`。新增或变更公开行为时，同步对应契约、调用者和指南，列出实际执行过的验证。

首批接口声明见[观测服务](../../../../packages/core/observation/trace-service.ts)、[设备命令](../../../../packages/core/foundation/device-commands/device-command-service.ts)和[设备协议](../../../../packages/core/foundation/device-protocol/index.ts)。完整示例与扩展注册流程见[重构方案](../../../../design/platform/frontend-backend-separation/Agent-Insight前后端重构方案.md)。

| 调用场景 | Core 方法及主要参数 | 成功条件和重试 |
| --- | --- | --- |
| 实验列表请求普通实验和 Benchmark | 评测的 `ExperimentCatalogService.listExperiments(context, query)`，分页参数为 `limit` 和 `offset`。 | 返回已按调用者权限合并和排序的结果；分页返回总数。读取失败时重试原查询。 |
| 实验详情查看基线趋势 | 评测报告方法接收实验 ID 和 `includeBaseline`。 | 启用时，完成的实验可返回同项目、同身份下的可比评分。报告查询可直接重试。 |
| Agent 卡片查看或登记评测版本 | `AgentEvaluationVersionService.listVersions(context, agent)` 和 `registerVersion(context, draft, key)`。 | 查询返回历史及初始版本；写入返回已保存版本。登记重试沿用原请求和幂等键。 |
| 用例详情确认诊断并从结果发起优化 | 诊断的 `CaseDiagnosisService.preview/start` 接收实验、用例及评分编号，确认时还传快照校验值和幂等键。优化的 `SkillOptimizationService.proposeFromDiagnosis` 接收诊断编号、Skill 版本及选中的发现。 | 预览可重查，保存后可以凭诊断编号读取快照和进度；优化成功返回候选编号。证据已变更时重新预览。 |

### 单测与系统验收

在根目录运行 `npm test` 递归执行 `test/UT/`。单测按调用层和业务模块归档，重点检查输入输出、授权、错误、版本、事务、幂等和状态转换。完整的页面或服务流程由平铺的 `test/ST/` 覆盖。需要只跑 Web 单测时，使用 `npm --prefix apps/web test`。

在 Docker 中使用隔离的 PostgreSQL 和 ClickHouse 运行系统测试。模型测试使用本地协议服务。设置 `EXPERIMENT_TEST_OPENCODE_BINARY` 为实际 OpenCode 可执行文件后，也会验证 Agent 和设备执行。

```sh
OBS_TEST_TRANSACTIONAL=postgresql node --import tsx --test --test-concurrency=2 test/ST/*.test.mjs
```

新代码的引用在当前目录结构内闭合，历史实现可在 Git 历史中查阅。

在仓库根目录使用 TypeScript 5.9.3 检查全部 core 接口、SDK 声明和契约调用示例：

```sh
tsc -p tsconfig.contracts.json
```

### Trace 的读取范围

普通账号可查看归属于自己的 Trace、导出和原始回执。项目管理员可查看整个项目。若多个账号上报同一个 Trace ID，普通账号只看得到归属于自己的 Span。平台在 PostgreSQL 中确认批次权限与索引状态，ClickHouse 执行浏览列表的搜索、分页以及观测看板的汇总。

旧链接 `/trace?taskId=…` 和 `/trace?executionId=…` 会在当前项目查询对应执行并打开可访问的 Trace 详情。返回列表时恢复链接所带的筛选和页码。浏览时会话过期，可通过页面提醒重新登录，回到原列表筛选和分页，或回到详情中选中的 Span。在 Agent 概览、仪表盘、版本管理或协作图会话过期时，使用该页的登录入口可回到原页面。协作详情会保留原协作或 Trace。

链路追踪的 IP 列显示 API 接收 OTLP Trace 时观测到的公网地址。本机上报、私网连接和未采集到地址的历史记录显示为空。通过反向代理部署时，将 `AGENT_INSIGHT_TRUSTED_PROXY_HEADER` 设为 `x-forwarded-for`、`x-real-ip` 或 `cf-connecting-ip`，并在 `AGENT_INSIGHT_TRUSTED_PROXY_ADDRESSES` 中用逗号分隔 API 信任的代理 IP。代理需将实际连接地址追加到 `x-forwarded-for` 或覆盖单地址请求头。

存储由 foundation 装配。默认提供 PostgreSQL 事务库、ClickHouse 分析库、本地或共享目录文件产物，以及进程内有界缓存。可用 `OBS_TRANSACTIONAL_ADAPTER`、`OBS_ANALYTICAL_ADAPTER`、`OBS_ARTIFACT_ADAPTER`、`OBS_CACHE_ADAPTER` 选择已注册实现，当前对应 `postgresql`、`clickhouse`、`filesystem`、`memory`。多实例共享数据库和制品目录。缓存可在各进程独立清空。

### 运行首轮观测验收

根目录执行 `npm ci` 后，使用 `npm run check:types` 和 `npm test` 检查服务与基础能力。前端有独立的安装、构建和启动步骤，见[前端说明](../../../../apps/web/README.md)。

`node --test test/ST/observation-multi-instance.test.mjs` 会通过 Docker Compose 启动隔离的 openGauss Lite（ARM64）和 ClickHouse、建立验证表，并启动两个平台进程。测试中断的是本次创建的实例与数据库。成功后可在输出的临时目录核对每个实例的日志。离线验收可用 `OBS_TEST_OPENGAUSS_ARCHIVE` 指定与测试校验值一致的 Lite 包。设置 `OBS_TEST_TRANSACTIONAL=postgresql` 可额外运行 PostgreSQL 版本。

独立启动时，先配置 `OBS_DATABASE_URL`、`OBS_CLICKHOUSE_URL` 和可选的 `OBS_CLICKHOUSE_DATABASE`，预建 PostgreSQL 目标库，再由单个进程执行 `npm run observation:migrate`。迁移建立事务表，并在需要时创建 ClickHouse 数据库和分析表。新部署自动使用 `default`，无需配置 `PROJECT_ID`。升级旧部署时，先在事务库、分析库和归档目录的副本上迁移旧范围（例如 `acceptance`）到 `default`。保持原主键关系和文件摘要，重算归档作用域与文件引用。登录并抽查旧 Trace 原始数据和实验后再切换服务地址。两个后端进程使用同一数据库和 `OBS_ARTIFACT_DIRECTORY`，共用 `OBS_TOKEN`，分别设置 `OBS_PORT` 和 `OBS_INSTANCE_ID`。用 `npm run observation:start` 启动。`GET /health` 检查进程存活。`GET /ready` 检查两库及所需表是否可读，失败时返回带定位编号的 503。迁移成功并通过就绪探针后再引流。生产默认输出 warn 及以上到 stdout。文件模式使用每实例独立的 `OBS_LOG_DIRECTORY`，可通过 `OBS_LOG_MAX_FILE_BYTES`、`OBS_LOG_MAX_TOTAL_BYTES`、`OBS_LOG_RETENTION_DAYS` 调整轮转。

Trace 索引、普通实验和 OpenCode 设备投递在任务事务提交后通过 PostgreSQL 通知唤醒。每个 API 实例用一条专用连接监听，启动和重连时立即补查。设备发送 `READY` 时也立即检查积压。空闲扫描默认每 10 秒一次，可用 `OBS_WORK_FALLBACK_MS` 调整（100–60000 毫秒）。通知仅用于唤醒，任务、租约和回执仍以数据库为准。通知漏收或租约到期时，兜底扫描会重新发现可领取任务。

链路追踪列表从 ClickHouse 的 `observation_trace_summaries` 筛选、排序和分页。索引 worker 先准备与可见回执版本匹配的摘要，再发布批次。升级时先备份两库，再由单个部署进程运行 `npm run observation:migrate`，该命令会为已索引的历史 Trace 回填摘要。等待回填成功后启动新版 API。回填可安全重跑。

Trace 详情页每次请求最多 100 个分页 Span。进入子 Agent 深链接时，首批会补齐目标及有限的祖先。通过「加载更多」继续读取，Trace 更新时旧游标会提示重新加载。完整 Trace 导出仍通过独立操作执行。

已接通的 REST 路径、输入和错误响应见[观测 REST 契约](../../../../apps/server/rest-interfaces/observation.openapi.json)。

### 验证迁入的页面和接口

- Trace 详情可导出当前已索引的 Span。评测和诊断通过版本、幂等键和 `TraceEvidenceService.freeze()` 保存不可变证据。跨实例测试覆盖后续 Span 写入后重放原有引用、拒绝过期版本和拒绝复用冲突的幂等键。运行 `OBS_TEST_TRANSACTIONAL=postgresql node --test test/ST/observation-multi-instance.test.mjs`。
- 评测集的创建与替换需要 `Idempotency-Key`，替换还需要用 `If-Match` 指定版本。运行 `node --test test/ST/dataset-multi-instance.test.mjs`，检查两个实例之间的重复创建、并发编辑、历史读取和项目隔离。评估器从扩展注册表加载，页面从评测 REST 读取实际清单。新评估器按 `key` 和 `version` 注册。 [评测 REST 契约](../../../../apps/server/rest-interfaces/evaluation.openapi.json)
- 导入 CSV 时，表头需同时包含输入和预期输出两列。无表头时依次填写输入和预期输出。给包含逗号、换行或双引号的字段加双引号，字段内用两个双引号表示一个双引号。普通和轨迹评测集可保留只填写预期输出的用例。
- 打开 `/quality` 查看质量监控。按 Agent、时间范围和 Skill 筛选，可查看总分、各维度、问题归因和趋势，点击趋势时间段后可查到该时段的执行与对应 Trace。原生报表使用当前账号归属的已索引 Trace 和同一账号的轨迹评测结果。运行 `node --test test/ST/evaluation-dataset-generation-no-mock.test.mjs` 验证双实例读回。 [质量监控 REST 契约](../../../../apps/server/rest-interfaces/evaluation-insights.openapi.json)
- Web 会话通过项目身份接口校验凭据。部署当前按配置启用项目凭据适配器。 [项目身份 REST 契约](../../../../apps/server/rest-interfaces/access.openapi.json)
- 设备命令按项目和设备保存。运行 `node --import tsx --test test/ST/device-command-delivery.test.mjs` 验证并发入队、租约到期重投、收件确认与结果重放。要验证 openGauss Lite，设置 `OBS_TEST_TRANSACTIONAL=opengauss` 和 `OBS_TEST_OPENGAUSS_ARCHIVE`。测试通过独立数据库连接调用命令服务。

### 维护前端双语文案

登录页和主导航提供中英文切换，选择在当前浏览器中保留。页面从 apps/web/src/i18n/zh.json 和 en.json 按同一个键取文案。修改已有文案时直接编辑对应词典，并保留两份词典中相同的变量名。词典随前端构建发布。页面格式化日期和数字时使用当前界面语言，业务数据和错误码沿用接口返回值。

### 联调独立轨迹评测

启动平台服务时设置 EVALUATION_TRAJECTORY_MOCK=1。在 Skill 评测的轨迹评测页选择「独立轨迹批次」，使用 Trace 任务编号或评测集配对提交。服务从同一 REST 地址提供批次、进度、结果和写入错误。数据存在本进程，重启后清空。联调可以检查幂等、项目授权、错误码和结果状态，评分由 Mock 生成。

### 联调 Benchmark、实验轨迹、工作台及 Agent 调试

可在同一个平台进程设置多个 Mock 开关。各模块的开关、演示入口和范围见[主方案的联调表](../../../../design/platform/frontend-backend-separation/Agent-Insight前后端重构方案.md#第-2-步优先能力联调)。使用常规项目凭据进入页面，读取或写入模拟资源时仍校验调用身份。联调数据存在本进程，重启后清空。

- Benchmark 默认自动生成结果。要从外部测试程序推送进度、终态和产物，同时设置 `EVALUATION_BENCHMARK_CALLBACK_DEVICE_SECRET` 和 `EVALUATION_BENCHMARK_CALLBACK_EVALUATION_SECRET`。两个密钥各至少 24 字符，且彼此及与平台项目令牌不同。回调凭据是 `base64url(resourceId).base64url(HMAC-SHA256(secret, JSON.stringify([projectId, kind, resourceId])))`。执行用 `execution` 和执行 ID，评估用 `evaluation` 和评估 ID。六个入口的请求字段及 multipart 表单见 [Benchmark REST 契约](../../../../apps/server/rest-interfaces/benchmark.openapi.json)。
- 工作台静态评测通过样例使用 `workbench-mock-session-example`。使用 `workbench-mock-session-static-repair` 启动失败样例，静态检查阻塞后可进入 AI 修复会话，查看模拟候选差异与复验结果。
- 工作台 Watch Mode 从已有 Trace 启动。启动后自动追加一条模拟 Trace 并评分。可从实验报告查看结果并停止自动跟踪。
- 实验式轨迹评测和 Agent 调试可同时开启 `OBSERVATION_EXECUTION_ARCHIVE_MOCK=1`。选择示例任务 `mock-agent-debug-task`，或读取示例执行 `mock-agent-debug-execution` 的会话与可靠性证据。
- 手工可靠性评测集沿用普通评测集的版本写入。先运行数据库升级脚本，再在联调环境开启 `EVALUATION_BENCHMARK_MOCK=1` 使用故障模式目录。关闭调试开关后，已保存的版本仍可读。未配置真实故障模式目录时，写入会返回 `DATASET_FAULT_REGISTRY_UNAVAILABLE`。
- 同时启用 `EVALUATION_BENCHMARK_MOCK=1` 和 `DIAGNOSIS_WORKSPACE_MOCK=1` 后，完成 Benchmark 再打开用例详情。选择该次评分，预览关联 Trace 或产物并确认诊断。从同一用例打开诊断报告。
- 优化候选发布后显示为待外部验证。在工作台或版本详情登记验证结果。只有通过的版本可以单独激活。Skill 生成的模型选项来自项目模型配置，联网搜索开关要求项目已配置 Tavily。

### 联调 Trace 标签、实验反馈与快速开始

| 开关 | 验证步骤 |
| --- | --- |
| `OBSERVATION_TRACE_TAG_MOCK=1` | 先导入 Trace，待详情可读后，在「版本管理」创建标签，再从 Trace 详情打开执行标签编辑器，绑定、替换或移除标签。标签关联新版 Trace 的根执行。 |
| `EVALUATION_EXPERIMENT_FEEDBACK_MOCK=1` | 同时开启工作台或实验式轨迹评测 Mock。进入已评分用例，在管理面板调整或撤销人工分，展开实验、用例或结果的评论区查看和发表。 |
| `PLATFORM_QUICKSTART_GUIDE_MOCK=1` | 使用项目令牌登录后进入「快速开始」，标记阶段、刷新恢复进度，也可暂停、继续或重置。 |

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
| 设备及模型外部接口 | `PLATFORM_INSTALL_DOWNLOAD_MOCK` 提供可下载样例，`PLATFORM_DEVICE_LIFECYCLE_MOCK` 和 `PLATFORM_DEVICE_MANAGEMENT_MOCK` 一起开启可验证配置快照和回执。任务代理使用 `PLATFORM_TASK_MODEL_MOCK`，采集模型代理使用 `OBSERVATION_MODEL_PROXY_MOCK`。 |

安装器样例和 Worker 安装脚本只输出说明，适合验证下载及附件格式。两个 VSIX 包和两个清单依赖交付产物。模拟模型结果保存在对应进程内，普通实验和 Trace 存储继续走真实链路。[REST 与 Core 覆盖表](../../../../design/platform/frontend-backend-separation/目标REST接口总表与存量行为覆盖.md#第-2-步接口与-mock-核对)

### 使用真实观测存储

执行 `npm run observation:migrate`，并用同一 PostgreSQL、ClickHouse 和产物目录启动平台实例。关闭观测列表、归档、标签和上报的 Mock 开关后，Trace 搜索、Agent 总览、看板和版本分析 读取已索引的 Trace。标签目录与绑定保存在事务库。会话详情可以读取已保存的消息和 Span。

RAS 事件按项目和设备任务编号保存，重复投递复用原事件编号。已索引的 Trace 带有同一任务编号时，执行详情和可靠性看板可以读取异常与恢复证据。RAS 删除操作返回删除的事件数量。OTLP 日志和指标的已接收内容归档到产物存储。

通过 `PATCH /v1/projects/{projectId}/observation/data` 按执行编号或唯一任务编号保存任务文本、标签或反馈。标注只在当前调用者的浏览和查询结果中显示，Trace 详情及导出的原始证据保留采集内容。修改最终结果时，同时保存修订值并登记重评任务。使用返回记录中的 `rejudgeJobId` 查询评分或失败原因。重评使用该次修订值及匹配的结果评测配置。

原生 OpenTelemetry SDK 或 Collector 使用 OTLP/HTTP。以 SDK 环境变量为例，将 `OTEL_EXPORTER_OTLP_PROTOCOL` 设为 `http/protobuf` 或 `http/json`，将 `OTEL_EXPORTER_OTLP_ENDPOINT` 设为 `https://平台地址/v1/projects/项目ID/observation/otlp`。SDK 会追加 `/v1/traces`、`/v1/logs` 或 `/v1/metrics`。各信号单独配置 endpoint 时填完整地址。使用 `OTEL_EXPORTER_OTLP_HEADERS` 设置 `Authorization=Bearer%20<项目采集凭据>`，平台按凭据和路径确定项目及上报者。[采集 REST 契约](../../../../apps/server/rest-interfaces/observation-ingestion.openapi.json)

三类信号均支持 gzip。成功返回 HTTP 200，Trace 会异步建立索引。Trace 保留上报的原始字节，Log 和 Metric 以 OTLP JSON 信封归档，保留资源和采集范围。查询上报错误日志时使用响应的 `X-Error-Id` 和 `X-Error-Code`。可用 `node --test test/ST/observation-indexed-no-mock.test.mjs` 复验双实例。Langfuse 通过专用 HTTPS 地址和 `OBSERVATION_LANGFUSE_PUBLIC_KEY`、`OBSERVATION_LANGFUSE_SECRET_KEY` 上报。

在安装页勾选 **Dify**。如果容器需要使用另一上报地址，填写「Dify 容器可达的上报地址」，再在 Dify 部署目录执行 Linux / macOS / WSL 命令。手动配置时，展开「离线下载与手动接入」，从「OpenTelemetry 手动接入」复制环境变量。将变量配置到 Dify 的 `api` 和 `worker` 服务，替换 `OTLP_API_KEY`，确认两个容器都能访问该平台地址。Dify 原生导出 Trace 和 Metric。观测平台可按 Dify 筛选，Trace 详情可查看节点的输入输出、模型、Token 和工具错误。启用了独立 `dify-agent` 服务的版本，可复制「Agent 轨迹配置」中的变量并配置到该服务。API/Worker 与 Agent 使用同一个项目上报入口。Agent 默认生成独立 Trace。需要采集消息和工具内容时，在 Agent 侧显式设置 `DIFY_AGENT_TRAJECTORY_INCLUDE_CONTENT=true`。

已有 Agent Insight 采集器发出的 OTLP 中若携带 `agent.insight.framework`，观测层会统一映射框架、会话、模型、Token、工具和输入输出字段。采集器应把目标地址指向新的项目 OTLP 地址，使用该项目的 Bearer 凭据。原始字段仍可按 Span 查看。

安装页会按所选框架展示上报地址。表中的路径均从 `/v1/projects/{projectId}/observation/` 开始。

| 框架 | Trace 数据来源及路径 |
| --- | --- |
| OpenCode、OpenClaw、Hermes、xiaoO、JiuwenSwarm、LlamaIndex、Qoder、AcTrail、Pi Agent、Qwen Code、Codex、QwenPaw、MCTS（xGovernor）、WorkBuddy、Dify | `POST otlp/v1/traces`。OpenClaw 可用官方 diagnostics-otel；其他框架使用原生导出器或对应采集器。 |
| Claude Code、CodeAgent、DeepSeek Harness | `POST otlp/v1/logs`。可识别的会话事件生成 Trace，原始日志也归档。Claude Code 可从安装页复制原生上报变量。 |
| Trae IDE | `POST ingest/upload` 保存会话快照。 |
| Qwen Code | 另通过 `POST otlp/v1/logs` 归档原生日志。 |
| MCTS（xGovernor） | Trace 使用 OTLP。会话绑定和协作事件通过对应项目路径上报。 |

OpenCode 由本地采集器记录事件，上传程序将事件转换为 OTLP Trace。每轮一个 Trace，同一会话的各轮共享会话 ID。开始后先发开始事件和已结束的子 Span，结束后补发最终根 Span。子 Agent 挂在发起它的 `task` 调用下。工具详情显示 OpenCode 上报的调用状态。断网时批次保留在本地，上线后用同一个幂等键重发。

独立账号在「客户端安装」默认勾选 OpenCode。身份校验完成后，可在「Agent 接入」另选框架并复制目标操作系统的命令。同一条命令同时支持 Linux 和 macOS 时，运行时根据系统下载对应脚本。清空选择后，安装脚本会在终端提示选择当前系统可用的框架。右栏可复制个人上报 Key，并查看所选框架的上报通道。OpenCode 安装脚本将账号的 `AGENT_INSIGHT_API_KEY` 与平台地址写入本机 `~/.agent-insight/.env`。重启 OpenCode 后会自动上报。该 Key 可用于 OTLP 和安装产物，改密或停用账号会使已有 Key 失效。

LangChain 或 LangGraph 项目复制其接入卡中的环境变量。LlamaIndex 项目在应用使用的 Python 环境中安装采集器，然后在入口调用页面给出的一行注册代码。AutoGen 项目可以查看 SDK 安装包状态，并展开「配置与代码接入」复制按项目生成的 Trace 上报地址和应用代码。

发布时运行 `node deploy/collectors/build-opencode.mjs <产物目录>`。构建命令会登记 OpenCode 采集器和上报程序，部署时将 `PLATFORM_INSTALL_ARTIFACT_DIRECTORY` 指向该目录。已有采集器可从客户端安装页重新生成命令，更新上报地址和个人 Key。

CodeAgent 在 Linux 和 macOS 上通过 shell 包装器启用原生 OTLP Logs。安装后重开 Bash 或 Zsh，继续用 `codeagent`。Hermes 在 Linux 和 macOS 上安装原有观测插件。若脚本提示需要手动启用，执行 `hermes plugins enable agent_insight_hermes --no-allow-tool-override`，然后重启 Hermes。

AcTrail 一键安装适用于 Linux 和 WSL，需要已部署的 `actraild` 和官方 `otel-http` 插件。手动配置时，将导出器的 `endpoint` 设为安装页显示的 Trace 地址，在 `[[headers]]` 中设置 `name = "Authorization"` 和 `value = "Bearer <个人上报 Key>"`。平台按 AcTrail 语义事件识别框架，保留原来的采集配置名，并提取模型、Token、工具调用和工具结果。

JiuwenSwarm 安装命令在数据目录中注册观测扩展。使用 `EXTENSION_DIRS` 搜索扩展的 AgentServer 重启后，由内置 exporter 发送 Trace。若宿主设置了显式扩展清单，在清单中启用 `agent-insight-observability`。

Pi Agent 在 Linux 和 macOS 使用本地扩展包，需要 Node.js 22.19 或以上、Pi CLI 0.82.1 或以上。重启 Pi 后，扩展按任务上报 Trace。MCTS（xGovernor）沿用 `agent-insight-mcts-run` 代理启动命令。安装页可填写 MCTS 仓库绝对路径。终端安装会先查现有配置和当前目录，再提示输入。

Windows 的 WorkBuddy 安装调用计划任务持续读取 Windows 会话 Trace。

WorkBuddy 5.11.7 macOS 版完成任务后，会将原生 Trace 写入 `~/.workbuddy-ai/traces/<PID>/trace_*.jsonl`。在仓库根目录运行 `node --import tsx apps/client/cli/export-workbuddy-trace.ts --trace-file "<已结束的 JSONL 文件路径>"`，并通过 `AGENT_INSIGHT_PLATFORM_URL` 和 `AGENT_INSIGHT_CAPTURE_TOKEN` 指定接收平台。平台使用自定义项目时，设置与部署一致的 `PROJECT_ID`。已知 WorkBuddy 会话 ID 时可加 `--session-id`。需要上报可用的会话正文和工具输入输出时加 `--include-content`。命令每次只处理指定文件。上报后可在链路追踪页按 WorkBuddy 筛选。

xiaoO 0.1.0 在 Linux 上通过 Hook 采集。先从安装页下载 `xiaoo-collector.py`，放到固定目录。用 Python 3.9 或更高版本运行 `python3 /绝对路径/xiaoo-collector.py manifest > /绝对路径/xiaoo-hooks.json`。将生成的 JSON 绝对路径添加到 xiaoO 配置的 `[hooker].plugins` 列表。启动 xiaoO 前，从安装页复制 `AGENT_INSIGHT_OTLP_TRACES_URL` 和 `AGENT_INSIGHT_CAPTURE_TOKEN` 并设置到进程环境。可用 `AGENT_INSIGHT_XIAOO_MODEL` 填写模型显示名。采集器在会话结束后发送 Trace，包含工具输入输出、模型用量和子 Agent 关系。网络失败时保留待发批次，后续会话状态事件触发补发。采集前请确认允许上报任务和工具内容。

xiaoO 的 Linux 一键安装需要 Python 3.11 或更高版本。脚本会注册 Hook、保存上报地址和个人 Key，保留现有插件。重启 xiaoO 后开始采集。发布脚本同时提供手动安装所需的 `xiaoo-collector.py`。

Qoder CN CLI 的一键安装在 Linux 和 macOS 合并现有 Hook 配置。Qoder Desktop 和 JetBrains 使用各自的插件包。

Qoder 桌面版从安装页下载 `agent-insight-qoder.vsix`，在扩展视图选择「从 VSIX 安装」。执行「Agent Insight: Configure Qoder Desktop Collector」，把安装页的完整项目 OTLP Trace URL 填为 Host，填入项目采集凭据后重启 Qoder。扩展按桌面发行版合并 `~/.qoder/settings.json` 或 `~/.qoder-cn/settings.json`，之后工具和会话事件通过 OTLP Trace 直连平台。

统一发布会生成 Qoder Desktop VSIX。发布 JetBrains 插件时，给统一构建设置 `JETBRAINS_HOME`，指向提供 JBR 和 IDE 库的安装目录。安装页随后提供 `agent-insight-qoder-jetbrains.zip`。

Trae 安装脚本和 VSIX 均由发布构建提供。脚本合并全局 Hook 配置。首次使用时在 Trae 设置里启用全局 Hooks，将命令执行方式设为「本地自动运行」。新版插件通过个人 Key 向快照接口上报。仍配置旧地址的插件可使用下文的本机转发。

macOS 和 Linux 的新 Hook 按会话写入本地队列。每条事件最多 16 KiB，每个会话文件最多 4 MiB，队列默认最多 32 MiB，保留期默认 7 天。可用 `AGENT_INSIGHT_TRAE_SPOOL_MAX_BYTES` 和 `AGENT_INSIGHT_TRAE_SPOOL_RETENTION_DAYS` 调整队列。接近上限时优先省略大段正文。采集事件时检查保留期并回收已确认的闲置会话。断网时保留待发记录，网络恢复后自动补发。因容量或期限用尽而丢弃事件时，本地 Hook 日志记录 `TRAE_SPOOL_FULL` 或 `TRAE_SPOOL_EXPIRED`。

OpenClaw 在 Linux 和 macOS 上可为已配置的 Gateway 启用官方 `diagnostics-otel`，需要已安装且可加载的兼容插件。执行安装命令后重启同一个 Gateway 配置。对于 JSON5、拆分配置或已有其他接收地址的配置，按官方指南手动设置 `diagnostics.otel`。[OpenClaw OTLP 配置](https://docs.openclaw.ai/gateway/opentelemetry/configuration)

OpenClaw 旧版原生诊断只有模型用量和消息处理记录时，可在会话结束后运行 `node --import tsx apps/client/cli/export-openclaw-trace.ts --session-key agent:main:main`。使用 `AGENT_INSIGHT_PLATFORM_URL` 和 `AGENT_INSIGHT_CAPTURE_TOKEN` 指定接收平台。可用 `--state-dir` 指定原生状态目录，默认读取 OpenClaw 的状态目录。导出包含会话中的模型、工具和可确认的子 Agent 关系。需要上传对话正文及工具输入输出时显式加 `--include-content`。同一批会话选择一种上报方式，避免模型用量重复统计。

QwenPaw 首次启动或重启时，等服务日志出现 `Background startup completed` 再发验收任务。HTTP 已可访问时采集插件可能仍在装配。Qwen Code 安装后重启客户端，原生导出器按各自地址发送 Trace 和日志并处理重试。按 Qwen Code 筛选可查看 `qwencode` 和 `qwen-code` 服务上报的 Trace。

Codex CLI 安装后，需要使用 Codex 自身的 Hook 审查流程确认新增 Hook。IDE 扩展可从安装页下载 VSIX 并单独安装。DeepSeek Harness 继续脱敏后上报日志。旧版依赖单独过期策略的上下文原文暂不随通用日志上传。

Claude Code 默认隐藏对话正文。需要在 Trace 中查看正文时，可在客户端开启 `OTEL_LOG_USER_PROMPTS=1` 和 `OTEL_LOG_ASSISTANT_RESPONSES=1`。[Claude Code 遥测配置](https://code.claude.com/docs/en/monitoring-usage)

已经安装的采集器如果只能发送旧地址或 `x-witty-api-key`，可在同一台设备运行本机转发。设置 `AGENT_INSIGHT_PLATFORM_URL` 为平台源地址，`AGENT_INSIGHT_CAPTURE_TOKEN` 为平台上报凭据，`AGENT_INSIGHT_COLLECTOR_KEY` 为已安装采集器使用的本机上报凭据。运行 `node --import tsx apps/client/cli/relay-observation.ts`，将采集器目标主机指向 `http://127.0.0.1:4319`。可用 `OBSERVATION_RELAY_PORT` 更换端口。转发只处理受支持的上报请求，采集器沿用自己的重试和本地缓存。采集器安装包仍由部署方发布。

框架客户端可用项目采集凭据向 `/v1/projects/{projectId}/observation/ingest/upload` 提交交互，并用返回的 `upload_id` 查询 Trace。Claude 补充项可用于同一上报者提交的 JSON 会话快照。框架处理器生成标准 Span，交给原生 OTLP 使用的同一套 Trace 批次受理和索引流程。

Codex 旧采集器在同一批次上报同一执行的多个状态时，平台按已确认的执行 ID 保留完成快照并还原工具和子 Agent 的父节点。

Claude Code 用原生日志中的提示和 Agent 来源关联子 Agent。缺少关联信息的事件保留在会话级。DeepSeek Harness 用原生父会话 ID 连接同一项目、同一上报者的父子 Trace。

LlamaIndex 流式调用的 Token 由更新后的采集器在模型流结束时采集。发布时将 `extensions/observation/agent-runtimes/llamaindex/` 下的 `agent_insight_llamaindex/` 目录打包为 `agent-insight-llamaindex.zip`，排除 `__pycache__` 和 `*.pyc`，登记为现有的 `llamaindex-collector` 下载资产。已安装的客户端更新采集器后重新执行任务，即可采集旧版本未采到的 Token。

在链路追踪页，可搜索输入、输出和 Trace ID。用列表上方的快捷选项筛选 Agent 归属、状态、可靠性异常、时间、框架、产品来源、标签和范围。点击搜索栏后可先选字段，再设置操作符和值。也可在左侧过滤器中展开字段并添加条件。产品来源使用客户端上报的产品标签，OTLP 是采集协议。管理员可按上报用户筛选，列表默认显示「用户」列。自定义时间按浏览器时区输入，精确到秒，可只填写一端，已填写的起止时刻均计入查询。点击执行记录行或右侧「详情」可打开 Trace。当前可定位的实验评测会打开对应的用例详情，否则「评测」打开普通 Trace 详情。清单底部可按页码跳转，并切换每页 20、50 或 100 条。浏览器重新加载或从详情返回时会保留分页与筛选。列表在页面可见时自动刷新。详情页左侧显示链路树和时间轴。主 Agent 及其下一层 Agent 的事件分支默认展开。模型行优先显示已上报的回答、思考或工具调用摘要。右侧按节点显示已采集的内容。Tool、Skill 和普通 Span 可查看输入、输出及已上报的错误信息。Task 关联了子 Agent 时，可查看派生指令和子 Agent 摘要，并在当前树中定位或打开子 Trace。Agent 详情可按类型筛选时间线事件，查看 Skill、System Prompt 和 Hook 上下文。LLM 节点展示模型参数、用量和调用次序，展开 Assistant 消息可查看已采集的回答、思考内容或工具调用。若 OpenCode 只提供输入文本，页面会在同一 Agent 的执行链路内还原可验证的系统提示与前一步已完成工具调用，并标注上下文来源。仪表盘的「Agent 可靠性」中点击「查看」可打开该 Agent 的详情抽屉，再按 Agent 查看 Trace。「列设置」可显示或隐藏列，拖动表头边缘可调整列宽。勾选记录后，点击列表上方「加入评测数据集」，可新建评测集或追加到已有评测集。用量统计默认关闭，通过 `AGENT_INSIGHT_USAGE_ENABLED=1` 启用后对管理员显示。

Goal Plus 专用观测页、安装选项和快照接口已下线。已有 Goal Plus 快照中的协作关系仍可在协作图中查阅。

客户端通过 `GET /v1/projects/{projectId}/observation/ingest/sync/manifest` 获取可访问的已上传 Skill 和当前激活版本，再从返回的 `downloadUrl` 获取固定版本的归档。设置 `OBSERVATION_OPENCODE_SKILL_DIRECTORY` 后，平台可将固定版本同步到受管 OpenCode 目录。

### 关闭 Mock 后验证平台配置

在隔离数据库上运行 `npm run observation:migrate`。保持全部 Mock 开关关闭，用项目令牌登录。可验证引导进度、设备登记、用量、模型配置和旧版故障模式目录的真实读写。

- 保存模型密钥或自定义请求头时，在所有平台实例上配置相同的 `PLATFORM_SETTINGS_ENCRYPTION_KEY`。值是 32 字节随机密钥的标准 Base64 编码。模型连接测试使用内置服务地址或 `PLATFORM_MODEL_ALLOWED_ORIGINS` 指定的逗号分隔地址来源。
- 联合安装按所选框架组合。发布时运行 `node deploy/collectors/build-client-install.mjs <产物目录>`，在同一清单中登记安装脚本、采集器和插件包。构建完成后将平台指向新产物目录。构建需要仓库的 Node.js 依赖及 Python 3。Claude Code 使用原生 OTLP Logs 配置，Dify 在 Compose 部署目录运行脚本。安装页按实际分发文件显示可用系统，客户端自动使用 `default`。
- 客户端下载从 `PLATFORM_INSTALL_ARTIFACT_DIRECTORY` 读取实际发布文件。目录中的 `manifest.json` 版本为 1。`installers` 登记 `variant`、`platform`、`frameworks`、`path`，`assets` 登记 `key`、可选 `file` 和 `path`。路径相对发布目录。缺失产物返回明确的错误码。
- 文档接口接收 UTF-8。使用 `PLATFORM_PDFTOTEXT_BINARY` 指定已安装的 PDF 文本提取程序绝对路径后，也可解析含文本的 PDF。
- 在设备列表中打开 RAS 配置，修改后选择「保存并同步」。配置快照可通过该设备的心跳领取，有效期为 10 分钟。过期可从页面重新发起同步。
- 在已登记设备上配置 `DEVICE_CLIENT_URL`、`DEVICE_CLIENT_PROJECT_ID`、`DEVICE_CLIENT_ID`、`DEVICE_CLIENT_TOKEN` 和 `DEVICE_RAS_CONFIG_DIRECTORY`，运行 `node --import tsx apps/client/cli/sync-ras.ts`。每台设备使用自己的配置目录。命令校验设备身份、配置版本及校验和，原子写入对应的 `<platform>.json`，然后发送「已写入设备」回执。运行时完成加载后，可通过同一个回执接口报告 `loaded`。

### 运行实验与评分

在「基础配置」选择「无变量 · 单组」或「LLM 对比」。单组实验在「Trace 来源」选择已有 Trace 或执行 Agent 生成 Trace。选取已有 Trace 时可开启监听模式。监听需要指定 Agent，可以从零条 Trace 启动，也可选取历史 Trace 作为初始样本。监听开启后的已完成 Trace 会自动加入。实验列表在执行状态旁单独显示「监听中」，并定期刷新仍在监听的当前页。可在实验详情停止监听。LLM 对比需要为同一 Agent 指定两个不同模型，系统按输入和可比性配对。可在基础配置选择评测集，为同输入提供参考答案。报告展示 A、B 组均分及已配对、未配对和不可比记录。

在隔离测试库执行 `npm run observation:migrate`，启动平台后进入「实验」。创建实验时选择已注册的评估器。执行 Agent 后评分需选择已发布的评测集版本，直接对已有 Trace 评分时可以选择「不选择评测集」。向导的 Agent 候选来自已上报 Trace 的主 Agent 和在线设备提供的执行目标。选择历史 Agent 可筛选已有 Trace，生成 Trace 需要对应的执行目标。最后一步可按来源筛选和搜索评估器。用例详情并排展示任务输入、参考答案和采集到的实际输出。绑定评测集时，为至少一个用例指定含输出的 Trace Span。无评测集时直接勾选 Trace，平台固定 Trace 的输入和最终输出，参考答案可单独填入。评分读取固定 Span 的 `output`，也可读取 assistant 或 tool Span 的 `content`。启动后可在报告查看运行状态和每个用例的评分。

生成 Trace 时勾选要执行的用例，并在「预期答案」预览所选版本中的参考答案。执行型实验的 REST 和 Core 请求可通过 `plan.caseIds` 指定该版本中 1 至 100 个用例。省略时执行该版本中的全部用例。对已有 Trace 评分时，可以在「预期答案」逐条标注，也可从其他评测集导入。最后一步显示证据覆盖情况和评估器的可用性。

普通实验完成一个用例后保存结果并更新报告进度。执行实例中断后，其他实例在领取有效期届满后接管，从第一个尚未保存结果的用例继续。已保存的结果可在取消或失败后查看。

预置评估器按版本在 `extensions/evaluation/evaluators/registry.json` 注册。对已有 Trace 或能产出 Trace 的设备评分时，轨迹评估器通过评测接口读取固定版本的证据。只返回文本的服务端执行目标使用结果评估器。模型评估器使用实验创建者配置的模型，未配置时使用部署提供的评测模型。逐轮规则、Skill 触发和故障检测根据实际证据评分，缺少所需证据时不计分。

「监听模式」选择 Agent、轨迹质量或任务完成度评估器，并可选取已有 Trace 作为初始用例。启动后，系统自动评分当前账号在启动后由所选主 Agent 成功完成的新 Trace，报告以百分制显示得分。每个监听实验最多加入 100 个用例。停止监听后保留已保存的结果。对某项结果重评时沿用该用例固定的 Trace 快照。

执行后评分由服务端配置 `EVALUATION_OPENCODE_BINARY`、`EVALUATION_OPENCODE_CONFIG` 和 `EVALUATION_OPENCODE_MODEL` 启用。前两项使用绝对路径，模型使用 `提供方/模型`。配置文件使用 OpenCode v2 的 `providers` 格式，为所选模型登记 OpenAI 兼容端点和凭据。执行以用例输入作为提示，适配器在独立进程运行，每次执行禁用工具。使用相同配置部署能领取执行任务的平台实例。

`node --test test/ST/experiment-multi-instance.test.mjs` 运行已有 Trace 评分的双实例验收。将 `EXPERIMENT_TEST_OPENCODE_BINARY` 指向实际 OpenCode v2 可执行文件，可在同一验收中运行执行后评分。测试为 CLI 启动本地确定性模型响应服务。现有实验的 REST 操作、输入、状态和结果见[评测 REST 契约](../../../../apps/server/rest-interfaces/evaluation.openapi.json)。

普通实验的用例列表支持每页 10、20、50 或 100 条。通过列表打开用例后，返回时恢复原页大小和已有翻页位置。质量监控可通过分区导航查看总评、维度、问题、趋势、过程和执行。展开趋势后选择时间点，可查看该时段的执行记录。

### 从设备运行实验并归档 Trace

平台启动时设置 `EVALUATION_DEVICE_ID` 和 `EVALUATION_DEVICE_TOKEN`。设备令牌与项目登录令牌分别配置。多实例使用同一设备绑定，共用事务库、ClickHouse 和产物存储。运行 `npm run observation:migrate` 确认已建立实验和设备命令表。

在设备上设置以下配置，再从仓库根目录执行 `node --import tsx apps/client/cli/execute-evaluations.ts`。客户端使用项目已声明的 Node.js `ws` 依赖。常驻进程以设备 Bearer 建立 WebSocket，收到包含完整输入的命令后持久化，再通过既有 REST 接口确认和回传。重连时重新声明就绪，平台补投未确认命令。一次性执行可加 `--once`，通过 HTTP 检查并处理至多一条命令。

设备地址经过反向代理或入口网关时，请为 `/v1/projects/{projectId}/clients/{clientId}/commands` 转发 `Upgrade: websocket` 和 `Connection: upgrade`，并允许连接跨越 30 秒心跳间隔。普通 HTTP 可达时仍需单独检查 WebSocket 握手是否返回 `101`。设备到非本机地址使用 HTTPS/WSS。

| 设备环境变量 | 内容 |
| --- | --- |
| `DEVICE_CLIENT_URL` | 平台 HTTPS 地址。仅本机验证支持 loopback HTTP。 |
| `DEVICE_CLIENT_PROJECT_ID`、`DEVICE_CLIENT_ID`、`DEVICE_CLIENT_TOKEN` | 项目编号和该设备的编号、专用令牌。 |
| `DEVICE_CLIENT_STATE_DIRECTORY` | 设备独占的持久目录，权限为 `0700`。设备重启后使用同一目录。客户端通过 macOS 的 `lockf` 或 Linux 的 `flock` 锁定目录。 |
| `DEVICE_OPENCODE_BINARY` | 本机 OpenCode v2 的绝对路径。设备须安装与平台版本匹配的 OpenCode 采集器。 |
| `DEVICE_OPENCODE_WORKING_DIRECTORY` | 用例工作目录的绝对路径。缺省使用评测进程的启动目录。 |
| `DEVICE_OPENCODE_CONFIG`、`DEVICE_OPENCODE_MODEL`、`DEVICE_OPENCODE_AGENT` | 可选的配置文件绝对路径、`提供方/模型` 和 Agent 名称。实验选定的模型优先。省略其余配置时使用本机 OpenCode 的默认设置。 |

页面创建实验，选择「执行后评分」和「设备 OpenCode」，保存并启动。设备持久保存命令后确认收件，在本地工作目录创建 OpenCode 会话并使用本机配置和权限。设备通过同一任务回执提交采集到的 OTLP Trace，平台索引后评分。结果中的「查看 Trace」打开同一次执行中的主 Agent、子 Agent、模型或工具节点以及用例输出。设备会记录已经开始的命令。设备进程中断且没有保存结果时，回传中断状态，避免自动重复调用工具。平台取消实验时会停止平台侧评分，设备上的运行由本地超时或进程停止结束。没有评分时，可用报告里的错误码与定位编号查询日志。[设备 REST 契约](../../../../apps/server/rest-interfaces/device-execution.openapi.json)

设置 `EXPERIMENT_TEST_OPENCODE_BINARY` 后，运行 `node --import tsx --test test/ST/experiment-multi-instance.test.mjs`。测试使用两个平台实例、共用事务库和分析库，核对 A 实例入队、B 实例完整推送、断线补发、旧尝试确认拒绝及重复指令去重。注册设备的实际 OpenCode 用例通过验证代理执行，代理拒绝普通领取 GET，并重放已完成的 WebSocket 指令。测试核对同一次执行的父子 Span 和评分，模型响应由本地测试服务提供。

### 使用真实 Benchmark 设备与评分

执行 `npm run observation:migrate`。平台实例共用 PostgreSQL、ClickHouse 和产物目录，并使用相同的签发密钥和回调地址。通过 HTTPS 或本机环回地址连接评分进程。

| 进程 | 配置与操作 |
| --- | --- |
| 平台 | 设置 `EVALUATION_BENCHMARK_MANIFEST` 指向目录 JSON，包含评测集 ID、名称、版本、执行和评分适配器、必需产物名和用例。产物使用 `answer.txt` 之类的纯文件名。每个用例单独保存 `executionPayload` 与 `evaluationPayload`。配置 `EVALUATION_BENCHMARK_SIGNING_KEY`、`EVALUATION_BENCHMARK_EVALUATOR_URL`、`BENCHMARK_EVALUATOR_ADMISSION_TOKEN`、`BENCHMARK_PLATFORM_URL`。 |
| 登记设备 | 运行 `node --import tsx apps/client/cli/execute-benchmarks.ts`。沿用设备编号、专用令牌和 `DEVICE_CLIENT_*` 配置，另设 `DEVICE_BENCHMARK_RUNNER` 为执行程序绝对路径。程序读 stdin 中的用例 JSON，在独立工作目录写文件，向 stdout 返回产物名和媒体类型。需要本地配置时设置 `DEVICE_BENCHMARK_RUNNER_CONFIG`。 |
| 评分 | 运行 `node --import tsx apps/server/src/bootstrap/benchmark-evaluator.ts`。设置相同的 `BENCHMARK_EVALUATOR_ADMISSION_TOKEN` 与 `BENCHMARK_PLATFORM_URL`，以及 `BENCHMARK_EVALUATOR_KEY`、`BENCHMARK_EVALUATOR_BINARY`、`BENCHMARK_EVALUATOR_STATE_DIRECTORY` 和监听端口。每个评分进程使用权限为 `0700` 的独占目录。评分程序读取第一个参数指定的 JSON 和其中的本地产物路径，向 stdout 输出实际计算的 `score`、`verdict` 与 `summary`。 |

设备登记并开始领取后，在新建实验中选择对应 Benchmark 数据集和在线设备。平台检查设备和配置后才能开始。实际执行成功并上传必需产物后，评分端校验字节和摘要，再执行评分程序。报告可查看状态、得分、失败原因及产物。设备一次处理一项用例。平台取消后拒绝迟到回传，运行中的外部程序由设备本地超时和运行器处理。

正式验收需为目标 Benchmark 装配它的官方数据、镜像、设备运行器、Agent 和模型、评分程序及回调网络。隔离系统测试使用两个平台实例、登记设备进程和评分进程，以真实文件计算 0 分与 100 分。运行 `node --import tsx --test test/ST/benchmark-native.test.mjs`。可从报告预览静态 HTML 或下载原文件。从子用例发起诊断时，报告记录已选评分与相关产物，存在 Trace 时附上其固定版本。

### 运行真实轨迹评测

独立轨迹评测选择已索引 Trace，实验式轨迹评测将 Trace 与指定评测集版本的用例配对。两者使用账号当前模型或平台配置的 OpenCode，内置轨迹质量和任务完成度评估器从模型响应读取评分与证据。系统保存所选 Trace 版本及评测输入，模型未配置或返回无效时记录错误码。复验使用 `test/ST/experiment-multi-instance.test.mjs` 中的本机模型协议端点。已发布的自定义 LLM 轨迹评估器可用于两种轨迹评测。批次保存所选版本、提示词和关联 Skill 的说明文件，追加时沿用该版本。关联说明作为评分资料提交给模型。真实项目模型和评分质量在部署环境验证。


批量评测可执行固定版本评测集的选定用例，或直接评分已有 Trace。选择自动评分会在执行后打分。手动评分和仅重评会使用已保存的输出。普通实验的设备选择能列出当前用户登记、在线且具备执行能力的 OpenCode 设备，可选择设备声明的模型。

### 运行工作台内嵌评测和 Agent 调试

工作台的 Skill A/B 实验可选择已保存的评测集用例，或用已有 Trace 的输入重新运行。各组使用固定的 Skill 文件和已配置的 OpenCode，报告并排显示结果，可单独重新运行某组用例。

执行 `npm run observation:migrate`。平台实例共用 PostgreSQL、ClickHouse 和产物目录，关闭 `EVALUATION_WORKBENCH_MOCK`、`OPTIMIZATION_WORKSPACE_MOCK`、`DIAGNOSIS_AGENT_DEBUG_MOCK` 及 `DIAGNOSIS_DEBUG_WORKBENCH_MOCK`。

1. 在工作台绑定已有 Skill 版本并运行静态评测。发现阻断项后可发起 AI 修复。修复使用账号当前模型或服务端配置的 OpenCode，保存所用原版本、阻断项及候选文件。刷新工作台可以重新打开仍对应本次评测的修复会话。
2. 选择候选复测，用相同的静态规则检查原文件和候选文件。复测通过的候选可发布到已有 Skill 的待外部验证版本。实际验证通过后，仍需单独激活。
3. 创建用例评测时，可选择已有 Trace 并运行已注册评估器。配置服务端 OpenCode 后，也可用固定 Skill 快照运行用例。勾选 Watch Mode 后，工作台归入当前账号的新 Trace，要求 Skill 名称、版本和用例输入匹配。停止后保留已取得的结果。
4. 在 Trace 或诊断工作区发起 Agent 调试。报告保存实际 Span 及 RAS 证据，可跨实例读取和导入诊断。没有配置模型时可读取规则报告。模型诊断和 Skill 分析需要可用的模型配置与证据。调试工作台执行需要服务端 OpenCode。OpenCode 返回的 Session ID 显示在单次调试结果、A/B 结果及对比历史中。

隔离验收覆盖双实例修复、候选通过或失败、幂等发布、Watch Mode、报告与产物读取及调试取消。正式部署还需验证项目模型的修复质量、候选在实际 Agent 上的行为、目标运行时和采集端的 Skill 版本标记，以及多实例共享的产物路径。

### Skill 和 Trace 诊断的真实服务

- 关闭 `OPTIMIZATION_WORKSPACE_MOCK` 后，Skill 文件夹导入、版本和文件读取、ZIP 导出、版本验证和激活使用事务库。上传和保存新版本可用 `Idempotency-Key` 重试，原键和同一请求返回原版本。流程分析提取并保存 SKILL.md 中的有序步骤。运行记录根据调用者自己上报并已建索引的 Trace 中明确记录的 Skill 关联生成。有明确数字版本的运行可计入该版本的用量。召回判定、评测分数、企业同步和候选评估仍需相应流程提供数据。超过 2000 条 Trace 时需专用用量索引。
- 关闭 `DIAGNOSIS_WORKSPACE_MOCK` 后，从 Trace 页面发起的诊断读取当前调用者保存的快照，按规则检查 Span 数量、失败、未结束及父节点缺失，并保存报告。执行级对话、Agent 调试和评测用例的其他种类证据各有自己的接入要求。普通实验用例也可预览保存的评分和 Trace 版本，再发起同类规则诊断。所选版本已变化或不可读取时，页面会显示错误码。
- 在实验用例选择评分，预览并确认诊断。诊断页显示本次保存的输入、输出、参考答案、评分和证据版本，以及实际执行模块的进度。完成后仍可从用例的诊断历史读回这份输入。若诊断发现关联了本次执行的 Skill，且可读取、核对所记录的具体版本，选择相应发现并填写约束可生成待复测的 Skill 候选。生成需要可用的模型。

从诊断列表打开执行时，返回操作会恢复原时间范围、筛选与页码。详情可展开 Agent 调试、Skill 核验和流程匹配。已完成的实验用例诊断可从报告重跑，提交前校验原评分和证据摘要。

Skill 详情可跳到当前版本的评测，或按名称查看执行历史。历史入口带执行或任务编号时，会在当前 Skill 范围定位该记录。

### Skill 生成的部署与验收

关闭 `OPTIMIZATION_WORKSPACE_MOCK` 后，Skill 生成会话、设置、对话和文件跨实例保存。每次生成使用当前用户所选模型或生效的个人模型。没有个人模型时使用服务端配置的 OpenCode。个人模型使用模型配置的加密凭据和允许的请求来源。通用和运维场景使用不同生成要求。生成结果保存为可编辑的 SKILL.md。在文件编辑区选中文字并点击「引用选中行」，即可把文件路径、行号和原文摘录加入下一条消息。支持 UTF-8 文本附件，提交给模型的附件摘录总长有上限。 多实例部署应使用同一个共享产物存储读取附件。

在模型配置中保存 Tavily 凭据后，可为会话开启搜索。Tavily 仅接收当前请求的前 400 个字符用于搜索，附件和历史对话只作为模型输入。内置文本生成入口禁用工具授权和追问。停止操作跨实例共享，已取消的生成结果不能覆盖文件。发布同一内容返回同一版本。

### 独立 Skill 优化与 Trace 诊断对话

独立 Skill 优化会话绑定到打开时选中的版本。可查看静态检查问题、编辑优化计划，并通过已配置的模型生成草稿。采纳草稿在同一事务写入并激活新版本、清空会话草稿；会话消息和采纳结果可从另一实例读回。工作台的候选发布仍使用单独的外部验证流程。

在「诊断分析」打开某次执行，左侧节点弹窗显示已采集的输入、输出和错误。可将节点加入对话引用，或从历史会话重新打开此前的回复。执行诊断以当前 Trace 或子 Agent 的 Span 为证据。选中的 Span 必须属于该执行。诊断对话使用账号模型或平台 OpenCode，保存答复后才发送完成事件。客户端沿用请求的幂等键，即可从另一实例读取同一次诊断回复。

### 配置本地账号与真实评测

部署独立账号时启用 `PLATFORM_LOCAL_ACCOUNT=1`，将 `PLATFORM_LOCAL_ACCOUNT_ORIGIN` 设为平台的 HTTPS 源。每个实例使用相同的 `PLATFORM_LOCAL_ACCOUNT_ADMIN` 和共享数据库，通过 `PLATFORM_LOCAL_ACCOUNT_PASSWORD` 提供首次初始化密码。在账号管理页选择需要重置密码或停用的账号，在弹窗中确认。外部身份登录的部署配置见本页末尾。

本机预览可显式设置 `PLATFORM_LOCAL_ACCOUNT_ALLOW_HTTP_LOOPBACK=1`，并将 `PLATFORM_LOCAL_ACCOUNT_ORIGIN` 设为实际浏览器地址，如 `http://127.0.0.1:4311`。HTTP 源只接受 `localhost`、`127.0.0.1` 或 `[::1]`，API 的 `OBS_HOST` 必须是 `127.0.0.1` 或 `::1`。Web 和反向代理也应只监听回环地址。其他账号部署继续使用 HTTPS。

从已索引且包含完整输入输出的 Trace 可生成评测集版本。生成失败时，选择「清理并返回配置」可清理未发布的评测集并带回本次填写的条件。手工导入的 Skill 分数可在后续框架上报的运行中读到。质量报告显示实际记录的运行指标和已保存的轨迹评分，缺少评分的执行保留为空。评测配置重新解析和路由补齐使用已配置模型，处理失败通过状态或逐条结果返回定位编号。 上传配置文档支持 UTF-8 文本和带文字层的 PDF。

普通实验已结束后，可以在结果详情重算有固定输出的单项评分，或按原执行器版本重跑用例。用原请求的幂等键重试可取回同一作业回执。执行结果没有已保存的原始输出时，用例重跑会重新执行 Agent。作业状态及失败编号显示在用例详情。

### 优化候选和企业 Skill

候选会保存基础版本和草稿的内容。仅评分复测要求 Trace 中有两份真实输出，每份都须标明 `evaluation.case.id`、与评测集一致的 `input` 和对应的 `skill.digest`。执行后评分使用同一评测集和评估器运行两个固定快照。通过复测后的发布会保存待外部验证版本，实际验证通过后按原流程激活。

企业同步使用 `ORG_SKILL_LIST_URL` 和带 `{id}` 的 `ORG_SKILL_DOWNLOAD_URL`，可选 `ORG_SKILL_TOKEN`。ZIP 下载的额外允许来源写入 `ORG_SKILL_ARCHIVE_ORIGINS`。平台从真实列表和版本 ZIP 建立 Skill，重复同步相同版本和内容时复用原版本。并发平台实例共享同步状态。

### 同步 Skill 与删除 Trace

将 `OBSERVATION_OPENCODE_SKILL_DIRECTORY` 指向绝对路径。副本用同一挂载并按项目和调用者隔离。同步在完整版本写入后原子切换指针。采集模型代理从当前调用者的模型配置匹配模型名和协议。

删除执行前，服务核对所选 Trace 的所有上报身份。删除子 Agent 保留其他 Span。删除提交后，实时查询隐藏目标，后台清理 ClickHouse 投影。包含已删数据的原始回执停止下载，混合批次中保留 Trace 仍可单独导出。已固定的历史评测快照继续可用。

### 部署独立可靠性 Worker

在平台上配置 `PLATFORM_FAULT_WORKER_ID` 和独立的 `PLATFORM_FAULT_WORKER_TOKEN`。将发布目录挂载到 `PLATFORM_FAULT_DISTRIBUTION_DIRECTORY`。平台从目录中的 `setup.sh` 提供安装文件，从 `skills/<场景>/SKILL.md` 提供场景说明。平台副本共用事务库和相同的 Worker 配置。

在隔离的测试机上为 Worker 设置 `FAULT_WORKER_PLATFORM_URL`、`FAULT_WORKER_PROJECT_ID`、`FAULT_WORKER_ID` 和对应的 `FAULT_WORKER_TOKEN`。跨主机访问使用 HTTPS。将已安装的运行器入口绝对路径填到 `FAULT_WORKER_RUNNER`。将 `FAULT_WORKER_INVENTORY` 指向 Worker 的清单文件，按平台登记 `ready`、`agents` 和 `models`，列表项包含 `id` 和 `label`。

在 `FAULT_WORKER_WORKSPACE_ROOT` 下为每个可选工作区创建一个子目录，留空时使用 `default`。页面只填写子目录名。将 `FAULT_WORKER_OUTPUT_DIRECTORY` 设为另一个独立目录。运行 `node --import tsx apps/client/cli/execute-reliability.ts` 后，在可靠性页面确认 Worker 在线，再按其清单选择 Agent 和模型。Worker 只读取本次运行的结果文件，并在失去租约时停止本地运行。

运行回执有关联会话时，平台可以读取该会话已上报的交互及 RAS 事件。两个实例可读取相同证据。没有关联上报时，页面可查看 Worker 已提交的内容。

本地双实例验收使用临时发布目录和测试运行器，验证下载安装文件、工作区选择、领取与接管、实际采集与 RAS 证据回读、停止和重跑。目标环境另行验证正式运行器、Agent 及场景产物。


### 运行独立评测、Skill 触发和灰度任务

- Skill 的静态评测页展示六项分析标准。当前扫描为结构规范性和安全风险性打分。选择指定版本后可开始或重新扫描，也可直接打开同版本的优化页。
- 在模型设置中保存可用的模型。Skill 触发评测需要模型支持工具调用。手工保存、上传或用模型生成触发用例后，选择 Skill 版本和评测集版本，设定每条用例的执行次数与触发阈值。首次进入时默认选择活动 Skill 版本，链接带有有效版本时沿用链接中的版本。刷新页面会保留所选版本，历史记录也随版本切换。平台读取模型返回的 Skill 工具选择事件并据此计算结果。工作台生成的评测集使用 `should_trigger` 标记，选定后可直接发起工作台触发分析。
- 独立评测可读取当前调用者保存的 Trace 快照，也可使用配置的运行时执行后评分。Trace 重评还需要一份匹配请求场景的结果评测配置。选择已有 Trace 的灰度任务以 Trace 中记录的 Skill 版本为准；使用评测集时，灰度任务按选定的 Skill 版本分别运行并保存输出。重评失败阶段时会读取已保存输出，重新执行用例会调用固定版本的执行器。
- 普通 Trace 评分实验可从固定评测集追加用例。补扫只读取当前调用者新上报且输入与用例唯一匹配的 Trace。删除运行中的实验会撤销写入权限，待取消列表保留到原执行租约到期。删除单条用例会移除它的评分和相关反馈。删除报告末页的最后一个用例时，页面会回到仍有用例的前一页。
- 在用例详情展开「结果评测」或「轨迹评测」中的评估器卡片，可查看证据和评分点、重评、修正得分或发表评论。页面底部保留用例级评论。「用例诊断」在页头，选择评分后可先预览诊断输入再发起诊断。
- `node --test test/ST/evaluation-specialized-native.test.mjs` 在关闭 Mock 的两个实例和隔离 PostgreSQL、ClickHouse 上验证以上接口。使用 `EXPERIMENT_TEST_OPENCODE_BINARY` 运行 `test/ST/experiment-multi-instance.test.mjs` 可补充验证独立 Agent 执行、跨实例取消和双版本灰度执行。两项验收均使用本机模型协议服务。


### 配置外部身份登录、任务模型代理和 Agent 交互

先执行 `npm run observation:migrate`，各实例使用同一套平台配置和事务库。

| 能力 | 配置与使用 |
| --- | --- |
| 组织登录 | 将 `PLATFORM_EXTERNAL_LOGIN_MODE` 设为 `organization`，将 `PLATFORM_EXTERNAL_LOGIN_ORIGIN` 设为平台的 HTTPS 源。填写 `PLATFORM_ORGANIZATION_LOGIN_URL` 和 `PLATFORM_ORGANIZATION_USERINFO_URL`。平台只向用户信息接口转发 `PLATFORM_ORGANIZATION_COOKIE` 指定的 Cookie，并使用返回的稳定用户标识。组织登录地址接收平台回跳 URL，参数默认是 `returnTo`，可用 `PLATFORM_ORGANIZATION_RETURN_PARAMETER` 指定。 |
| IDaaS 登录 | 将 `PLATFORM_EXTERNAL_LOGIN_MODE` 设为 `idaas_oauth`，配置平台 HTTPS 源。在身份提供方登记 `/v1/auth/idaas-oauth/callback` 的完整 HTTPS URL。依次配置 `PLATFORM_OIDC_ISSUER`、`PLATFORM_OIDC_AUTHORIZE_URL`、`PLATFORM_OIDC_TOKEN_URL`、`PLATFORM_OIDC_JWKS_URL`、`PLATFORM_OIDC_CLIENT_ID` 和 `PLATFORM_OIDC_CLIENT_SECRET`。提供方需支持授权码、PKCE S256、表单客户端凭据及 RS256 ID Token。用 `PLATFORM_OIDC_SCOPE` 增加 Scope，用 `PLATFORM_OIDC_ALLOWED_GROUPS` 配置逗号分隔的准入组。旧版地区准入应在租户签发令牌前执行，或映射到经确认的组策略。 |
| 任务模型代理 | 调用者先在模型配置中设置自己的活动模型，再用 Bearer 凭据调用 `/v1/projects/{projectId}/platform/task-proxy/{taskId}/start`。以 `v1/chat/completions` 或 `v1/messages` 作为转发路径，使用 `/end` 归档实际模型调用的 Trace 并取得回执。使用设备凭据时，先由对应设备确认收到同 ID 命令，再以 `PLATFORM_TASK_MODEL_DEVICE_CONFIG_ID` 指定平台操作账号的模型。 |
| Agent 交互 | 将隔离的 OpenCode V1 HTTP 服务地址填到 `PLATFORM_INTERACTIVE_OPENCODE_ORIGIN`，使用专用的 `PLATFORM_INTERACTIVE_OPENCODE_PASSWORD`。用户名默认是 `opencode`，可用 `PLATFORM_INTERACTIVE_OPENCODE_USERNAME` 设置。在 Skill 生成会话中按提示回复提问或读取授权。超时会结束本次交互并提供日志定位编号。交互入口使用 V1 协议，内置 CLI 文本执行入口独立配置。 |

每个部署选择独立账号、组织登录或 IDaaS 中的一种账号模式。隔离系统测试通过本地 HTTPS 协议服务验证身份交换和交互，项目模型代理测试验证真实 HTTP 流式传输及 ClickHouse Trace 回读。分别运行 `node --import tsx --test test/ST/platform-external-identity.test.mjs` 和 `node --import tsx --test test/ST/platform-local-accounts.test.mjs`。正式验收使用目标租户、目标 OpenCode 服务和登记设备。
