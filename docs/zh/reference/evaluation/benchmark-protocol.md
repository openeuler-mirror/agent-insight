---
title: "Harbor Benchmark 评测协议"
description: "完整 Task 派发、客户端作答评分与结果回传。"
keywords: ["Agent Insight", "Benchmark", "Harbor", "评测协议", "任务调度"]
changefreq: "monthly"
---

## 数据集导入与执行

平台在启动时登记配置为自动导入的 Harbor 题集。工作区首次读取题集时，Storage Core 建立该工作区的只读 Case 索引。各工作区运行实验时复用同一份 Task 快照。用户自行发布共享题集仍需工作区发布权限。

平台保存完整 Harbor Task 快照，从 `task.toml` 的 `[task].name` 或任务目录名建立 Case 索引。实验按版本派发完整 Task，包括原始环境、指令和 Verifier。客户端核对摘要，使用所选 harness 和模型执行一次 `harbor run`，由 Task 定义决定作答与评分是否共享沙箱。当前派发通道支持压缩后不超过 640 KiB、解压后不超过 8 MiB 的单题包。

客户端通过产物接口上传 `answer.zip`，其中包含本次 Trial 的 `result.json`、Verifier 输出、Harbor 收集的产物及可用的轨迹。完成回调关联 Run 和归档。平台检查摘要、Task、Agent、模型和 Trial 身份，保存数值奖励与证据。单题 `reward` 在 0 至 1 时按百分制显示。对于 SWE-bench Verified，评分日志确认依赖下载超时且未生成评分报告时，Case 显示「评分失败」和原因，保留日志并排除出均分。正常完成评分且判定未通过的结果计 0 分。Case 列表按普通实验的口径展示综合、结果和轨迹得分。Benchmark 评估器归入结果类，已选的普通评估器使用本次作答的 Trace 按各自类别计分。补充评估可等待仍在上传的 Trace，直到入库或超过等待时限。

支持批跑的客户端用一个 Harbor Job 运行实验中选中的多个 Case。客户端通过平台的产物接口发出一次下载请求。平台按冻结的选题清单，把已导入的各个 Task 题包原样写入外层 ZIP 并流式返回。客户端落盘后逐题校验，全部通过后用本地路径启动 Job。平台保留逐题下载接口供旧版批跑客户端使用。

支持逐题进度上报的执行客户端在 Trial 开始时，使用该 Case 的进度回调记录启动时间。实验详情据此区分等待执行和 Trial 执行中。

通过实验向导提交的「Agent 单次执行上限」会写入 Harbor 的 `agents[].override_timeout_sec`。单题和批跑都使用此作答时限。Verifier 沿用题目自己的评分时限，平台另按环境准备、作答、评分和清理计算执行保护预算。

原始 Hub 名称仅用于匹配题集镜像规则。同一 Job 中，相同镜像复用检查和镜像准备，匹配的 Agent 配置、命令和架构复用只读挂载。每道题使用独立的 Task 环境和 Verifier 配置。每个 Trial 完成后，客户端单独发送 `harbor-trial.json`，包含核验所需的 Trial 信息、原始奖励和 Verifier 证据。客户端扫描到已完成的 Case 就发起上传。同一扫描发现的多个 Case 可同时上传，上传不受 Job 执行并行数限制。平台按 Case 写入主评分，并沿用现有分数和证据展示。支持逐题 Trace 回传的批跑客户端按 Case 关联 Trace。选有补充评估器时，每题主评分独立入库，补充评估在本题 Trace 可用后继续，超时只影响本题补充评估。Job 收尾清算尚无结果的 Case。

派题记录可以携带 Hub 来源，或本地 Verified 题集核对后的 `benchmarkKey`。执行客户端读取 `executor.yaml` 的公共下载源和对应题集的镜像规则。容器内 Verifier 通过 Harbor `--ve` 接收公共下载源设置。SWE-bench Verified 可以在准备阶段复用 SWR 镜像，并通过只读挂载加载 Verifier 的 GitCode Raw 下载规则。两条路径都保留原 Task 快照和摘要。

### 下载源与并发配置

执行客户端将 `executor.yaml` 中的 `mirrors.common` 配置传给下载工具。`pypiIndexUrl` 对应 `PIP_INDEX_URL` 和 `UV_DEFAULT_INDEX`，供 pip 和 uv 获取 Python 包；`uvReleaseBaseUrl` 对应 `UV_INSTALLER_GITHUB_BASE_URL`，供支持该设置的安装脚本获取 uv；`pythonInstallMirror` 对应 `UV_PYTHON_INSTALL_MIRROR`，供 uv 获取 CPython。

如果执行机已经安装了所需版本的 Harbor，可以在启动执行客户端时设置 `AGENT_INSIGHT_BENCHMARK_RUNTIME` 为该 Python 虚拟环境的目录。客户端核对 CLI 与 Python 包版本后，在环境检查和任务执行中复用它。

实验向导的执行并发控制单个实验同时运行的 Harbor Trial 数。每个 Trial 在客户端先运行 Agent 作答，再运行 Verifier 评分。不同 Case 的作答和评分可以同时进行。Storage Core 派发新 Case 前，会检查同一工作区内正在执行、已提交待评分等仍占用额度的 Case。`platform.local.yaml` 的 `benchmarks.scheduling.maxPendingEvaluations` 限制工作区总额度，默认 256。`benchmarks.scheduling.maxPendingEvaluationsPerUser` 限制单个用户在该工作区的额度，默认 128。达到上限时暂缓派发新 Case。

Harbor 客户端上传 Trial 结果后，平台直接校验作答归档、换算 Verifier 给出的分数并保存证据。

## 评测证据 ZIP

单题详情展示评测结果，并提供「下载评测证据（ZIP）」。平台从作答归档的 `submission/verifier/` 提取评分文件。对于只存了独立评分文件的历史记录，平台使用本次评分已登记的证据。下载包统一以 `verifier/` 为根，最多 200 个文件和 32 MiB 解压内容。

已有作答产物下载接口支持 `view=verifier-zip`。独立评分文件使用已有评测证据下载接口，传入 `view=verifier-zip&experimentId=<实验 ID>`。下载要求具有原产物访问权限。原有的目录、成员读取和预览参数仍可用于作答归档接口。

## 单题重跑

`POST /api/experiments/{id}/cases/{caseId}/retry` 创建新 Run，关联前一次 Run。客户端从原快照重新调用 Agent 和 Verifier，每次分别保留 Trial、分数、证据和链路。单项结果重评接口 `POST /api/experiments/{id}/results/{resultId}/retry` 对 Benchmark 实验返回 HTTP 409，提示使用单题重跑。

### 客户端 harness 缓存

客户端解包并核验 Task 后，在准备阶段按 harness、版本和沙箱架构查找缓存。目前提供 Claude Code 2.1.296 和 OpenCode 2.2.0，支持本地单容器 Linux Docker 的 amd64 和 arm64。缓存未命中时，同版本同架构的请求共享一次下载。npm 安装包按固定的 SHA-512 校验。Harbor 通过本次作答的 `--mounts` 参数只读挂载程序，并以 `--ak version=...` 固定运行版本。该挂载只供本次 Trial 使用。

远程 Docker、自带 Compose 或无法确定架构的任务沿用原镜像。使用固定版本的 `opencode-v2` 适配时，该镜像须预装对应版本。Harbor 的内置 `opencode` 适配可供手动执行和历史配置使用。通过目录手动执行 `answer` 时，可传入 `--harness-cache <目录>` 启用相同的缓存。

客户端提供自定义 Agent 适配 `opencode-v2`，以 `--standalone` 启动。平台在接收 Trial 时核对派发的 Agent、模型和适配器。

### 本机 xiaoO

客户端从本地 `[llm]` 读取模型；配置了 profiles 时读取已启用的 `active_profile`。执行客户端将配置文件旁已有的 `llm_secrets.json` 只读挂载到本题沙箱配置旁，由 xiaoO CLI 自行鉴权。同一沙箱内的工具可以读取这份凭据库。仅通过环境变量配置模型凭据时，客户端按配置向本题进程传入对应的模型凭据。作答成功后，Case 提交物中的 `xiaoo-response.json` 保留 CLI 最终返回的原生回复事件。

Benchmark 使用客户端已上报的 xiaoO Agent，目前是 `defaultagent`。准备阶段解析客户端安装路径和版本、核对模型选择。对于架构匹配的本地 Linux Docker，客户端将本机程序和本次任务的配置只读挂载到沙箱。在 macOS 或跨架构场景，挂载需要同版本且具备校验信息的 Linux 构建。目前随客户端登记的官方 RPM 是 0.3.0，其他版本可以在匹配的 Linux 执行机上直接使用本机程序。沙箱运行前会检查挂载程序的版本和 SHA-256。

配置取自 `XIAOO_CONFIG` 或客户端 xiaoO 的默认配置文件。客户端整理用户 Hook、MCP 配置和可解析的本地资源，合并 Insight Trace Collector，在沙箱内启动 xiaoO，并通过 `--prompt` 传入完整题目。MCP 的解释器和外部依赖需要在任务环境中可用。每次作答使用独立的会话目录，文件和命令在任务工作区执行。平台在验收归档时核对 Agent、版本和二进制来源。

对于已启用的 Hook，客户端按插件目录只读挂载，保留入口与共享模块的相对位置。放在配置目录根部的独立清单沿用按文件准备的方式。派题前准备好挂载清单，启动 xiaoO 前在题目沙箱检查命令中可识别的解释器。若 Hook 使用 Node，优先用题目镜像内可运行的 `node`，也可复用客户端架构匹配的 Linux 可执行文件。每题无需安装 npm 或 pip 依赖。插件内部动态启动的程序仍需在沙箱可用。

以 `/命令名 参数` 开头的题目会匹配客户端 `~/.xiaoo/commands/<命令名>.md`，支持指向插件模板的文件链接。匹配后按 xiaoO 交互端规则去掉 Markdown 文件头，将正文与参数用空行连接，通过单次 CLI 交给实验选定的 Agent。普通题目和未登记的命令按原文执行。xiaoO 0.1.0 的单次 CLI 不提供交互端的 `command.before` 事件；依赖该事件的插件流程仍需要支持命令上下文的入口。

### 本机 OpenCode

向导沿用客户端发现并上报的 Agent 和模型，例如 OpenCode 的 `build` 和 `plan`。Agent 在沙箱内沿用自身权限，评估器按题目要求评分。选定 Benchmark、主机、模型和题目后，环境准备才检查 Docker、运行时和所选 Agent 能否用于该执行环境。实验保存客户端的原始 Agent 和模型标识。派发时，平台为 OpenCode 选择内部的 `opencode-host.<Agent ID>` 派题标识。客户端重新解析本机程序、Agent 定义与模型连接，并在准备阶段检查沙箱挂载配置。

挂载版 OpenCode 沿用宿主配置的 `websearch.provider`。宿主显式关闭搜索或未配置时，沙箱关闭 `websearch`，避免非交互执行等待首次搜索确认。`webfetch` 仍受原有权限控制。Harbor 的 `disable_web_search` 生效时，沙箱同时禁用 `websearch` 和 `webfetch`，该策略要求 OpenCode 版本至少为 2.0.29。

每个 Harbor Trial 在题目沙箱中以 `--standalone` 启动 OpenCode。客户端优先挂载兼容的本机程序，否则获取并缓存相同版本和架构的 Linux 发行包。沙箱内校验实际版本，并为每题分配独立的会话和可写状态目录。

客户端从 OpenCode 的已解析配置准备只读副本，包括 Agent、命令、权限、Skill、插件和本地 MCP。引用 `@opencode-ai/plugin` 的本地插件复用客户端已安装的包及其 SDK 依赖。插件入口仍须兼容所选 OpenCode 版本。沙箱原生运行这些工具。MCP 工作目录为本题，插件和 MCP 程序可以直接读写本题文件并启动命令。发送作答请求前，客户端在沙箱内确认所选 Agent 已注册、配置的本地插件已加载且启用的 MCP 已连接，也会检查 OpenCode 报告的其他插件加载失败。检查失败时结束本次作答并报告组件名称。作答日志记录实际工具清单，客户端将 Harbor 生成的 ATIF 转成 OTLP 并关联到该 Run。

OpenCode 的显式 `websearch` 设置也会随配置进入沙箱。OpenCode 2.x 没有默认搜索服务：配置里不写 `websearch` 时，Agent 第一次调用网页搜索会弹出服务选择表单，无人值守运行会取消表单，这次搜索失败，答完后 CLI 仍以退出码 `1` 结束。交互式客户端曾经保存的服务选择留在它自己的本地状态中，每题的新会话目录无法复用。

需要网页搜索的评测（如 GAIA）应在执行机的 OpenCode 配置中固定一个沙箱可用的服务：

```json
{ "websearch": { "provider": "exa" } }
```

OpenCode 2.2.0 内置的服务为 `exa`、`firecrawl`、`parallel` 和 `tavily`。`exa` 不配 `EXA_API_KEY` 时使用 Exa 公开的 MCP 接口（`https://mcp.exa.ai/mcp`），沙箱能访问外网即可；其余服务需要各自的 API Key（`FIRECRAWL_API_KEY`、`PARALLEL_API_KEY`、`TAVILY_API_KEY`），且须在沙箱中可用。题目无需网页搜索时，可设为 `"websearch": false`。OpenCode 1.x 用环境变量 `OPENCODE_ENABLE_EXA=true` 直接启用 Exa，2.x 不再读取该变量。

题目以本机已配置的 `/命令名 参数` 开头时，客户端读取 Markdown 或 JSON 命令定义，展开纯文本模板，并按命令指定的主 Agent 作答。命令可用 `$ARGUMENTS` 接收参数。模板中的 Shell 展开、位置参数、后台子会话或切换模型会在作答前报错。

准备题目环境时，客户端把指向同一 OpenCode 配置目录内普通 Markdown 文件的命令链接按原名复制到沙箱。失效或越出配置目录的链接会记录在客户端日志中。题面明确调用该命令且没有可用定义时，环境准备会显示命令名和失败原因。

### 可靠性扰动

派题时可以附带 `reliability` 请求：`{"condition": 条件, "perturbTools": [工具名], "maxInjections": 次数}`。其中 `condition` 必填，取 `normal` 或某个扰动名，例如 `tool-timeout`、`text-envelope`；`perturbTools` 默认 `["*"]`；`maxInjections` 默认 1。命令行通过 `dispatch` 或 `dispatch-bundle` 的 `--reliability '<JSON>'` 传入，请求原样写入 `request.json`。目前只支持挂载运行的本机 OpenCode v2，其他 Agent 带上该请求会在作答前报错。

作答时，客户端改用 `reliability.agents:ReliableOpenCodeMounted`，通过 `--ak` 传入条件、规则和作答时限。配置 Agent 时限覆盖值时，看门狗和 Harbor 使用同一时限。配置阶段，Agent 在题目沙箱里启动 hook 服务。沙箱需要有 `python3`，缺少时由 Harbor 补装。扰动 bridge 作为最后一个插件加载，并和用户插件一样由清单检查确认已加载。扰动只作用于主会话：执行前拒绝时，工具不执行，模型读到注入的错误信息；执行后替换时，匹配模型可见的文本结果。OpenCode Code Mode 的内层工具回调保留调用记录，替换只匹配外层 `execute` 的结果。每个模型可见的工具结果在发给模型前按指纹上报一次。

`benchmark.py reliability-catalog` 输出扰动目录：大类、各大类的默认小类、默认参数；其中 `version` 是全部内容的摘要。

提交物增加 `submission/reliability/`，包括 `hooks.jsonl`、`reliability-hook-settings.json` 和 `summary.json`。`summary.json` 还包含计算指标所需的输入：`tools`、`complete` 和 `agentSeconds`。`run.json` 增加 `reliabilityEvidence`，字段有 `strict`、`decided`、`applied`、`modelFeedbackConfirmed` 和 `providerErrors`。`receive` 从 `summary.json` 返回当前证据，过滤 `rules` 和历史归档中的 `confidence` 字段；请求带 `reliability` 而提交中缺少证据时，`receive` 拒收。可靠性运行的 Trial 带有异常时，如果 `result.json` 中 `exception_info.policy.has_valid_reward` 为 true（Harbor 照常评分的错误，如 `AgentTimeoutError`、`NonZeroAgentExitCodeError`），作答和接收都照常进行，按 Verifier 的分数计入；可靠性看门狗在答题到期时终止了本次 Agent 进程，而 Harbor 记录为可重试的服务异常时，平台核验同一 Trial 的停止事件与进程号，保留 Verifier 已给出的分数。限时未作答的 0 分计入正确率，具有严格扰动证据的 0 分也计入鲁棒性。`benchmark.py task-budgets --dataset-version <版本> --task <题目>…` 输出各题 `task.toml` 声明的作答预算和评分预算。每次干预都已施加、改动确实进入了下一次模型请求、并且 bridge 没有丢失 hook 服务时，`strict` 为 true。替换类扰动的结果超过 1000 行或 32 KiB 时不施加：Agent 会在模型读取前截断过长的工具结果（OpenCode 2.2.0 为 2000 行或 50 KiB），改动无法原样进入模型请求。这次调用记为 `intervention.skipped`（写明扰动方法、实际行数和字节数、上限），不计入干预次数，扰动顺延到下一次符合条件的调用。这个上限是平台统一的默认值，不随 Agent 变化。设计见 [Harbor 评测链路的可靠性扰动](../../../../design/reliability/agent-ras/harbor-reliability-perturbation.md)。

轨迹完整性要求有可解析的轨迹和最终回复，且看门狗未终止作答。工具使用一致性和操作顺序一致性也接纳达到作答时限的基准运行，使用截至停止时记录的工具序列。平台根据 Harbor 的作答超时类型或同一 Trial 的看门狗停机证据确认时限，无法取得工具记录的运行不参与比较。对于 OpenCode CLI 退出码为 1、日志输出正常且 Harbor 分类为普通非零退出的可靠性运行，可用 `reliability/opencode-completion.json` 确认同一主会话在作答期间成功结束，最终消息以 `stop` 收尾，且 CLI 没有报告错误。此时轨迹可参与 TRAJ_D 和 TRAJ_S。原始退出码和 Verifier 评分仍保存在原有记录中。

**平台字段**

- **创建**：`POST /api/experiments` 的请求体带 `reliability: { classes, conditions? }`。`conditions` 是所选小类名称的数组，每个所选大类至少包含一个小类。省略时使用大类的默认小类。平台按扰动目录校验后写入冻结配置 `runConfig.reliability`，包含 `catalogVersion`、`classes`、`conditions`（小类 → 大类）、重复次数、干预参数。每个"题 × 条件 × 重复"对应一个 ExperimentCase，记录在 `reliabilityCondition` 和 `reliabilityRepeat` 两个字段中。
- **派题**：`agentConfig.reliability` 带上条件和 `catalogVersion`。
- **环境检查**：执行上下文带 `experiment.reliability.catalogVersion`，客户端必须一致。
- **接收**：证据写入 `BenchmarkCaseRun.reliabilityEvidenceJson`，`summary.json` 和 `hooks.jsonl` 登记为 `kind = reliability` 的评分证据。
- **查询**：`GET /api/benchmark/v1/experiments/{id}` 和实验详情接口都返回 `reliability` 指标摘要以及每行的条件与证据，并支持 `condition`、`class` 筛选。`GET /api/benchmark/reliability/catalog` 返回扰动目录。指标口径见[平台侧设计](../../../../design/reliability/agent-ras/harbor-reliability-platform/phase1-requirements-analysis.md)。

**Agent 原始输出**：OpenCode 运行的提交物带 `submission/agent/opencode.txt`（OpenCode 的完整 JSON 输出）和 `submission/agent/opencode-server.log`（OpenCode 自身日志，作答结束后从沙箱会话的数据目录复制出来，复制不改变 OpenCode 的退出码），均登记为 `kind = agent` 的评分证据。客户端收入时把名称含 KEY、TOKEN、SECRET、PASSWORD 的环境变量值替换为 `[REDACTED]`。超过 4 MiB 时只保留末尾的完整行，文件名分别为 `opencode.tail.txt`、`opencode-server.tail.log`。`receive` 只接受这四个文件名。OpenCode 以非零码退出时，错误信息开头写明它输出的最后一条 `error` 事件的类型和原因。

### Harbor Benchmark 链路跟踪

选择 ATIF 上传的客户端在作答结束后上传链路。输出 ATIF 的 harness 从 Harbor 的 `agent/trajectory.json` 读取记录，脱敏后用官方 `harbor-atif2otel` 0.1.1 转成 OTLP Protobuf，需要 `uv` 和 Python 3.12 或以上。总耗时取自本次 Trial 的 Agent 作答起止时间，并覆盖所有带时间戳的步骤。缺少作答起止记录时，按已记录的步骤时间计算。xiaoO 在有 Python 3.10 或以上的任务沙箱中加载 Insight 的 xiaoO Collector。Collector 沿用既有 Hook 采集用户消息、模型调用和工具调用，从模型完成 Hook 读取实际输入、输出和总 Token 用量，在会话结束时将 OTLP JSON 写入 Trial 的 Agent 日志目录。Harbor 把文件交给客户端，客户端设置单题会话键、脱敏并放入上传队列。两条路径均由客户端使用实验所属用户的 `AGENT_INSIGHT_API_KEY` 向现有的 `POST /api/ingest/otel/v1/traces` 上传。作答被拒收、没有提交物时，客户端仍上传 Trial 中 `agent/trajectory.json` 的 ATIF 轨迹。链路晚于 Case 收尾才被平台接收时，平台在收到“已接收”状态时补上 Case 与执行的关联，不覆盖收尾时已写入的关联。 [Harbor 官方插件说明](https://docs.harborframework.com/plugins/existing-plugins#atif-to-opentelemetry)

转换进程优先使用客户端 PATH 中的 uv，并在用户的 `~/.local/bin` 中继续查找。

OpenCode v2 的任务正文取自原始用户输入。Trace 详情按模型轮次列出该步发起的工具调用；仅调用工具的轮次会显示工具名称。Agent 根节点单独展示。

上述客户端上传的链路以 `harbor:<runId>` 作为会话键和生成 Trace ID、Span ID 的种子。客户端在本地缓存待上传数据，网络错误或临时服务错误会重试。采集入口确认接收后，客户端通过现有执行进度接口回传关联。链路入库后，可在 Case 的「执行进度 → 客户端作答与评分」查看 Trace ID 并打开本次作答的主链路。列表、详情和复制按钮使用去掉内部前缀的运行 ID。缺少链路文件、缺少密钥或转换失败会显示独立状态。仍可接收回调的作答记录可以补上迟到的链路引用，已有的执行阶段、终态和完成时间保持不变。重跑 Case 产生新的作答与链路，历史 Trace ID 不能绑到新一轮。已入库并关联到 Case 的旧 OpenCode 链路仍可查看。旧格式的上传和关联入口已下线。

经 Harbor OTLP 上传的 Trace 使用原始 harness 上报的 `gen_ai.agent.name`、`agent.name` 或 `witty.agent.name`。主 Trace 使用根 Agent 的名称，调用记录优先使用自身或父级 Span 中的名称；未提供名称时显示 `unknown`。Harbor 仍作为框架来源，`opencode-v2` 等接入标识不参与替代原始 Agent 名称，普通实验的名称解析保持原有行为。

已入库的 Harbor Trace 可运行 `npx tsx scripts/benchmark/repair-trace-agent-names.ts` 修正。工具读取当前 `AGENT_INSIGHT_HOME` 和 `DATABASE_URL`，根据保留的原始 OTLP 事件更新名称、Agent 关联、筛选字段和会话中的 Agent 名称。写入前自动备份 SQLite 数据库，并输出备份路径。缺少原始事件或用户不匹配的记录跳过，消息内容、执行指标、Trace 标识及实验关联保持原值。

### JiuwenSwarm 沙箱执行与原生链路

客户端从个人版安装读取 `workswarm` 版本，在任务镜像中探测 Linux 虚拟环境。兼容时只读挂载；需要兼容构建时，按版本、架构和构建定义复用执行机本地缓存。每题从配置快照初始化独立可写的数据目录，使用客户端 Skills、扩展和 MCP 配置，执行时注入所选模型连接。 题目沙箱保留原有 PATH。个人版 CLI 使用绝对路径启动，已配置的本地 stdio MCP 仍可使用其虚拟环境中的命令。

Harbor 在题目沙箱内启动 `jiuwenswarm-process --run-json`。每次作答初始化独立会话，将题目的工作区绑定为当前项目，使用 JiuwenSwarm 原生文件与命令工具。当前适配支持单 Agent，任务额外指定的 Skill 和 MCP 暂未接入。[运行环境准备](../../how-to/evaluation/benchmarks/deploy-services.md#在任务沙箱运行-jiuwenswarm)

沙箱内的观测扩展将 LLM、工具和 Agent Span 通过本地 OTLP 接收器写成 `jiuwen-trace.otlp.json`。Harbor 收回日志后，Insight 客户端脱敏并通过现有 OTLP 接口鉴权上传，沿用上传队列和重试机制。客户端用原始 OTLP Trace ID 核对上传回执，再通过 `jiuwen-<traceId>` 将链路关联到本次 Run。平台完成入库后可查看链路。链路上传独立于评分，重跑使用新链路。

### 运行时序

```mermaid
sequenceDiagram
    participant I as Insight 平台
    participant C as 所选客户端
    participant H as Harbor
    I->>C: 派发 Run、完整 Task、Agent 和模型
    C->>H: harbor run
    H->>H: 执行 Agent 和原包 Verifier
    H-->>C: Trial 结果、证据与日志
    C->>I: 上传归档并确认完成
    I->>I: 校验身份和摘要，保存分数
```

### JiuwenSwarm 企业版 Harbor Agent

`jiuwenswarm-enterprise` 使用客户端配置中已授权的企业 Agent，在 Case 准备阶段通过独立会话检查或启用该 Agent 的 Rail。随后新建正式作答 WebSocket 会话，通过桥接租约将该会话绑定到一次 Harbor Trial。客户端先检查会话所在执行节点是否启用了新版 Rail，再把题目作为首条聊天消息发送。首轮模型调用前，Rail 通过工具桥向客户端发起绑定校验。客户端核对本题沙箱读回的随机值并删除校验文件，Rail 收到确认后放行模型。

评测会话只向模型展示企业 Agent 已启用且可桥接的工具。支持同名 `read_file`、`write_file`、`edit_file`、前台 `bash`、`grep` 和 `glob`。搜索在本题沙箱内执行，Trace 保留原工具名。搜索需要 Python 3；内容搜索优先使用 ripgrep，缺少时使用 GNU grep，此时类型过滤和跨行搜索不可用。文件工具处理 UTF-8 文本，`edit_file` 需要任务镜像包含 `python3`。工具请求只交给当前 Trial 的 Harbor 环境。评测会话使用其他工具时结束本轮。普通会话继续由企业版原生工具执行。断桥时，Rail 结束评测会话，客户端将本次作答标为执行失败。

工具调用使用企业运行时的调用编号。客户端在回传结果前将其写入本次 Trial 的 SQLite 执行记录。收到同一编号的重放请求时返回原结果。若执行已开始但记录中没有最终结果，则结束本轮，避免二次写入。[企业版部署配置](../../how-to/evaluation/benchmarks/deploy-services.md#配置-jiuwenswarm-企业版-harbor-agent)

企业版 AgentServer 加载 Insight 的 JiuwenSwarm 观测扩展后，原生 Span 通过 OTLP 进入链路跟踪列表。Harbor 执行端回传企业会话 ID 和正式作答请求 ID。平台使用现有会话索引定位候选 Trace，再匹配同一用户、同一请求的已完成根 Span。单题详情关联正式作答 Trace。预检通过工具桥完成，不生成聊天轮次。

### 指标显示定义

在每道题的 `task.toml` 的 `metadata.insight.metrics` 中按原始指标名声明显示规则。导入时将定义保存在题目公开引用中，与任务快照一起固定。

```toml
[metadata.insight.metrics.reward]
label = "判定结果"
format = "boolean"
trueValue = 1
falseValue = 0
trueLabel = "通过"
falseLabel = "未通过"

[metadata.insight.metrics.accuracy]
label = "准确率"
format = "percentage"
scale = 100
precision = 1
```

`format` 支持 `number`、`boolean`、`percentage`。判定格式要求声明不同的 `trueValue`、`falseValue`，只有精确匹配时才显示对应结论。数值可设置 `scale`、`precision` 和 `unit`，例如原始比例 0.85 乘以 100 后显示 85.0%。Harbor 评估器卡片的标题栏显示评测结论和百分制本题得分。用于百分制得分的 `reward` 行会省略，其余指标直接显示在卡片内。缺少显示定义时，指标沿用原名称和数值。显示映射按导入时的任务快照生效，仅影响展示。
