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

存储由 foundation 装配。默认提供 PostgreSQL 事务库、ClickHouse 分析库、本地或共享目录文件产物，以及进程内有界缓存。可用 `OBS_TRANSACTIONAL_ADAPTER`、`OBS_ANALYTICAL_ADAPTER`、`OBS_ARTIFACT_ADAPTER`、`OBS_CACHE_ADAPTER` 选择已注册实现，当前对应 `postgresql`、`clickhouse`、`filesystem`、`memory`。多实例共享数据库和制品目录。缓存可在各进程独立清空。

### 运行首轮观测验收

根目录执行 `npm ci` 后，使用 `npm run check:types` 和 `npm test` 检查服务与基础能力。前端有独立的安装、构建和启动步骤，见[前端说明](../../../../apps/web/README.md)。

`node --test test/ST/observation-multi-instance.test.mjs` 会通过 Docker Compose 启动隔离的 openGauss Lite（ARM64）和 ClickHouse、建立验证表，并启动两个平台进程。测试中断的是本次创建的实例与数据库。成功后可在输出的临时目录核对每个实例的日志。离线验收可用 `OBS_TEST_OPENGAUSS_ARCHIVE` 指定与测试校验值一致的 Lite 包。设置 `OBS_TEST_TRANSACTIONAL=postgresql` 可额外运行 PostgreSQL 版本。

独立启动时，先配置 `OBS_DATABASE_URL`、`OBS_CLICKHOUSE_URL` 和可选的 `OBS_CLICKHOUSE_DATABASE`，预建 PostgreSQL 目标库，再由单个进程执行 `npm run observation:migrate`。迁移建立事务表，并在需要时创建 ClickHouse 数据库和分析表。两个后端进程使用同一数据库和 `OBS_ARTIFACT_DIRECTORY`，分别设置 `OBS_PORT`、`OBS_INSTANCE_ID`。两边的 `OBS_PROJECT_ID`、`OBS_TOKEN` 保持一致。用 `npm run observation:start` 启动。`GET /health` 检查进程存活。`GET /ready` 检查两库及所需表是否可读，失败时返回带定位编号的 503。迁移成功并通过就绪探针后再引流。生产默认输出 warn 及以上到 stdout。文件模式使用每实例独立的 `OBS_LOG_DIRECTORY`，可通过 `OBS_LOG_MAX_FILE_BYTES`、`OBS_LOG_MAX_TOTAL_BYTES`、`OBS_LOG_RETENTION_DAYS` 调整轮转。

已接通的 REST 路径、输入和错误响应见[观测 REST 契约](../../../../apps/server/rest-interfaces/observation.openapi.json)。

### 验证迁入的页面和接口

- Trace 详情可导出当前已索引的 Span。评测和诊断通过版本、幂等键和 `TraceEvidenceService.freeze()` 保存不可变证据。跨实例测试覆盖后续 Span 写入后重放原有引用、拒绝过期版本和拒绝复用冲突的幂等键。运行 `OBS_TEST_TRANSACTIONAL=postgresql node --test test/ST/observation-multi-instance.test.mjs`。
- 评测集的创建与替换需要 `Idempotency-Key`，替换还需要用 `If-Match` 指定版本。运行 `node --test test/ST/dataset-multi-instance.test.mjs`，检查两个实例之间的重复创建、并发编辑、历史读取和项目隔离。评估器从扩展注册表加载，页面从评测 REST 读取实际清单。新评估器按 `key` 和 `version` 注册。 [评测 REST 契约](../../../../apps/server/rest-interfaces/evaluation.openapi.json)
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
| 优化与 Agent Console | `OPTIMIZATION_WORKSPACE_MOCK` 覆盖 Skill 目录、版本、生成和候选。与 `EVALUATION_WORKBENCH_MOCK` 一起开启可联动工作台。Agent Console 开启 `PLATFORM_AGENT_RUNTIME_MOCK`，用示例运行时验证流式交互。 |
| 账号与登录 | `PLATFORM_ACCOUNT_MOCK=1`，配置 HTTPS 的 `PLATFORM_ACCOUNT_MOCK_ORIGIN`，以及本地测试账号 `PLATFORM_ACCOUNT_MOCK_ADMIN` 和密码 `PLATFORM_ACCOUNT_MOCK_ADMIN_PASSWORD`。将 `PLATFORM_ACCOUNT_MOCK_EXTERNAL_MODE` 设置为 `organization` 或 `idaas_oauth` 可验证对应浏览器跳转；使用已配置测试账号完成授权。未设置时为独立账号登录。 |
| 设备及模型外部接口 | `PLATFORM_INSTALL_DOWNLOAD_MOCK` 提供可下载样例，`PLATFORM_DEVICE_LIFECYCLE_MOCK` 和 `PLATFORM_DEVICE_MANAGEMENT_MOCK` 一起开启可验证配置快照和回执。任务代理使用 `PLATFORM_TASK_MODEL_MOCK`，采集模型代理使用 `OBSERVATION_MODEL_PROXY_MOCK`。 |

安装器样例和 Worker 安装脚本只输出说明，适合验证下载及附件格式。两个 VSIX 包和两个清单依赖交付产物。模拟模型结果保存在对应进程内，普通实验和 Trace 存储继续走真实链路。[REST 与 Core 覆盖表](../../../../design/platform/frontend-backend-separation/目标REST接口总表与存量行为覆盖.md#第-2-步接口与-mock-核对)

### 使用真实观测存储

执行 `npm run observation:migrate`，并用同一 PostgreSQL、ClickHouse 和产物目录启动平台实例。关闭观测列表、归档、标签和上报的 Mock 开关后，Trace 搜索、Agent 总览、看板和版本分析 读取已索引的 Trace。标签目录与绑定保存在事务库。会话详情可以读取已保存的消息和 Span。

RAS 事件按项目和设备任务编号保存，重复投递复用原事件编号。已索引的 Trace 带有同一任务编号时，执行详情和可靠性看板可以读取异常与恢复证据。RAS 删除操作返回删除的事件数量。OTLP 日志和指标的已接收内容归档到产物存储，

通过 `PATCH /v1/projects/{projectId}/observation/data` 按执行编号或唯一任务编号保存任务文本、标签或反馈。标注只在当前调用者的浏览和查询结果中显示，Trace 详情及导出的原始证据保留采集内容。修改最终结果时，同时保存修订值并登记重评任务。使用返回记录中的 `rejudgeJobId` 查询评分或失败原因。重评使用该次修订值及匹配的结果评测配置。

配置 `OBSERVATION_LANGFUSE_PUBLIC_KEY` 和独立的 `OBSERVATION_LANGFUSE_SECRET_KEY` 后，采集客户端可以通过 HTTPS 上报 OTLP JSON 或 Protobuf，支持 gzip。常规 Trace 和 OTLP 指标同样支持这两种格式，Trace 回执保留采集器提交的原始字节。可用 `node --test test/ST/observation-indexed-no-mock.test.mjs` 复验两实例的实际归档、标签、看板和采集接口。

框架客户端可用项目采集凭据向 `/v1/projects/{projectId}/observation/ingest/upload` 提交交互，并用返回的 `upload_id` 查询 Trace。OpenCode 通过 `/ingest/opencode/session-complete` 通知会话结束。Claude 补充项先保存，匹配同一调用者的会话后显示在 Trace 详情。上报原文、完成事件和补充项复用现有 OTLP 持久化及索引路径。

Goal Plus 采集器使用项目采集凭据向 `POST /v1/projects/{projectId}/observation/goal-plus/snapshots` 提交来源指纹和快照。同一来源重新上报已有快照会返回去重数量，旧目标版本不会覆盖新版本。使用同一项目和身份查看目标、运行、候选和迭代。关联只读取该身份已索引的 Trace，补传 Trace 后可用 `POST /v1/projects/{projectId}/observation/goal-plus/relink` 重新统计。编排关系显示在协作页，可通过确认关联的节点打开 Trace。[快照契约](../../../../apps/server/rest-interfaces/observation-ingestion.openapi.json)

客户端通过 `GET /v1/projects/{projectId}/observation/ingest/sync/manifest` 获取可访问的已上传 Skill 和当前激活版本，再从返回的 `downloadUrl` 获取固定版本的归档。设置 `OBSERVATION_OPENCODE_SKILL_DIRECTORY` 后，平台可将固定版本同步到受管 OpenCode 目录。

### 关闭 Mock 后验证平台配置

在隔离数据库上运行 `npm run observation:migrate`。保持全部 Mock 开关关闭，用项目令牌登录。可验证引导进度、设备登记、用量、模型配置和旧版故障模式目录的真实读写。

- 保存模型密钥或自定义请求头时，在所有平台实例上配置相同的 `PLATFORM_SETTINGS_ENCRYPTION_KEY`。值是 32 字节随机密钥的标准 Base64 编码。模型连接测试使用内置服务地址或 `PLATFORM_MODEL_ALLOWED_ORIGINS` 指定的逗号分隔地址来源。
- 客户端下载从 `PLATFORM_INSTALL_ARTIFACT_DIRECTORY` 读取实际发布文件。目录中的 `manifest.json` 版本为 1。`installers` 登记 `variant`、`platform`、`frameworks`、`path`，`assets` 登记 `key`、可选 `file` 和 `path`。路径相对发布目录。缺失产物返回明确的错误码。
- 文档接口接收 UTF-8。使用 `PLATFORM_PDFTOTEXT_BINARY` 指定已安装的 PDF 文本提取程序绝对路径后，也可解析含文本的 PDF。
- 在设备列表中打开 RAS 配置，修改后选择「保存并同步」。配置快照可通过该设备的心跳领取，有效期为 10 分钟。过期可从页面重新发起同步。
- 在已登记设备上配置 `DEVICE_CLIENT_URL`、`DEVICE_CLIENT_PROJECT_ID`、`DEVICE_CLIENT_ID`、`DEVICE_CLIENT_TOKEN` 和 `DEVICE_RAS_CONFIG_DIRECTORY`，运行 `node --import tsx apps/client/cli/sync-ras.ts`。每台设备使用自己的配置目录。命令校验设备身份、配置版本及校验和，原子写入对应的 `<platform>.json`，然后发送「已写入设备」回执。运行时完成加载后，可通过同一个回执接口报告 `loaded`。

### 运行实验与评分

在隔离测试库执行 `npm run observation:migrate`，启动平台后进入「实验」。创建实验时选定评测集版本和已注册的评估器。已有 Trace 评分需要为至少一个用例选择含输出的 Span。评分取 Span 的 `output`，或取 assistant、tool Span 的 `content`。启动后可在报告查看运行状态和每个用例的评分。

执行后评分由服务端配置 `EVALUATION_OPENCODE_BINARY`、`EVALUATION_OPENCODE_CONFIG` 和 `EVALUATION_OPENCODE_MODEL` 启用。前两项使用绝对路径，模型使用 `提供方/模型`。配置文件使用 OpenCode v2 的 `providers` 格式，为所选模型登记 OpenAI 兼容端点和凭据。执行以用例输入作为提示，适配器在独立进程运行，每次执行禁用工具。使用相同配置部署能领取执行任务的平台实例。

`node --test test/ST/experiment-multi-instance.test.mjs` 运行已有 Trace 评分的双实例验收。将 `EXPERIMENT_TEST_OPENCODE_BINARY` 指向实际 OpenCode v2 可执行文件，可在同一验收中运行执行后评分。测试为 CLI 启动本地确定性模型响应服务。现有实验的 REST 操作、输入、状态和结果见[评测 REST 契约](../../../../apps/server/rest-interfaces/evaluation.openapi.json)。

### 从设备运行实验并归档 Trace

平台启动时设置 `EVALUATION_DEVICE_ID` 和 `EVALUATION_DEVICE_TOKEN`。设备令牌与项目登录令牌分别配置。多实例使用同一设备绑定，共用事务库、ClickHouse 和产物存储。运行 `npm run observation:migrate` 确认已建立实验和设备命令表。

在设备上设置以下配置，再从仓库根目录执行 `node --import tsx apps/client/cli/execute-evaluations.ts`。

| 设备环境变量 | 内容 |
| --- | --- |
| `DEVICE_CLIENT_URL` | 平台 HTTPS 地址。仅本机验证支持 loopback HTTP。 |
| `DEVICE_CLIENT_PROJECT_ID`、`DEVICE_CLIENT_ID`、`DEVICE_CLIENT_TOKEN` | 项目编号和该设备的编号、专用令牌。 |
| `DEVICE_CLIENT_STATE_DIRECTORY` | 设备独占的持久目录，权限为 `0700`。设备重启后使用同一目录。客户端通过 macOS 的 `lockf` 或 Linux 的 `flock` 锁定目录。 |
| `DEVICE_OPENCODE_BINARY`、`DEVICE_OPENCODE_CONFIG`、`DEVICE_OPENCODE_MODEL` | OpenCode v2 的绝对路径、设备上模型配置文件的绝对路径和 `提供方/模型`。 |

页面创建实验，选择「执行后评分」和「设备 OpenCode」，保存并启动。设备持久保存命令后确认收件，保存执行结果后上报 OTLP。结果中的「查看 Trace」打开设备记录的执行起止时间、输出、运行编号和用例编号。等待评分时可查看报告是否已读回。没有评分时，可用报告里的错误码与定位编号查询日志。[设备 REST 契约](../../../../apps/server/rest-interfaces/device-execution.openapi.json)

设置 `EXPERIMENT_TEST_OPENCODE_BINARY` 后，`test/ST/experiment-multi-instance.test.mjs` 也会启动独立设备进程，核对项目与设备权限、命令状态、OTLP 原文回执、Span 和评分。自动测试的模型响应固定。真实模型验收使用同一客户端，通过单独配置提供方与模型。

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
4. 在 Trace 或诊断工作区发起 Agent 调试。报告保存实际 Span 及 RAS 证据，可跨实例读取和导入诊断。没有配置模型时可读取规则报告；模型诊断和 Skill 分析需要可用的模型配置与证据。调试工作台执行需要服务端 OpenCode。

隔离验收覆盖双实例修复、候选通过或失败、幂等发布、Watch Mode、报告与产物读取及调试取消。正式部署还需验证项目模型的修复质量、候选在实际 Agent 上的行为、目标运行时和采集端的 Skill 版本标记，以及多实例共享的产物路径。

### Skill、Trace 诊断和 Agent Console 的真实服务

- 关闭 `OPTIMIZATION_WORKSPACE_MOCK` 后，Skill 文件夹导入、版本和文件读取、ZIP 导出、版本验证和激活使用事务库。上传和保存新版本可用 `Idempotency-Key` 重试，原键和同一请求返回原版本。流程分析提取并保存 SKILL.md 中的有序步骤。运行记录根据调用者自己上报并已建索引的 Trace 中明确记录的 Skill 关联生成。有明确数字版本的运行可计入该版本的用量。召回判定、评测分数、企业同步和候选评估仍需相应流程提供数据。超过 2000 条 Trace 时需专用用量索引。
- 关闭 `DIAGNOSIS_WORKSPACE_MOCK` 后，从 Trace 页面发起的诊断读取当前调用者保存的快照，按规则检查 Span 数量、失败、未结束及父节点缺失，并保存报告。执行级对话、Agent 调试和评测用例的其他种类证据各有自己的接入要求。普通实验用例也可预览保存的评分和 Trace 版本，再发起同类规则诊断。所选版本已变化或不可读取时，页面会显示错误码。
- 关闭 `PLATFORM_AGENT_RUNTIME_MOCK` 后，配置上述 OpenCode 三项环境变量即可在 Agent Console 使用同一运行时。内置 OpenCode CLI 使用服务端选定的模型，禁用工具和插件。运行时不可用、取消或失败会返回对应错误码。流式返回真实完成文本及终态。首选项和最近 24 次作业保存在事务库。同一账号同时只执行一项作业。

### Skill 生成的部署与验收

关闭 `OPTIMIZATION_WORKSPACE_MOCK` 后，Skill 生成会话、设置、对话和文件跨实例保存。每次生成使用当前用户所选模型或生效的个人模型。没有个人模型时使用服务端配置的 OpenCode。个人模型使用模型配置的加密凭据和允许的请求来源。通用和运维场景使用不同生成要求。生成结果保存为可编辑的 SKILL.md。支持 UTF-8 文本附件，提交给模型的附件摘录总长有上限。 多实例部署应使用同一个共享产物存储读取附件。

在模型配置中保存 Tavily 凭据后，可为会话开启搜索。Tavily 仅接收当前请求的前 400 个字符用于搜索，附件和历史对话只作为模型输入。内置文本生成入口禁用工具授权和追问。停止操作跨实例共享，已取消的生成结果不能覆盖文件。发布同一内容返回同一版本。

### 独立 Skill 优化与 Trace 诊断对话

独立 Skill 优化会话绑定到打开时选中的版本。可查看静态检查问题、编辑优化计划，并通过已配置的模型生成草稿。采纳草稿在同一事务写入并激活新版本、清空会话草稿；会话消息和采纳结果可从另一实例读回。工作台的候选发布仍使用单独的外部验证流程。

执行诊断以当前 Trace 或子 Agent 的 Span 为证据。选中的 Span 必须属于该执行。诊断对话使用账号模型或平台 OpenCode，保存答复后才发送完成事件。客户端沿用请求的幂等键，即可从另一实例读取同一次诊断回复。

### 配置本地账号与真实评测

部署独立账号时启用 `PLATFORM_LOCAL_ACCOUNT=1`，将 `PLATFORM_LOCAL_ACCOUNT_ORIGIN` 设为平台的 HTTPS 源。每个实例使用相同的 `PLATFORM_LOCAL_ACCOUNT_ADMIN` 和共享数据库，通过 `PLATFORM_LOCAL_ACCOUNT_PASSWORD` 提供首次初始化密码。已存在账号的改密和停用使用原账号管理页面。外部身份登录的部署配置见本页末尾。

从已索引且包含完整输入输出的 Trace 可生成评测集版本。手工导入的 Skill 分数可在后续框架上报的运行中读到。质量报告显示实际记录的运行指标和已保存的轨迹评分，缺少评分的执行保留为空。评测配置重新解析和路由补齐使用已配置模型，处理失败通过状态或逐条结果返回定位编号。 上传配置文档支持 UTF-8 文本和带文字层的 PDF。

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

- 在模型设置中保存可用的模型。Skill 触发评测需要模型支持工具调用。手工保存、上传或用模型生成触发用例后，选择 Skill 版本和评测集版本，设定每条用例的执行次数与触发阈值。平台读取模型返回的 Skill 工具选择事件并据此计算结果。工作台生成的评测集使用 `should_trigger` 标记，选定后可直接发起工作台触发分析。
- 独立评测可读取当前调用者保存的 Trace 快照，也可使用配置的运行时执行后评分。Trace 重评还需要一份匹配请求场景的结果评测配置。选择已有 Trace 的灰度任务以 Trace 中记录的 Skill 版本为准；使用评测集时，灰度任务按选定的 Skill 版本分别运行并保存输出。重评失败阶段时会读取已保存输出，重新执行用例会调用固定版本的执行器。
- 普通 Trace 评分实验可从固定评测集追加用例。补扫只读取当前调用者新上报且输入与用例唯一匹配的 Trace。删除运行中的实验会撤销写入权限，待取消列表保留到原执行租约到期。删除单条用例会移除它的评分和相关反馈。
- `node --test test/ST/evaluation-specialized-native.test.mjs` 在关闭 Mock 的两个实例和隔离 PostgreSQL、ClickHouse 上验证以上接口。使用 `EXPERIMENT_TEST_OPENCODE_BINARY` 运行 `test/ST/experiment-multi-instance.test.mjs` 可补充验证独立 Agent 执行、跨实例取消和双版本灰度执行。两项验收均使用本机模型协议服务。


### 配置外部身份登录、任务模型代理和 Agent 交互

先执行 `npm run observation:migrate`，各实例使用同一套平台配置和事务库。

| 能力 | 配置与使用 |
| --- | --- |
| 组织登录 | 将 `PLATFORM_EXTERNAL_LOGIN_MODE` 设为 `organization`，将 `PLATFORM_EXTERNAL_LOGIN_ORIGIN` 设为平台的 HTTPS 源。填写 `PLATFORM_ORGANIZATION_LOGIN_URL` 和 `PLATFORM_ORGANIZATION_USERINFO_URL`。平台只向用户信息接口转发 `PLATFORM_ORGANIZATION_COOKIE` 指定的 Cookie，并使用返回的稳定用户标识。组织登录地址接收平台回跳 URL，参数默认是 `returnTo`，可用 `PLATFORM_ORGANIZATION_RETURN_PARAMETER` 指定。 |
| IDaaS 登录 | 将 `PLATFORM_EXTERNAL_LOGIN_MODE` 设为 `idaas_oauth`，配置平台 HTTPS 源。在身份提供方登记 `/v1/auth/idaas-oauth/callback` 的完整 HTTPS URL。依次配置 `PLATFORM_OIDC_ISSUER`、`PLATFORM_OIDC_AUTHORIZE_URL`、`PLATFORM_OIDC_TOKEN_URL`、`PLATFORM_OIDC_JWKS_URL`、`PLATFORM_OIDC_CLIENT_ID` 和 `PLATFORM_OIDC_CLIENT_SECRET`。提供方需支持授权码、PKCE S256、表单客户端凭据及 RS256 ID Token。用 `PLATFORM_OIDC_SCOPE` 增加 Scope，用 `PLATFORM_OIDC_ALLOWED_GROUPS` 配置逗号分隔的准入组。旧版地区准入应在租户签发令牌前执行，或映射到经确认的组策略。 |
| 任务模型代理 | 调用者先在模型配置中设置自己的活动模型，再用 Bearer 凭据调用 `/v1/projects/{projectId}/platform/task-proxy/{taskId}/start`。以 `v1/chat/completions` 或 `v1/messages` 作为转发路径，使用 `/end` 归档实际模型调用的 Trace 并取得回执。使用设备凭据时，先由对应设备确认收到同 ID 命令，再以 `PLATFORM_TASK_MODEL_DEVICE_CONFIG_ID` 指定平台操作账号的模型。 |
| Agent 交互 | 将隔离的 OpenCode V1 HTTP 服务地址填到 `PLATFORM_INTERACTIVE_OPENCODE_ORIGIN`，使用专用的 `PLATFORM_INTERACTIVE_OPENCODE_PASSWORD`。用户名默认是 `opencode`，可用 `PLATFORM_INTERACTIVE_OPENCODE_USERNAME` 设置。在 Agent Console 流和 Skill 生成会话中按提示回复提问或读取授权。超时会结束本次交互并提供日志定位编号。交互入口使用 V1 协议，内置 CLI 文本执行入口独立配置。 |

每个部署选择独立账号、组织登录或 IDaaS 中的一种账号模式。隔离系统测试通过本地 HTTPS 协议服务验证身份交换和交互，项目模型代理测试验证真实 HTTP 流式传输及 ClickHouse Trace 回读。分别运行 `node --import tsx --test test/ST/platform-external-identity.test.mjs` 和 `node --import tsx --test test/ST/platform-local-accounts.test.mjs`。正式验收使用目标租户、目标 OpenCode 服务和登记设备。
