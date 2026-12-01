---
title: "数据与控制流"
description: "说明 Agent Insight 从数据接入到评测、Skill 生成和优化的数据流及控制流程。"
keywords: ["Agent Insight", "数据流", "链路接入", "评测流水线", "Skill 优化"]
changefreq: monthly
---

<a id="数据与控制流"></a>
> 两个视角：（1）分析器从页面/组件入口点出发，沿 React 调用图追踪出的前端流程；（2）从 API 路由处理器和引擎入口函数重建出的后端流水线。前端追踪使用真实的调用边；后端流水线则是从入口点 + 调用图与命名推导而来（确切的内部调用边可能有所不同——在需要时请核对源码）。

## Entry points

### 实验第二步环境准备

```text
第二步下一步 → 表单校验 → 固定当前数据集/主机/Agent/模型/参数/Case 范围
  → 创建或复用环境任务 → 现有客户端指令通道
  → 独立进程调用数据集 checkEnvironment
      ├→ 人工问题 → needs_action → 底部提示 → 用户配置后再次点击下一步
      ├→ 已满足 → ready → 刷新执行目标 → 自动进入第三步
      └→ 自动准备 → prepareEnvironment → 复查 → ready 或明确问题
```

选择主机或修改字段本身不触发检查。准备期间第二步字段与导航锁定；纯已有 Trace 评测直接跳过，仍重新执行 Agent 的 Skill A/B 不跳过。长编译不阻塞客户端心跳，进度和结果沿原控制通道回报；同上下文任务去重，共享组件复用安装锁。断连或重启通过本地任务记录核对，不由页面关闭推断安装取消；最终开始执行仍保留原有能力与 Profile 校验，不在第四步自动安装。

### 实验取消与本机停服

```text
停止并删除 → 校验归属 → 同事务持久化删除标记 / 取消目标
                         ├→ 本地 AbortSignal → 模型请求 / Agent 子进程
                         ├→ 客户端 CANCEL_EXPERIMENT_RUN → 指定 Run
                         └→ Evaluator cancel → 指定容器 → 释放镜像使用保护
                    后台对账 → 全部确认退出才完成取消

evaluator.sh stop → 与启动互斥 → 持久化停止标记 → 关闭 Controller
                   → 再次扫描作业 → 定向清理容器 → 可选清理登记镜像

evaluator.sh images {list|purge} → docker exec 当前 Controller（部署 Catalog/配置）
                                → manager.sock 镜像池互斥 → 空闲自有 Case 镜像
                                → 归属记录与 Docker 引用检查 → 旧受管 Runtime

evaluator.sh start → 新 Controller 通过 Doctor → 同一 Runtime 清理策略（失败只警告）
```

本地取消检查周期 500ms，后台取消对账周期 3 秒，页面待确认列表每 5 秒刷新。轮询不是等待实验自然结束；收到信号后立即请求退出。删除最后一个有效 Case 时，同一事务会将实验标记为已删除并关闭监听；Case 删除响应将此状态返回页面，以便跳转实验列表。后台对账也会收敛此前遗留的普通及 Benchmark 零 Case 实验。仍有有效 Case 时，Case 取消确认后 Benchmark 推进下一 Case，普通实验重新结算；没有有效结果不能判成功。新派发、重试、出队、恢复和回调均检查删除/取消状态。

本地执行记录不按超时擅自过期：平台进程崩溃可能留下尚未确认的执行或子进程，重启后仍显示待确认，需要运维核对。远端离线则自动重发取消指令；旧客户端明确拒绝停止指令时保留待确认并提示升级，在客户端进程重启后再重发，避免每轮对账重复投递。首版不自动推断“心跳消失等于任务已死”，也不提供批量抹除未确认记录的入口。

评测机停服不默认取消全平台实验；本机终止结果通过持久化日志在服务恢复后补报，远端 Agent 通过平台实验删除单独停止。镜像清理与平台结果的逻辑删除互不等同。在线镜像命令不新增 HTTP 管理接口，由正在运行的 Controller 执行，不直接并发改写 `image-pool/state.json`。Runtime 清理只删除同 daemon、同数据卷登记的已确认旧镜像，保留当前 Catalog 引用与 Image ID、容器引用及归属/操作不确定项，按 Image ID 非强制删除，避免标签改写时误删新镜像。
| Entry | File | Kind |
|---|---|---|
| `POST` ingest upload | `src/app/api/ingest/upload/route.ts` | HTTP |
| `POST/OPTIONS` OTel | `src/app/api/ingest/otel/v1/{logs,metrics,traces}/route.ts` | HTTP |
| `POST` agent run/stream | `src/app/api/agent/{run,stream}/route.ts` | HTTP |
| `POST` trajectory eval | `src/app/api/eval/trajectory/run/route.ts` | HTTP |
| `GET` experiment Trace candidates | `src/app/api/experiments/traces/route.ts` | HTTP |
| `POST` grayscale tasks | `src/app/api/debug/grayscale-tasks/[taskId]/route.ts` | HTTP |
| `POST` skill-generator chat | `src/app/api/skill-generator/chat/route.ts` | HTTP |
| `POST` skill-opt chat | `src/app/api/skill-opt/chat/route.ts` | HTTP |
| `POST` fault diagnosis | `src/app/api/fault/diagnosis/stream/route.ts` | HTTP |
| `POST` benchmark experiment / run | `src/app/api/experiments/route.ts`、`src/app/api/experiments/[id]/run/route.ts` | HTTP |
| `Claude Code OTel logs` | `src/app/api/ingest/setup/route.ts` | 客户端 OTel 配置 |
| `AcTrail otel-http setup` | `src/app/api/ingest/setup/actrail-setup.ts` | 已安装 AcTrail 的导出插件配置 |
| `TRAE VS Code plugin` | `scripts/trae-collector/src/extension.ts` | VS Code 插件采集 |
| `WittySkillInsightOtelPlugin` | `scripts/opencode_plugin_otel.ts` | 客户端插件 |

## 实验并发与资源调度

普通非 Skill、非 FI 的 Trace 生成与 Benchmark 使用创建时冻结的 `executionConcurrency`，默认 1。普通实验按 Case 有界并发执行每轮重试；数据库事务领取 Attempt 并校验同 Case 活动尝试和实验总活动数，迟到结果不能覆盖更新的活动尝试或已取消实验。整个生成批次结束后才进入既有通用评估池（每进程共享 4 条结果行）。

Benchmark 在同一事务中领取 pending Case、校验实验执行额度，以及全平台和每用户执行中或尚未完成评测的 Case 数量上限。执行器提交终态后释放执行额度并补位，评测独立持久化到 Evaluation/Outbox。平台按评测服务地址及用户预留名额，Controller 再通过串行化接收和持久化 accepted 状态防止同时请求超卖。接收未知保留名额，用同一 Run 和摘要重试；资源等待不触发 queued 的 300 秒失败。

镜像候选从持久化 Case 状态生成，全服务准备窗口最多为 `config/benchmark/evaluator.yaml` 的 `maxConcurrency + 1`。平台通过现有 `POST /api/v1/evaluations` 的 `prepare-images` 操作下发全量 `windows`（含 Case ID），Controller 原子替换窗口并保存全局 revision，拒绝迟到消息，重启后重新对账。镜像按需就绪后才接收评测，正式任务硬保护与准备窗口软保护分开管理。

客户端为普通 Case 隔离临时目录，Benchmark 继续使用每 Run 的工作区。活动进程与取消上下文按 Run 管理，长轮询收取命令不再等待普通 Case 完成。`components.concurrent-execution/v1.ready` 用于拒绝将大于 1 的并发下发到旧客户端；Skill/FI 保留原有互斥。

配置和部署方式见 [Benchmark 安装指南](../../how-to/evaluation/benchmarks/deploy-services.md#54-评测并发与-case-数量上限)。

## 前端流程（分析器追踪）
静态分析器从 10 个页面/组件入口出发跟踪调用边。其中最大的几个：

| Entry | File | Modules touched | Project fns |
|---|---|---|---|
| `Dashboard` | `components/eval/Dashboard.tsx` | components, lib, app | 47 |
| `GrayscaleEvaluation` | `app/(main)/skill-eval/grayscale/page.tsx` | app, lib | 30 |
| `PlaygroundPage` | `app/(main)/skill-generator/page.tsx` | app, lib | 12 |
| `TrajectoryEvalCenter` | `components/eval/TrajectoryEvalCenter.tsx` | components, lib | 34 |
| `AgentTraceView` | `components/observe/AgentTraceView.tsx` | components, lib, scripts, app | 37 |
| `BatchEvaluation` | `app/(main)/skill-eval/_batch/page.tsx` | app, lib, components | 6 |
| `SkillOptimizePage` | `app/(main)/skill-opt/[name]/[version]/page.tsx` | app, lib | 7 |
| `AgentDatasetCenter` | `components/AgentDatasetCenter.tsx` | components, lib | 22 |

通用形态：页面/组件拉取 context hooks（`useAuth`、`useLocale`、`useTheme`），调用 `apiFetch`（`src/lib/client/api.ts`）请求某个路由处理器，然后运行本地的纯转换函数（评分/格式化辅助函数，如 `compositeScore`、`calculateAbScoring`、`formatTokens`、`normalizeConfig*`）。示例——A/B（灰度）页面：

Version Analysis reuses the same `Tag` / `ExecutionTag` tables. `/api/observe/version-analysis/compare` returns a de-duplicated global `summary`, per-version aggregates, and question facets; user, agent, framework, time-window, and root-only filters apply globally. For all selected traces, the service batch-loads successful `ExperimentEvalResult` rows for `preset-agent-task-completion`, orders them by `updatedAt`, and keeps the newest effective score (`humanScore ?? score`) for each `ExperimentCase.executionId`; only legacy cases without an execution ID use `taskId` fallback. Traces without such a score remain in the coverage denominator. `questionKey` only narrows the per-version comparison data for single-question drilldown. `/api/observe/version-analysis/tags/:tagId/traces` returns trace details for one version tag and uses the same global filters except the comparison question drilldown.

以上表读取是 legacy 路径。core 模式从新 Trace、标签和 `list_view` 当前选中结果复用相同聚合；真实 actor 决定范围，管理员也不混入其他 owner 的版本数据。native/legacy alias 通过私有 canonical Trace 身份关联，内部字段不进入公开版本 DTO；结果读取后重新核对 Trace 可见集合，来源删除或撤权不能靠旧快照继续展示。core 路径不读取旧 Tag、Execution、Session 或实验结果表。

```mermaid
flowchart TD
    GE["GrayscaleEvaluation (page)"] --> useAuth
    GE --> apiFetch["apiFetch → /api/debug/grayscale-tasks"]
    GE --> calc["calculateAbScoring"]
    calc --> compositeScore
    calc --> capabilityScore
    calc --> applyCostCoupling
    calc --> gradeFor
    GE --> scoreTierFromComposite
```

## 后端流水线：接入（agent run → Execution 记录）

接收缓存回收由 `runtime-cleanup` 后台扫描器负责。默认正常 7 天策略需要明确结束和成功持久化记录；异常、未处理或失活记录默认按最后实际接收时间保留 7 天。扫描和聚合重试不刷新接收时间，仍有新上报的会话所需的跨日期片段继续保留。历史文件能确认会话归属和安全目录时，以 mtime 作为接收时间的保守替代，按异常保留期回收；所有权不明、超出有限读取预算而不能核实的超大历史文件跳过。消费者与清理操作必须协调，不能用 EOF checkpoint 或 `.processed` 名称代替落库成功凭据；迟到数据在已清理会话中保留原始缓存，并禁止以缺少历史内容的聚合结果覆盖原 Trace。

`readCleanupConfig` 在调度器启动时读取配置并保留代码兜底值，`.env.example` 只作为部署模板。`createCleanupSweep` 将日志保留天数、轮转时间 / 大小、总量目标、临时 HOME 期限及接收缓存期限传给对应扫描器；调度器使用同一配置中的启动延迟、轮次间隔、分批操作数 / 时间 / 读取预算。数值非法或低于下限时回退默认，超过上限时截断；异常期限至少等于正常期限，日志总量目标至少等于单文件轮转阈值。改动实际环境配置后需重启。日志清理只使用文件元信息和小型控制文件，执行 rename / unlink，不读取日志正文或生成压缩文件；旧 `.gz` 归档继续按相同期限和容量规则回收。

扫描来源来自 OTel consumer registry，另包含 Jiuwen spool；每个来源单独隔离失败并交替推进。已清理会话的小型身份元数据和去重索引继续保留，仍随会话数量增长；有限读取、分片与过期策略针对大内容缓存，不能解释为所有磁盘占用固定上限。接收状态与轻量清理记录用于文件回收，不删除 Session / Execution / 评测 / 诊断数据，也不运行数据库归档或 VACUUM。日志扫描只处理登记的应用日志名称，容量回收每次保留最多 256 个最旧候选，再逐个复查删除；1 GiB 为每轮软目标，轮次之间活动日志可能超出目标。1 MiB 为每片内容读取预算，少量锁与状态元数据读取另计。过期进程锁恢复用独占 `.reaping` 标记串行化，恢复中崩溃会保留该标记并拒绝自动抢占，需人工核查后处理。临时目录仅匹配平台 `.opencode-runtime/<user>/isolated-home-*`，同时验证同主机服务 PID 与子进程组已退出，跳过符号链接目标和未知所有权目录。


源码生产启动在确认端口释放后，通过 `scripts/stop-orphan-trace-consumer.cjs` 检查共享 Trace spool 的 `consumer-owner.lock`。只有锁指向本项目 `.next/standalone`、且该进程已不监听端口时才终止残留进程；Linux 已退出但尚未回收的僵尸进程只清除其遗留的消费锁。其他归属或无法核实时启动失败。新服务随后取得消费锁，默认以 `AGENT_INSIGHT_OTEL_CONSUMER_START_MODE=live` 处理本次启动后新收到的数据；设为 `resume` 才按原 checkpoint 补处理积压。

`live` 的截止点在每次消费者启动时确定，以服务端接收时间识别新输入，不按客户端 span 时间截断。静止历史不主动触发聚合；旧会话有新上报时，仍聚合它尚存的完整历史。启动不逐文件重置 checkpoint、不全量读取历史 JSONL；新接收通知与后台分批发现负责唤醒会话。普通进程重启同样建立新截止点，因此尚未完成且没有后续上报的历史不会自动恢复；需要恢复时应显式配置 `resume`，且原始缓存必须仍存在。

Trae IDE 通过 VS Code 插件内置的 Hook 系统采集运行数据：Hook 脚本监听 session-start、pre-tool-use、post-tool-use、prompt-submit、stop、subagent-detect 等生命周期事件，将事件序列化为 JSONL 写入本地 spool 目录；插件内的 `UploadEngine` 按 checkpoint 增量消费 spool 文件，经内容截断后 POST 到 `/api/ingest/upload`。服务端通过 `traeAdapter` (`FrameworkAdapter`) 的 `extractSkills` 从 TRAE 特有 interaction 格式中提取 Skill 调用，再经 `saveExecutionRecord` 统一落库。

Hermes setup 现在安装仓库内置的 `scripts/hermes_agent_insight_plugin.py`，运行时目录为 `$HERMES_HOME/plugins/agent_insight_hermes/`。插件直接消费 Hermes lifecycle hooks，用 Python 标准库为每个已完成 span 生成 OTLP/HTTP JSON delta payload；LLM/API/tool/subagent spans 共用 root trace，并通过 `hermes.session_id`、`hermes.parent_session_id`、`hermes.root_session_id` 保留归属；root span 还会写入 `hermes.profile.name` 和 `hermes.agent.name`，profile 名优先从 Hermes 运行态 `HERMES_HOME` 的 `profiles/<name>` 路径推断；active profile 为 `default` 时聚合成 `hermes`，其他 profile 聚合成同名 root `Execution.agentName`。每个 delta payload 先原子写到 `~/.agent-insight/data/hermes-otel-spool/`，成功上报后删除，retryable failure 按指数退避；服务端 OTel trace spool 按 session 累积事件，聚合时重读该 session 已收到的全部 span，再用当前聚合快照替换存储记录。状态日志写入 `~/.agent-insight/logs/hermes-plugin.log`。平台 Hermes trace adapter 将 child interactions 标为 `role=subagent`，随后复用 `buildAgentCallTree` 与 `deriveSubagentExecutions`；child Execution 投影 self-only 的结果、模型、token、latency、调用统计和 skill，root 继续表示整棵 trace 总量。setup 只管理 `agent_insight_hermes`，不会更改 `hermes_otel` 等其他插件的启用状态或配置。OpenCode 式原生事件/snapshot API 保留为 exporter 备用方案，当前不新增第二条后端写入链路。
客户端 agent（OpenCode 插件 + uploader、Claude Code 官方 OTel logs、TRAE VS Code 插件 + uploader、CodeAgent 同名 OTel wrapper、Hermes `agent_insight_hermes` 插件、LlamaIndex `agent_insight_llamaindex`、OpenClaw watcher、AcTrail 官方 `otel-http` 插件、OTel SDK、Langfuse Python SDK）将运行数据推送到接入路由。平台将原始 session 规范化为一棵 `Execution` 树。OpenCode uploader 优先读取正式 `~/.agent-insight/client/config.json` 的 `clientId + deviceCredential`，但只在该配置的 `insightBaseUrl` 与当前 `AGENT_INSIGHT_HOST` 归一化后完整服务基址相同（协议、主机、端口与 basePath 均一致）时发送设备凭证；跨 Host、跨 basePath 或缺签发基址的旧配置退化为 API Key 鉴权。请求固定进入 `<Host>/api/ingest/upload` 并保留部署 basePath，同时上报 `client_id + host.reported_ip + host.hostname`。服务端并行验证 API Key 与设备凭证：任一有效即可归属用户，失效设备凭证不建立可信 `clientId`，两份有效凭证账号不一致则拒绝；兼容 `client.json` 的自报 ID 同样不建立绑定。重新运行 setup 会消费新安装令牌并按 `machineId` 复用记录、轮换设备凭证，防止服务重建后继续使用旧数据库签发的凭证；常驻客户端默认从当前服务端 bundle 安装，执行目录里的 checkout 只有显式设置 `AGENT_INSIGHT_CLIENT_SOURCE=local` 才会启用。通过设备凭证或有效 API Key 认证的 OpenCode uploader 直接访问公网 `IP:3000` 时，`observedIp` 取 Next.js 从 TCP 连接补入的来源公网地址；若 uploader 与服务端运行在同一台主机、连接来源为回环或私网地址，则在上报 hostname 与服务端 hostname 一致时取请求目标中的公网 IP。该直连路径不要求配置代理。经过代理部署时仍由 `AGENT_INSIGHT_TRUSTED_PROXY_HEADER` 指定可信代理清洗覆盖的来源头。兼容旧 uploader 的未认证自报身份不启用直连 IP 绑定，所有路径都只保存公网地址。完整部署矩阵与解析顺序见 [otlp-attribute-contract.md](../../reference/observability/otlp-attribute-contract.md) 的 OpenCode Trace 公网 IP 章节。客户端与主机字段取首次非空快照，重传不覆盖，根/child `Execution` 继承同一快照，也不复用表示模型推理源的 `Execution.endpoint`。Claude Code 的 `tool_result` log 只包含工具名、输入和结果大小等 metadata；工具输出正文从 raw API request body 的 `tool_result` blocks 回填，因此安装脚本将 `OTEL_LOG_RAW_API_BODIES` 配成 `file:<dir>`，避免 inline `1` 模式被 Claude Code 截断到 60 KB。跨机时服务端无法读取客户端 `body_ref`，仅由 Claude setup 安装的 `claude_context_uploader.js` 会在 `Stop`、`SubagentStop`、`StopFailure` 后把 session 任务原子写入本地队列，由 detached worker 增量扫描 transcript 并补传系统提示词、hook 上下文、工具输出和子 Agent 映射；其它 framework 不调用 `/api/ingest/claude/context`。system supplement 可携带父侧 `tool_use_id`，聚合器据此把 root 与 child prompt 分别写进对应 `subagent_session_id`；`subagent_map.agentType` 只在跨机 fallback 缺少 Agent tool-use input 时回填父 task 类型，随后 `claudecode` 复用 `buildAgentCallTree` / `deriveSubagentExecutions` 生成 child Execution。`generate_session_title`、`prompt_suggestion`、`prompt_suggestion_generate`、`away_summary`、`agent_summary` 属于 Claude 内部 query source，不进入 interactions 或 final result。上传失败保留任务，`SessionEnd` 写入同一队列并在无活动 worker 时同步排空，作为最终兜底；`Stop`/`StopFailure`/`SessionEnd` 还会以 `turn_end` 补传项上报轮次结束信号，聚合器用客户端事件时间（而非服务端接收时间）写 `trace_completed_at` 与 `executionStatus`，仅当信号不早于最后一次活动时生效；`SubagentStop` 不参与整轮完成，新一轮活动会让上一轮 `Stop` 失效并把该 `claudecode` Session 的 `endTime` 清回执行中；`.worker-starting` 原子令牌将 burst hook 合并为单 worker，spawn 失败立即释放，陈旧令牌 30 秒后可恢复，`.drain.lock` 继续保证 checkpoint 单写。该机制解决的是 hook 进程放大，不等于承诺 30 个完整新 Session/s 的实时吞吐；当前 worker 仍串行发 HTTP，服务端 consumer 也维持既有单飞语义，容量不足时以本地 queue/spool 积压而非提高并发。

Hermes 插件注册 `api_request_error`，并优先消费 Hermes 规范化后的 assistant message，同时兼容 choices/output/candidates 文本结构。OTel `logs` / `traces` 是异步摄取：HTTP 端点只负责解码、校验、归一化、写 JSONL spool 并返回已受理；`OtelSpoolConsumer` 再按 checkpoint 增量消费。traces 从 `src/lib/ingest/otel/{normalize,spool,aggregate}.ts` 进入 `adapter-registry.ts`。Langfuse LangGraph adapter 同时生成兼容评测的 interactions 与逐 observation 的无损 `langfuseTraceNodes`，后者按 spanId 合并保存；仅在 Langfuse Session 上，前端把可见 observation 投影成原有 `AgentTraceView` 的 Agent 和事件节点。业务 chain/span 以 CHAIN 类型保留 `displayParentSpanId` 层级；折叠已知 LangGraph 包装层时，其子节点提升到最近可见父节点，原始 `parentSpanId` 与正文仍保存在事实层。LlamaIndex adapter 按 `agent.instance.id` 和父 Span 恢复 Agent 所有者，去除 `achat → chat → complete` 等包装 Span，从 Completion/Chat 响应包装提取 LLM 正文，把 ReAct 的工具协议文本归入独立 Tool/Skill Interaction，规范化 Tool/Skill 摘要，并把 Tool、Retriever、Synthesizer 与有业务意义的 Workflow step 转为统一 Interaction。`init_run`、`setup_agent`、`parse_agent_output`、`aggregate_tool_results` 等纯运行时步骤不进入展示投影，原始 OTel 事件仍按 spool 保留策略保存。Hermes adapter 重建 `spanId` / `parentSpanId` 树，generic adapter 处理其他标准 OTel traces；Claude logs 专属聚合仍留在 `claude-otel`。

Pi、Codex 与 Goal Plus native 导入复用 `scripts/agent-trace-collectors/shared/trace-transport.cjs`。共享 writer 对正文递归脱敏后默认完整落盘；仅在调用方显式提供正整数 `maxContentChars` 时执行一次 Unicode code-point 截断。spool 事件转换为 OTLP 时不再应用隐式正文上限，避免 `[TRUNCATED ...]` 内容被二次截断；HTTP 错误响应和 span status message 等诊断文本继续使用独立的有界上限。

MCTS xGovernor 非侵入式接入也复用同一 writer/uploader，并额外复用 `collaboration-transport.cjs`。`agent-insight-mcts-run` 在回环地址启动透明 HTTP/SSE 代理，只覆盖子进程的 `XGOVERNOR_BASE_URL`；请求和响应字节先透传，观测回调异步处理。`core.cjs` 只读取 open/load/checkpoint/turns/close/cancel/heartbeat/files-read 白名单 JSON 与 turn SSE，不读取 exec、files-write 正文。`tool_activity(begin)` 的 summary 解析为工具 arguments，`tool_activity(end)` 的 summary 解析为 result；两者按 activity ID 合并，晚到的 begin 会刷新同一稳定 span，缺失或截断状态通过 `mcts.tool.*` 属性显式标记。checkpoint 以 `runKey + checkpointId` 摘要建立 ledger；只有实际出现 turn 的 Runtime 才生成父级合成 `task` span及 collaboration event。`task` span 使用稳定 ID，后续 checkpoint、load 或文件读取确认角色时以快照更新同一 span，关系事件仍保持不可变且只上报一次。MCTS adapter 以结束时间最新的非 `unknown` Agent 快照作为角色真源，其他事件只能兜底，旧 Tool/LLM 快照不能把已确认角色降回 `unknown`。stdout parser 只接收稳定调度摘要，同时标记 `mcts.summary.unbound=true` 与 `mcts.synthetic=true`；adapter 将其保留为合成 Tool 观测，但不生成 LLM 事件，也不得把并发 node 输出按时间猜测绑定到 Runtime。launcher 在子进程存活期间每 60 秒调用 `core.pulse()`，以相同 coordinator span ID 写入更晚的 Agent 快照；聚合器按 span ID 保留结束时间更新的快照，因此只刷新 `lastIngestedAt` 和 coordinator 时长，不增加可见节点或调用统计。退出清理位于 `finally`，正常退出和 `SIGHUP`、`SIGINT`、`SIGTERM` 都停止保活、写 terminal snapshot 并有界刷新；无法执行清理的硬退出仍由 10 分钟无遥测规则标记为“观测超时”，该状态不等价于业务执行已经终止。

CodeAgent setup 在 Unix 安装 `~/.agent-insight/bin/codeagent` 并通过 shell profile 前置其目录，在 Windows 安装 `%USERPROFILE%\.agent-insight\bin\codeagent.cmd` + `codeagent-wrapper.ps1` 并前置持久化的用户级 PATH；两端包装器运行时都从排除自身目录后的 PATH 动态解析真实 CodeAgent，并以安装时记录的路径兜底，因此继承 PATH 的 Shell、PowerShell、CMD、Python、Node 等非交互子进程能获得同一套 OTel 环境且不会递归调用包装器。CodeAgent 通过 `service.name=CodeAgentOC` 分流：Logs 进入 `codeagent-otel` 独立聚合器，Traces/Metrics 返回 accepted 后在规范化和持久化前丢弃；聚合器根据 `query_source` 识别 `extract_memories` 和 `auto_dream`，并按其独立 `execution.agent_run_id` 排除整组后台记忆事件，原始 spool 不删除，正常子 Agent 不受影响；非 Langfuse 路径不读写 `langfuseTraceNodes`。

OpenCode 1.x 使用原有采集工厂，2.x 安装时选择原生插件定义与会话事件适配器，沿用 JSONL → uploader → `/api/ingest/upload` 链路。版本识别接受裸版本号及带 `opencode`、可选 `v` 和首尾空白的输出；Unix、PowerShell 与 RAS 安装器保持相同规则。2.x 模型 Hook 在记录系统提示词后立即返回，快照在后台读取，每个会话只保留一个在途读取；会话结束时最多等待 250ms，迟到快照在追加快照事件后再次触发终态上传，插件关闭后不再写入。异常载荷缺少模型元数据时仍保留系统提示词。

OpenCode 2.x 的原生用户消息带 `trace_kind=user`，合并子会话后即使 `role=opencode` 也仍表示输入。Trace 树、调试轮次与评估输出提取均优先遵循这一标记，不将其计为模型回复；不带此标记的历史 `opencode` 回复保持原有解释。2.x 不装配 1.x RAS，安装和状态检查只提示全局旧插件及配置残留，不删除或改写用户内容。

OpenClaw 的主接入路径是 setup 生成的同名命令包装函数：它向原始 `openclaw` 命令注入 OTLP/HTTP JSON 配置，watcher 仅作为互斥的兼容路径。OpenClaw trace adapter 重建 agent/LLM/tool/skill 与子 Agent 关系，并按 `traceId + spanId` 去重；模型请求仍由 OpenClaw 直接发送给模型供应商。

AcTrail 已由用户独立安装并通过 `actrailctl launch` 启动 Agent，Agent Insight setup 不安装或包装 AcTrail。Unix/WSL setup 为现有 AcTrail 官方 `otel-http` 插件生成带当前用户 `x-witty-api-key` 的完整属性配置，通过 `actraild plugin load --persist` 加载后，AcTrail 直接向 `/api/ingest/otel/v1/traces` 上报 protobuf。接收端将 AcTrail 从共享 OTel Trace 中分流，写入 `~/.agent-insight/otel_data/actrail/` 下按日期和 session 分片的独立 spool，并由独立消费源维护检查点；其他框架继续使用 `otel_data/traces/`。AcTrail adapter 按动作关系合并 `llm.call/request/response`，从请求头和明确身份字段确定 Agent 名称，按角色有界保留每次模型调用的系统提示、历史消息与本轮输入；模型输入中的内容块会整理为可读文本，并按工具调用标识识别本轮“调用—结果”组合。独立 `llm.tool_result` 缺失时，adapter 可从后续请求中的相同调用标识精确回填结果及连续文本块，再将工具、Skill、子 Agent 与 token 投影为公共 `ExecutionRecord`；重复 span 按最后到达版本覆盖。

Qoder CLI、Desktop、JetBrains 通过 `scripts/qoder_setup.mjs` 共享 session、prompt、tool、subagent 与 stop hooks，并通过 owner marker 管理独立生命周期；Qoder Work 由 `scripts/qoder_work_setup.mjs` 写入自己的 settings/runtime。四端全部 Hook 都是异步命令，Desktop 安装由事件循环调度，JetBrains 安装由 pooled thread 执行，启动线程和 `UserPromptSubmit` 不等待采集 I/O。`test/qoder-performance.test.ts` 对四端同步启动分派执行 `< 200ms` 断言，并用本地 SSE 首响应交替基准硬断言启用采集后的首 Token 中位数增幅 `< 5%`。每个 hook 进程只做 UTF-8 读取、脱敏和原子事件落盘；Stop/SessionEnd 再合并 transcript、diagnostics、Desktop/JetBrains 本地 SQLite Token、Experts cache 与 JetBrains marker，生成带稳定 trace/span id 的 OTLP JSON snapshot。snapshot 原子写入 pending 后会立即拉起一次 one-shot uploader，不等待后台 uploader 的 60 秒扫描周期；`test/qoder-trace-collector.test.ts` 使用真实本地 HTTP 接收端从 SessionEnd 计时到 OTLP 请求到达，并以 `< 3000ms` 作为 AC24 的硬断言。Desktop `deactivate()`、JetBrains application service `dispose()` 与动态卸载监听器会调用 collector `--flush`：没有 pending snapshot 的活动 event 目录先补一条 SessionEnd snapshot，再忽略 retry 等待时间并等待一次单实例上传；锁竞争最多等待 5 秒，网络或超时失败继续保留 pending/retry 文件。卸载器同时识别常驻 `uploader.lock` 和 one-shot `upload-run.lock`，先发送 SIGTERM、等待退出，超时后强制停止，再删除当前产品的新旧 spool、owner marker、Hook 与运行文件；Host/API Key 及 OpenCode、Claude、Hermes 等非 Qoder 配置不会被删除。四端卸载、交叉隔离与重新安装由 AC30–AC32 自动化用真实子进程覆盖。SQLite 只读查询按 `session_id` 选择 `chat_message`，再按 assistant 时间配对 LLM span，并以消息 `id` 保持一次 request 内多次模型调用互不覆盖；`cached_tokens` 是 prompt 的子集，不重复加入总量。spool 位于 `~/.agent-insight/otel_data/qoder/<product>/<api-key-hash>/`，不同产品/账号不会复用 pending、retry 或 uploader lock；旧 `qoder-{product}` 目录只保留停止 uploader 与 purge 兼容。成功受理后清理对应事件目录，失败前三次固定间隔，之后指数退避。Qoder adapter 只选同一 session 最新 snapshot，并把 Quest、Experts、Task→Subagent、多层嵌套、Skill、Tool、MCP、内置连接器、LLM 与错误状态映射到现有 Execution 树。

Codex 与 Pi 的 `default`、`worker` 等是一次委派的子任务角色名，而不是独立的平台
Agent 身份。二者的根/子 `Execution.agentName`、`observedAgents` 和 `RegisteredAgent`
均归一为 `codex` 或 `pi-agent`（界面展示 Codex/Pi）；角色名只保留在
`Execution.subagentName` 和 interaction 的 `subagent_name`，供链路树、详情与子任务筛选
使用。每次写入这两个框架的 trace 时，存储层会对同一用户/平台的历史记录做幂等归一，
清除遗留的角色名注册；其他框架继续沿用多 Agent 注册语义。

OTel spool 新写入按 day + session 分片：ClaudeCode logs 使用 `otel_data/claude/YYYY-MM-DD/sessions/<safe-session>/logs.jsonl`，CodeAgent logs 使用 `otel_data/codeagent/YYYY-MM-DD/sessions/<safe-session>/logs.jsonl`，Hermes/通用 traces 使用 `otel_data/traces/YYYY-MM-DD/sessions/<safe-session>/traces.jsonl`。Consumer 递归发现 JSONL shard，并继续兼容旧的 `YYYY-MM-DD/logs.jsonl` / `YYYY-MM-DD/traces.jsonl` 日文件。

Pi Agent 是通用 traces 之外的第一方专用路径：Extension 将事件写入
`~/.agent-insight/otel_data/pi-agent/<api-key-hash>/YYYY-MM-DD/events.jsonl`，独立 uploader
再通过同一 OTLP/HTTP traces endpoint 发送。服务端 `otel/adapters/pi-agent.ts` 按
`agent.insight.kind` 恢复 Agent、SubAgent、Skill、LLM、Tool 和 MCP，随后转交统一
`buildAgentCallTree` 与 `deriveSubagentExecutions`；同一 `spanId` 的 running/completion
快照在共享聚合器中按结束边界收敛为较新的完成快照。Pi Skill 使用一等 interaction 语义，
保留加载内容作为 Skill Output，不被投影为额外 LLM Turn；Pi 的上传失败不会阻塞 Hook 事件路径。
Pi 的 framework-specific setup 只分发一个由固定普通文件清单生成的确定性 ZIP；Bash/PowerShell
bootstrap 内嵌该归档的 SHA-256，并保证校验发生在解压和 `install.cjs` 执行之前。asset route
对旧的逐文件下载名称只保留带 `Deprecation: true` 的只读兼容，新 bootstrap 不再引用。
同源摘要用于内容完整性与版本一致性，不替代发布签名。

Codex 的 `default`、`Memory Agent` 等仍是委派角色，根/子 `Execution.agentName`、
`observedAgents` 和 `RegisteredAgent` 归一为 `codex`（界面展示 Codex）。Pi 的语义不同：
它的 `subagent` 扩展按 `agents/*.md` profile 启动独立 Pi 子进程，因此 `planner`、`reviewer`、
`scout`、`worker` 或项目自定义 profile 是子 Execution 的实际 `agentName`，并以
`RegisteredAgent.agentType=subagent` 登记；`pi-agent` 只用于框架和无 profile 的根 CLI。
interaction 的 `subagent_name` 继续承载父子匹配，且与实际 profile 相同时不得重复登记。
存储层不再对 Pi 做跨历史的框架身份覆盖，以免写入后抹掉子进程身份；其他框架保持各自
的既有归一化策略。

```mermaid
flowchart TD
    client["client plugin/uploader/OTel"] --> route["POST /api/ingest/{upload,otel/*}"]
    route --> otelspool["OTel logs/traces spool\n(session-sharded JSONL accepted response)"]
    otelspool --> consumer["OtelSpoolConsumer\ncheckpoint + dual debounce"]
    consumer --> adapter["FrameworkAdapter registry\n(resolve framework / extract skills / storage normalize)"]
    route --> adapter
    adapter --> parse["lib/ingest + observability parsers\n(claude-parser / openclaw-parser / buildAgentCallTree)"]
    parse --> derive["deriveSubagentExecutions\n(split root + sub-agents)"]
    derive --> save["saveExecutionRecord → DatabaseAdapter"]
    save --> db[("Execution / Session (Prisma)")]
```
关键函数：接入路由处理器（`processUploadAsync`、OTel `POST`）→ CodeAgent logs 的 `codeagent-otel/{detect,spool,aggregator}.ts` → `otel-consumer/sources.ts`，或 OTel traces 路由的 `decodeOtlpRequest` → `otel/normalize.ts:normalizeOtlpTraces` + `otel/spool.ts:appendOtelTraceEvents` → `otel-consumer/consumer.ts:startOtelSpoolConsumer` / `runOtelSpoolConsumerTick` → `otel/aggregate.ts:aggregateOtelTraceEvents` → `otel/adapter-registry.ts:getOtelTraceAdapter` → `otel/adapters/{actrail,llamaindex,openclaw,langfuse-langgraph,hermes,qoder,mcts-xgovernor,generic}.ts` → `ingest/adapters/registry.ts:getAdapter` / `storage/data-service.ts:extractInvokedSkillsFromSessionInteractions` → `agent-trace.ts:buildAgentCallTree` → `storage/data-service.ts:saveExecutionRecord` / `deriveSubagentExecutions`。OTel trace adapter 负责 transport-normalized span 到 `ExecutionRecord` 的纯转换，FrameworkAdapter 负责框架能力、skill 抽取和存储合并策略，两者都不直接写库。

## 后端流水线：Trace 标签
Trace 用户标签分为版本标签和业务标签。标签定义写入 `Tag`，Trace 绑定写入 `ExecutionTag`；系统标签不持久化为 `Tag`，由前端根据 `Execution` 派生。`GET/POST /api/tags` 与 `PUT/DELETE /api/tags/[id]` 维护标签定义；`GET/PUT/POST/DELETE /api/observe/executions/[executionId]/tags` 维护单条 Trace 的绑定。`GET /api/observe/data?includeTags=1` 在 `readRecords` 批量 hydrate 阶段通过 `getTraceTagsByExecutionIds` 附加 `ExecutionRecord.userTags`；`tagIds=<id,...>` 同时接受版本标签和业务标签，先经带用户与类型约束的 `ExecutionTag` 反查 executionId，再保留同时命中全部标签的 Trace。旧 `bizTag` 保持业务标签 OR 筛选兼容，同时存在时以 `tagIds` 为准。Trace 列表默认将 `isSubagent=false` 作为独立的层级硬约束；Skill、标签等内容过滤不得放开它，只有显式 `includeSubagents`、`onlySubagents` 或按 task/parent 下钻才改变层级范围。`GET /api/tags` 返回两类用户标签及使用次数，供 Trace 页多选筛选与打标。实验向导的历史 Agent 候选、`GET /api/experiments/traces` 和监听模式新 Trace 都通过 `buildExecutionOwnershipWhere('user')` 排除系统归属 Agent；`GET /api/experiments/agents` 另通过 `listWorkerExecutionTargets` 合并所有在线客户端上报的可执行 Agent target。关联 Trace 接口接受两类用户标签，并为每个所选标签生成一个带用户与标签类型约束的 `Execution.executionTags.some` 关系条件；这些条件以 AND 合并，再与 Agent、用户归属、root-only、文本和时间条件一起进入 Prisma 分页查询。

实验向导的“开始实验”是唯一启动入口：创建实验后必须成功调用 run 路由，服务端确认进入运行流程后前端才跳转详情；create 与 run 之间的 `draft` 是不进入列表的内部瞬时状态。启动请求失败时前端调用 draft-only DELETE 补偿回滚，下次点击重新创建；若 DELETE 返回状态已推进的 `409`，说明 run 可能已生效而响应丢失，前端保留实验并进入详情。生成 Trace 时，前端将所选 target 的 `workerId`、`platform`、Agent、模型和数据集类型提交到实验 run 路由；每个 Case 的 `input` 只作为 Agent 用户输入。OpenCode Case 若以 `/command` 开头，控制客户端会把命令名与后续参数拆开，通过 `opencode run --command` 进入原生命令分发，从而触发 `command.execute.before` 与后续 Prompt 注入；普通文本继续通过 stdin 原样传递，避免 CLI 为含空格的整段输入补上字面双引号。可靠性数据集显式设置 `fiOrchestrate=true`：`orchestrateFaultInjection` 重新校验 target，`createTaskWithRuns` 写入目标 Worker，再等待 FI `sessionTaskId` 对应到已结束且 interactions 非空的 Session。FI Run 已有 `sessionTaskId` 时，即使自身先进入 `failed/stopped`，绑定器也不会立即把 Case 判失败，而会在 `timeoutSeconds + 180s` 窗口内继续等待晚到 Session/Execution；只有终态且没有 `sessionTaskId` 才立即失败。普通结果/轨迹数据集走 `trace-generation.ts`：只接受在线、声明 `RUN_EXPERIMENT_CASE` 且 `runExperimentCase.returnsTraceId=true` 的控制客户端；客户端从 OpenCode JSON 输出取得平台 `sessionID` 后立即回报 `RUNNING(state=TRACE_STARTED, traceId)`，不等待 Agent 进程退出。服务端从运行中或终态 Command 结果取得 Trace ID，只按当前用户与 `Execution.taskId = traceId` 等待 root Execution，并确认 Session 已结束且 interactions 非空后回填 `executionId/taskId/actualOutput`，输入文本不参与关联。客户端执行超时时先终止整个进程组，5 秒后强杀兜底，保证 long-poll 串行队列能继续领取命令。WSS 即时投递失败时命令保持 `CREATED` 并继续等待客户端通过 long-poll 领取，不能据此直接判为 `DELIVERY_FAILED`。每次执行写入 `ExperimentTraceAttempt`；临时故障默认首次加两次自动重试（5 秒、20 秒），每轮先跑完待处理 Case，再进入下一轮；自动重试只检查当前生成周期内的 Attempt.traceId 与关联 Command 结果，补回本周期晚到的 Trace ID，已入库时直接绑定而不重复执行。两条路径都先把实验置为 `running` 并立即响应，只把 ready Case ID 传给评估引擎；零条 ready Case 时实验失败，部分 ready 时只评估成功 Case。详情 API 合并 FI Run、通用 command 与 Attempt 状态，返回统一的 `traceProgress`、逐 Case `traceStatus/traceError/traceAttemptNo`。Case 级重试按来源元数据分流：普通生成 Attempt/Command 或 FI Run 存在时，即使 Case 已绑定 Execution 也会先清空旧绑定和旧评估结果，再开启新生成周期；首轮无条件创建新执行，本周期后续自动重试仍可恢复本周期晚到结果，新 Trace 就绪后重跑全部评估器。没有生成元数据的已有 Trace Case 只重跑失败评估行。

普通实验的平台生成 Trace 默认把每个 Case 的 Agent 执行上限冻结为 600 秒；等待 Trace 落库的服务端窗口仍在该执行上限之外保留原有缓冲时间。

```mermaid
flowchart TD
    ui["TracePage 标签列 / 用户标签多选"] --> tagsApi["/api/tags"]
    ui --> bindApi["/api/observe/executions/:executionId/tags"]
    ui --> dataApi["/api/observe/data?includeTags=1&tagIds=..."]
    experimentUi["Experiment Wizard / 选择 Trace"] --> experimentApi["/api/experiments/traces?search&from&to&tagIds"]
    experimentUi --> agentApi["/api/experiments/agents"]
    agentApi --> workerInventory["online client inventory / per-host targets"]
    tagsApi --> tagTable[(Tag)]
    bindApi --> linkTable[(ExecutionTag)]
    dataApi --> readRecords["readRecords / hydrateAndNormalizeBatch"]
    experimentApi --> allTags["Execution.executionTags.some × N\nAND 语义"]
    allTags --> linkTable
    experimentApi --> execution
    readRecords --> linkTable
    readRecords --> execution[(Execution)]
```

### OTel Ingest 数据流

Live spool 扫描兼容文件系统对修改时间的秒级取整，候选文件筛选向下取整启动时间，但每条记录仍以精确 `receivedAt` 判断是否属于启动后的数据。清理状态记录文件的设备、inode 与创建/变更时间；调用方只提供设备和 inode 时会补齐文件身份，避免文件删除后 inode 被复用而抹掉既有清理标记。

OpenClaw、LlamaIndex 及其他 OTLP 客户端通过 `POST /api/ingest/otel/v1/traces` 上报 trace。LlamaIndex 客户端先经官方兼容 Handler、隔离 Provider、自定义非阻塞 exporter 和客户端持久 spool；服务端接收后的通用流程如下：

1. 从 `x-witty-api-key` Header 解析身份（关联 Workspace）
2. 按 Content-Type 选择解码路径：`application/x-protobuf` 经 `decodeOtlpProtobuf` 解码，`application/json` 直接 JSON parse
3. 调用 `normalizeOtlpTraces` 将 OTLP 数据归一化为内部 Event 格式；`witty.*`、标准 `gen_ai.*`、`actrail.*` 与已有兼容别名在这里收敛，并按来源选择 LlamaIndex、AcTrail 等专用 normalizer 或通用归一化路径
4. `appendOtelTraceEvents` 将规范化 events 写入按 session/trace 分片的正式 JSONL spool
5. 返回 `{ status: 'accepted', received, sessions }`；该响应只表示数据已进入正式 spool，不表示后台 Consumer 已完成持久化

Logs 经由 `POST /api/ingest/otel/v1/logs`。普通 Claude/CodeAgent 路径继续使用既有 normalizer；DeepSeek Harness Resource 会先于 Claude normalizer 分离，支持 JSON 与 gzip，并要求有效 API Key。Harness 记录经过 `normalizeDeepSeekHarnessOtlpLogs` 写入 `~/.agent-insight/otel_data/deepseek-harness/YYYY-MM-DD/sessions/<safe-session>/events.jsonl`，再由专用 source 从完整 Session Event 快照聚合 `ExecutionRecord`。子 Session 事件同时镜像一份带 `sourceSessionId` 的分组记录到直接父 Session shard，使父 Trace 能恢复 Task/Skill/子 Agent 树，而子 Session shard 仍生成独立 Execution。

后台 `OtelSpoolConsumer`（`startOtelSpoolConsumer` / `runOtelSpoolConsumerTick`）按 checkpoint 增量消费 spool：
- **短 debounce**（`OTEL_CONSUMER_SHORT_MS`，默认 3s）：有数据时快速落库
- **长 debounce**（`OTEL_CONSUMER_LONG_MS`，默认 30s）：静默后触发评估

消费者默认最多跟踪 20,000 个内存会话（`AGENT_INSIGHT_OTEL_CONSUMER_MAX_SESSIONS`）。快速落库让 Trace 提前可见；磁盘 checkpoint 和清理所用的成功凭据在 evaluated 阶段保存成功后才确认，明确可丢弃或已清理的记录也可确认游标。维护锁暂时占用、聚合返回 `retry-later` 或连续失败时，未完成文件保留原始内容和磁盘重放位置，按 `AGENT_INSIGHT_OTEL_CONSUMER_PARKED_RETRY_MS`（默认 5 分钟）延后重放并释放内存名额；已快速落库但评估阶段失败的会话也遵循这一规则。重启或重试可能再次保存已快速落库的快照，按原任务身份更新记录。文件有新追加时可提前重试；源与文件轮转接纳，避免异常旧文件长期占满队列。尚未达到停放阈值的写库失败会重新调度。容量告警每分钟最多输出一条汇总；该告警表示接收缓存暂未消费，不表示数据库已有 Trace 被删除。

消费流程先由 OTel adapter registry 根据 AcTrail 标识或 `service.name` 选中 AcTrail、OpenClaw 等 trace adapter，再调用 framework adapter 完成 skill 抽取和存储归一化，最后依次执行 `buildAgentCallTree`（构建 Span 树）、`deriveSubagentExecutions`（拆分父子 Execution）、`saveExecutionRecord`（持久化到 Prisma）。AcTrail adapter 以完整请求正文恢复真实用户问题，以带类型的 Span Link 绑定工具结果和子 Agent 请求，并把逻辑 Agent 工具投影为现有 `task` 调用，使后续树构建与子 Execution 拆分无需增加专用 UI。OpenClaw 聚合按 `traceId + spanId` 去重，同一批 span 重传不会重复累计 Token、工具调用或扁平 tool block。

OpenClaw watcher 直接将完整 record 上报到 `POST /api/ingest/upload`。旧客户端仍可使用 `POST /api/ingest/openclaw/upload`，该兼容路由直接复用同一个 handler，不再把多轮 interactions 转成有损的合成 span。两条地址都沿用通用鉴权语义：缺少可归属身份返回 400，错误 API Key 返回 401。

`POST /api/proxy/v1/chat/completions` 不属于遥测接入，现仅保留兼容 URL 并返回 410；它不会读取平台 API Key、访问模型供应商或生成 Trace。OpenClaw 应直连模型供应商，并通过上述 OTLP 端点独立导出遥测。

OTLP 属性契约详见 [otlp-attribute-contract.md](../../reference/observability/otlp-attribute-contract.md)。

### 推理基础设施自动采集日志

`src/lib/infra/poller.ts` 的自动定时器按源的 `scrapeIntervalMs` 抓取并保存指标；日志限频不改变采集节奏、落库流程或 `PollResult` 返回值。失败状态按源 ID 保存在当前定时器的内存中，首次失败、错误文本变化立即输出，连续相同错误间隔至少 60 秒才再次输出。本源所有样本保存成功后输出一次恢复日志；未到采集时间不改变失败状态，停用或删除源仅清除其状态，重启定时器重新计数。

`source error:` / `source recovered:` 和整轮异常的 `tick error:` / `tick recovered:` 均使用 `[infra-poller]` 前缀及单行 JSON。`consecutiveFailures` 累计本次连续失败，`suppressed` 记录自上次输出以来省略的重复失败日志数；错误变化时 `previousError` 指明被替换的错误。整轮查询异常单独限频，不会用其他源成功代替故障源恢复。手动 `pollOnce` / `pollDue` 保持原有结果返回行为。

## 后端流水线：评测（Config → Execution → Decision）
数据集 `Config` 提供真值；将执行记录进行匹配并评分；结果转化为 `Evaluation` + `SkillIssue` 行。

```mermaid
flowchart TD
    cfg["readConfig / findBestRoutingConfig / findBestOutcomeConfig"] --> run["agent run\n(runGeneralAgent or existing Execution)"]
    run --> match["semantic-dataset-match\n(config / case)"]
    match --> judge["judgeAnswer (outcome)\n+ evaluateTrajectory (trajectory)"]
    judge --> derive["derive-skill-opt-points\n→ SkillIssue"]
    judge --> persist["persist Evaluation / TrajectoryEvalResult"]
    derive --> issues[("SkillIssue (Prisma)")]
```
入口路由：`eval/config/*`、`eval/trajectory/run`、`eval/rejudge`、`debug/batch-tasks/*`、`debug/grayscale-tasks/*`（A/B 经由 `ab-scoring.ts`）。引擎：`evaluation/judge.ts:judgeAnswer`、`trajectory-evaluator.ts:evaluateTrajectory`、`semantic-dataset-match.ts`、`derive-skill-opt-points.ts`、`result-artifact-extractor.ts`。轨迹评测的实际 trace 证据由 `trace-summarizer.ts` 基于 `Session.interactions` 生成事件级步骤；legacy 模式的 `ExecutionMatch.extractedSteps` 用于 Skill 流程对齐/可视化缓存；core 模式改为从内部 `trace-flow-analysis` Experiment 的当前机器匹配 receipt 读取相同字段，原 `analyze-match` DTO 与算法保留。匹配/归因使用封存 TraceEvidence、Skill/flow/model，模型未知交付保持 pending 且不重发，不回写旧动态匹配/评测表；这些步骤不作为轨迹评测唯一输入。任务完成度与轨迹质量的直连预置评估器会在 `model.invoke` 前后采集同一次调用的开始/完成时间，`evaluator-execution-recorder.ts` 将这组边界同时写入 assistant `timeInfo`、`Execution.timestamp/latency` 和 `Session.startTime/endTime`。结果评测会在运行前按轨迹评测同口径解析 trace 关联 Skill（含 `execution.skill` fallback）并写入 `rawAnalysis.resultSkillMode`；`no-skill` 分支不生成 Skill 归因、改进建议或 `SkillIssue`。数据集 `POST/PATCH /api/agent-datasets` 的保存预处理只规范化样本和管理关键观点缓存，不调用模型：仅复用服务端已有、预期输出未变且哈希匹配的非空 `ready` 缓存；新增或预期输出改变、缓存失效时清空 `rootCauses/rootCauseMeta`，空答案标记为 `empty`。客户端提交的缓存不作为可信来源。保存响应保留 `warnings` 数组。显式离线回填脚本 `scripts/backfill_dataset_case_root_causes.ts` 单独注入提取器，保留 `--force` 刷新和 `--retry-failed` 重试能力；HTTP 保存路径不注入提取器。任务完成度评测优先使用数据项内与当前预期输出匹配的关键观点缓存；缓存缺失、过期、上次提取失败或 `ready` 但没有观点时实时提取，并将成功结果按 case 懒写回。非空预期输出的实时提取结果为空时，`resolveRootCauses` 用完整预期输出构造一个确定性兜底观点，保证任务完成度的逐观点评分契约仍成立。普通实验创建 Case 时把数据集与数据项身份保存在 `ExperimentCase.caseValuesJson` 的内部元数据中，详情 API 会在返回用户字段前剥离它；`eval-traces` 入口也写入同一绑定。实验引擎只在 `preset-agent-task-completion` 行解析该绑定，重新校验用户、case ID 与预期输出原文后才复用或写回缓存，其他评估器不增加数据集读取。直连评测回退到 opencode 传输时复用同一次提取 Promise，避免重复提取和重复写回。写回失败仅记录警告，不中断已拿到关键观点的当次评测。`rawAnalysis.key_point_findings` 负责关键观点覆盖与等权算分；`rawAnalysis.result_issues` 单独承载关键观点之外的事实错误、编造内容、冗余或格式问题，只作为可归因的动态优化点输入，不直接参与任务完成度分数。

平台通过 `opencode-manager.ts` 启动的内置 OpenCode 子进程使用独立 spawn 环境。当前为兼容 OpenCode 1.14.39 与部分新证书链，子进程环境固定注入 `NODE_TLS_REJECT_UNAUTHORIZED=0`；该设置不修改 Next.js 父进程或系统 Node 环境。此为临时兼容策略，升级并验证 OpenCode 证书链后应恢复 TLS 校验。

### 实验评估尝试的超时与重试

实验创建接口新增可选 `evaluatorExecutionConfig`，包含 `mode: system | uniform`、统一模式的 `uniform` 与按 evaluator ID 索引的 `overrides`。每组参数为 `attemptTimeoutSeconds`（30～3600 整数）和 `maxRetries`（0～3 整数）。普通实验、对比实验、Skill 工作台和 Benchmark 混合评估入口共用 `evaluator-execution-config.server.ts` 校验当前用户可用性、已选集合及配置能力，并按单独配置、统一配置、系统默认的优先级解析。

沿用 `Experiment.evaluatorConfigsJson`：新配置存为 `{ schemaVersion: 2, configs, execution: { policyVersion: 1, config, resolved } }`；`configs` 仍为 Exact Match/F1 的规则映射，`resolved` 由服务端生成各评估器的两项数值及来源。详情 API 返回 `evaluatorExecutionConfig`、`evaluatorExecutionResolved`，`reusableConfig` 含表单策略。向导复用配置后重新创建时会重新校验并解析当前默认值；冻结配置克隆和手动重评使用已存快照。`{}`、旧映射及 v1 保持兼容，不传新字段仍走旧执行语义。

`GET /api/user-evaluators?view=execution-config` 返回 `{ evaluators, executionCapabilities }`，每个能力项包含自己的系统默认两项数值，特殊作用范围通过 `scopeNote` 提供给前端（不写入运行参数快照）；不带该参数仍返回原数组。能力清单由服务端维护，不能仅凭 `evaluatorType: LLM` 推断。

`executeResultRow` 对已保存策略的评估器建立 `withEvaluatorExecution` 上下文，由 `runConfiguredEvaluationStage` 统一拥有重试预算，内部 `withEvaluationAttempt` 传播截止时间和取消信号。普通路径包住完整评估；任务完成度、轨迹质量在既有分析之后只包住评分，RAS 在读取同一份事件证据后包住模型判定和计分。带 Skills 的自定义项在完整调用外控制重试，在 OpenCode 服务和会话就绪后才对执行计时。必要子请求共享剩余预算，评分 SDK 重试关闭，最多尝试 `maxRetries + 1` 次，退避为 2/8/20 秒并支持取消。超时、临时网络、429/5xx（不可恢复配额除外）和输出解析错误可重试。成功、失败结果的 `evidenceJson.executionConfig` 保存参数、来源和本运行周期尝试数；结果行 `attempts` 继续累计历史次数，重评重置不计一次，只有认领执行及实际重试才计数。联网搜索保留独立的 8 秒局部上限，同时接收整轮 AbortSignal；整轮超时不能被局部搜索降级吞掉。

新策略的通用 Judge 使用直连模型请求，关闭 OpenCode 强制传输及失败后隐式回退，避免一次尝试内额外完整评分和不可控子进程重试；历史实验和不支持新策略的特殊评估器保留原传输行为。新增适配路径必须让请求接受取消信号并通过 `trackEvaluationRequest` 登记。超时/失败后取消同次请求，并等待本地工作及并行请求结束；5 秒内无法确认停止则保留清理标记、返回 `EVALUATION_CLEANUP_UNCONFIRMED` 并停止自动重试。仅结束本地请求不保证 Provider 停止远端计算。

### 质量监控与评测中心边界

上传、proxy end 与 `OtelSpoolConsumer` 只负责 trace 落库和既有的流程/失败分析，不调度结果评估器，也不写 `TraceEvaluation`。质量监控的 `collectTraces → buildProblemSummary → scoreDimensions → bucketTrends` 只读取 `Execution`、`Session`、轨迹分析、问题和诊断数据，聚合过程、成本与错误三维。

最终答案的准确性、答案质量、忠实度和指令遵循属于评测中心。用户主动运行实验或开启实验监听后，`run-experiment.ts` 将四个结果类预置 evaluator id 分发到 `experiment/result-preset-evaluators.ts`，后者惰性加载 `evaluation/result-metric-evaluator.ts` 及各叶子评估器，并将结果写入 `ExperimentEvalResult`。这条链路不由 trace 上传回调触发，也不向质量监控回写结果分。

### 实验自动监听

`instrumentation-node.ts` 启动 `experiment-watch.ts:startExperimentWatcher`，进程内通过 `globalThis` 单例避免热更新重复注册。后台约每 5 秒扫描 `watchMode=true` 的实验，按当前用户、Agent、root-only 查询 `Execution JOIN Session`；使用 `Session.startTime > Experiment.watchEnabledAt` 和非空 `endTime` 筛选候选，再复用 `getTraceLifecycle` 排除失败状态。`Session.startTime` 优先接收上报的 `trace_started_at`，缺省时由数据库记录首次入库时间；无明确开始时间的补传不更新它。

查询按执行记录 ID 分页，每页默认 100 条；分页结束后回到起点，不能使用单向上传/完成时间水位线，以免遗漏晚到或后续完成的 Trace。用 `NOT EXISTS ExperimentCase` 排除实验里已有的 taskId/executionId。实验轮转扫描，单进程最多同时评测 4 个新 Case，不等待模型返回再继续发现其他候选；达到并发上限时后续候选留在数据库等待下一轮，不建立无界内存队列。

匹配后调用与手动追加相同的 `addEvalExperimentCase` / `evaluateEvalExperimentCase`，只传 executionId/taskId，不重复实现 input/output/轨迹加载及评估器重试。带 taskId 的新 Case 以 experimentId + taskId 的 SHA-256 生成稳定主键，利用现有主键唯一约束处理并发；历史随机 ID Case 仍按 taskId 查重。自动调用使用 `onlyIfNew`，已有或竞争失败时返回 null，不重置结果或人工评分；未冻结评测集版本的手动追加仍复用并回填参考数据。冻结版本的手动追加只接纳快照已有 Case，并以真实账号及 Trace 校验绑定；同一 Trace 重复追加仅复用，不回填、不重评。整批校验通过后才提交新 Case 和待评估记录，既有结果不变。不新增表、迁移或监听专用评测重试规则。

`ingest/upload` 和 OpenCode `session-complete` 只保留原有上传、落库、完成状态更新，不再直接调用实验监听。停止监听后不再接纳新的 Case，已启动的评测按原流程完成；服务重启后扫描从头发现尚未加入实验的 Trace，不自动重跑已有 Case。详情页在 `watchMode=true` 或实验运行中时每 5 秒刷新。

Skills 用例分析的批量 Trace 入口采用“先登记、后执行”：`POST /api/experiments/eval-traces` 先把整批 `ExperimentCase` 与 `ExperimentEvalResult` 落库并返回 `202`，再由 `startEvalExperimentCases` 通过跨实验共享的行级并发池执行。运行中重复提交同一实验/Trace 会复用已有结果任务。前端因此能立即展示全部已选 Trace；结果评估进入终态后，再执行 `analyze-match` 写入轨迹对齐与归因，避免两个写入链路并发覆盖；切换 Skill、版本或重新启动时会中止旧轮询，防止旧任务更新新上下文。

自建评估器的 `{{input}}` 始终读取完整实际任务输入；`{{dataset_input}}` 读取 `ExperimentCase.datasetInput` 快照。引用后注册表派生 `dataset_input` 前置条件，向导对全部已选 case 做硬门控，执行引擎再按“实际输入包含数据集输入”确定性复核。Trace 输入比数据集输入长时允许命中，多项命中取最长项；语义相似但无包含关系不开放该评估器。未匹配行产出无分的“不适用”结论，不进入综合分。`{{reference_output}}` 的用户界面名称统一为“预期输出”，技术 key 保持不变。

Skill 工作台的用例分析与 A/B 通过 `GrayscaleTask` 编排 Agent 运行，并将每条运行作为 case 写入 backing `Experiment`。用例分析以 4 路并发生成 Trace；A/B 先按 `datasetCaseId + roundIndex` 形成配对，2 个配对并发、每对 A/B 同时执行。执行开始和结束都通过单 run 的 CAS 合并写入 `caseStatesJson`，避免并发任务整份覆盖状态。全部可评估 Trace 登记完成后，`startEvalExperimentCases` 先预创建整批 `case × evaluator` 结果行，再交给标准 4 路行级池执行；评估结果全部收敛后一次回填运行状态并调用 `settleExperimentStatus`。工作台触发分析不走通用 Agent + Judge 链路，也不调用本地 `runTriggerEvalLive`：创建时冻结所选客户端、模型和参与路由的 Skill 元数据，每条 Case 经 `generateExperimentTraces → RUN_EXPERIMENT_CASE` 在所选客户端的只读隔离工作区运行。客户端事件插件只在工具调用成功完成后上报 Skill 名称；命中目标 Skill 即终止本次 Agent，未命中则需会话正常结束。客户端命令回传 `triggerDecision`、实际模型和会话证据，服务端校验所选客户端、模型及模型活动后直接按 `should_trigger` 计分，不再等待 Trace 入库；执行失败记录原因并跳过评测，不能当作“未触发”。旧 Skill 评估页仍独立使用 `runTriggerEvalLive`。结算完成后，实验评分点经 `syncExperimentSkillIssues` 归一化为 Skill 优化台账：只有显式 Skill 归因且带具体建议的用例/触发评分点进入 `SkillIssue`，同一建议跨 Case 依靠稳定 `dedupKey` 累计 prevalence。自动重试把失败评估器 ID 子集一路传到底层，只重置目标行，成功结果保持不变；同步层按 experiment/result 稳定来源替换该实验旧投影，避免重评重复计数。详情 API 按冻结的 `caseIds × executionSides × repeatRounds × evaluatorIds` 返回固定进度总数，并把执行失败折算为对应失败单元，因此响应不允许同时出现 `status=done` 与 `pending>0`。前端轮询串行执行并用请求序号丢弃晚到旧响应；顶部聚合分和 A/B 结论只在全批完成后发布，运行中仅展示固定进度与单条明细。

OpenCode 的 `session.error`、assistant `info.error` 和 prompt 响应中的结构化错误由 `AgentInsight.chat()` 抛出，使用 `scripts/agent-run-diagnostics.cjs` 与 Benchmark 共享诊断提取、脱敏和模型不可用分类。异常携带 `code` 与 `runFacts.traceId/startedAt/finishedAt`；空会话使用 `MODEL_NO_RESPONSE`，超时使用 `AGENT_TIMEOUT`。普通回答中出现错误文字不会按关键词判为运行失败。`general-agent` 在清理临时环境前保存失败 Trace，使用 `failures[].failure_type=opencode-session-error`；结束时间只表示终止，生命周期仍为 `failed`。OpenCode 派生 `Execution.latency` 统一存毫秒，灰度任务显示时转为秒。

工作台将执行失败投影为 `run.failureType/failureCode/failureDetail`，保留 session 关联并跳过评估器；`evaluationProgress.skipped` 统计这些未评测项。评估器 `done` 且无分数属于合法未计分结果，使用 `unscored` 单列，不改写成评估器异常。评估器报错不覆盖 Agent 实际输出。详情接口按执行/评测失败情况返回 `failed` 或 `partial`，页面区分结束、失败和暂无评分结论。既有无结构化错误的历史记录不靠输出关键词自动修复。

三个 Skill 实验的进度区统一使用 `executionProgress` 与 `evaluationProgress`；A/B 额外消费详情接口 `sideProgress.a/b`，两侧与汇总值从同一份 `caseStatesJson` 和冻结轮次计算。每条进度的已结束数为 `total - pending`，包括失败、跳过评测和未计分项；显式 `pending/running` 的评估器优先于同项的失败结果，运行中尚未登记完整评估结果的项继续等待，防止提前满格。进度百分比向下取整，空工作量显示 0，不把运行、判定和结果展示虚构为顺序阶段。已有 Trace 显示“Trace 就绪”，触发分析显示“触发判定”；取消状态单独展示，不依靠百分比推断成功。

Skill 触发、用例与 A/B 的 Case 步骤进度复用 `CaseExecutionProgress`，A/B 按侧、重复轮次独立展示。现有实验详情接口增加 `skillExecutionSnapshot`，在同一读取事务中解析冻结 Case、GrayscaleTask 运行状态、当前 Trace Attempt 和主 Execution；不另建进度接口或表。触发分析使用“触发判定”步骤，并继续允许基于可信客户端证据在 Trace 未入库时完成；已有 Trace 跳过执行阶段。失败原因继续保留在原明细。

每个 `datasetCaseId + side + runIndex` 使用 `executionClaimId/executionGeneration` 区分重新执行，`traceAttemptId/traceAttemptNo` 锁定本轮 Trace 尝试，`evaluationClaimId/evaluationAttempts` 区分仅重评。重新执行的身份预占、Case 输出清理和评估行失效在同一事务完成；创建 Trace Attempt、下发、绑定及失败回填均校验所属执行身份。单 run CAS 合并使用 `progressRevision` 并保留兄弟 run；阶段与终态不可被旧回调回退。评测批次也按 run 提交，避免整份 JSON 覆盖其他侧或重试。只有更高执行代际可以从头显示；仅重评通过更高评测版本回到评测阶段并保留原主链路。前端逐 run 拒绝旧执行代际、旧 Attempt、低 revision 和阶段回退，刷新失败保留已确认状态并继续轮询。客户端上报和 Benchmark 接入协议本次无新增字段，执行身份与回调均由服务端维护。


已有 Trace 的用例分析不创建 `GrayscaleTask`。结果页按真实 `ExperimentCase.id` 关联详情 API 的 `cases` 与 `results`，通过 `use-case-results.ts` 派生单项状态和评分，不从空的 `caseStates` 推断“等待执行”。生成 Trace 与 A/B 仍使用原灰度运行投影。用例分析的结果分和轨迹分按已选评估器类别分别聚合，未选维度显示“未评测”，不得回退到 `overall`；仅轨迹类评分的结论限定在轨迹评测范围。已有 Trace 的重评复用 `POST /api/experiments/:id/results/:resultId/retry`，失败时只选失败行，全完成时确认后重评全部已选行；前端防重复提交，底层沿用行级执行锁。详情和删除传真实 Case ID，列表数量取未软删除 Case 数，而不是冻结的初始 Trace ID 数量。

Skill A/B 创建契约使用 `versionAEnabled` / `versionBEnabled`（缺省均为 true）区分无 Skill 与未选择版本；禁用侧冻结为 `version*Id='__NONE__'`、`skillContext.version*=null`、`skillSnapshots.*=null`。A 启用时使用当前工作版本，B 启用时必须指定存在的 `compareVersion`；拒绝两侧均禁用及相同版本。`GrayscaleTask.boundSide` 选择 A（A 启用）或 B（A 禁用），任务 `skillVersion/skillVersionId` 绑定该侧实际版本，而不是固定绑定工作台版本；实验的 `skillVersion` 仍记录工作台上下文。启动时继续严格校验绑定，不放宽不可变约束。同配置复制保留冻结文件及无 Skill 侧，并重建正确的绑定侧；向导复用不得把 null 版本转换成 V0。

Skill 用例分析生成 Trace、A/B 和触发分析创建时将 `workerId/host/platform/agent/model` 冻结到 `configSnapshot.executionTarget` 和灰度配置，同时冻结 A/B 的 `skillSnapshots` 与触发分析的 `triggerSkills` 内容。`traceGenerationTarget` 仅兼容旧展示；客户端模型 ID 不等于服务端 `modelConfigId`。新任务下发到选定客户端，不进入服务端默认模型分支；只评已有 Trace 的用例分析不受影响。

触发分析创建事务同时登记全部 `ExperimentCase`；启动时按数据集绑定复用，补齐旧任务缺失行并排除已删除/取消项，执行循环不再逐条追加。无 Trace 尝试的行显示等待执行，单条输入或瞬时运行错误不熔断整批，只有 `MODEL_UNAVAILABLE/MODEL_MISMATCH/CLIENT_MISMATCH` 阻止后续派发。

触发分析的客户端命令成功后直接核验 `triggerDecision`：监测通道已就绪、根会话和实际模型已确认、存在模型活动且无超时/失败信号；未命中还必须正常退出并收到根会话结束事件，命中则允许由客户端主动终止 Agent。`ExperimentTraceAttempt` 记为 ready，Case 和评估结果可在没有 `Execution` 或 `Session.endTime` 时完成；后续上传的 Trace 仅作审计，不参与首次计分。用例分析、A/B 和普通实验仍按原有 Trace 入库口径等待。


上述 4 路用例 / 2 个 A/B 配对是编排上限；新版客户端执行路径在 `withSkillClientSlot` 按 worker 串行占用单个 Agent 槽，因此同机两侧不同时启动。客户端需上报 `runExperimentCase.skillSnapshotVersion>=1` 才能运行用例/A/B；触发分析需要版本 4，旧客户端在目标列表中不可选。`skill-experiment-workspace.cjs` 在客户端解析本机 OpenCode 连接配置，密钥不进入下发 payload。版本 1 只安装当前侧 Skill 快照并强制加载，基线禁用 Skill；版本 2 安装冻结的候选 Skill 元数据；版本 3 增加路由事件直判，允许正常路由，但禁用写入、Shell、Web 和 MCP 等有副作用的能力。版本 4 分离启动与路由计时并将触发输入原样经 stdin 传递，不解析 Slash Command。所选模型通过 CLI `--model` 传入，不允许回退。 OpenCode 1.x 与 2.x 分别生成各自的连接、Agent、插件和权限配置。v2 使用 `api --standalone config.get` 的解析后来源及原生模型目录；仅复制连接与所选 Agent 配置、采集插件到隔离运行配置，冻结 Skill 目录显式指定，禁用项目配置发现，并以权限与策略白名单限制可用 Skill。系统或组织配置仍从隔离根目录外加载时中止，错误码为 `SKILL_ISOLATION_UNAVAILABLE`；模型凭据在客户端处理，不进入任务快照。

`opencode-connection-config.cjs` 先读取原生 `debug config` 的生效配置，仅恢复实验会复制的 provider、所选 Agent 与非触发实验 MCP 中的脱敏连接字段；触发实验仍禁用 MCP。原生命令 stdout 写入私有临时文件后完整解析，避免立即退出时管道输出被截断；限制 8 MiB 和 15 秒，拒绝多份、残缺、非法 UTF-8 或尾随杂质的配置输出，所有退出路径清理临时文件。恢复按 OpenCode 1.19.3（兼容 1.18.35）的本地加载顺序合并全局 `config.json/opencode.json/opencode.jsonc`、`OPENCODE_CONFIG`、项目配置、`.opencode` 与 `OPENCODE_CONFIG_DIR`、`OPENCODE_CONFIG_CONTENT`、系统 managed 配置，遵守项目边界及禁用项目配置开关。支持 JSONC、环境变量与相对声明文件的文件引用；只读快照前后校验文件摘要，变化时重读一次，持续变化则失败。原始连接中的非脱敏字段必须与生效配置一致，防止端点和凭据串配。

恢复仅在执行客户端本地进行，凭据不进入 payload、返回值或错误信息。显式 Key/请求头/敏感 URL 的原始值缺失、为空、仍为占位符，或来源存在远程 `.well-known`/活动组织配置、旧 TOML、需转换的配置格式、MDM、未验证版本时，以 `MODEL_UNAVAILABLE` 提前停止；不猜测凭据，不回退模型。没有需要恢复的字段时保留原生配置；原生未显式输出 Key 时不补造 Key，共享原有 XDG 数据目录以继续使用 OpenCode 原生认证。该辅助模块同时随客户端安装脚本与 setup bundle 分发。

用例/A/B 每次运行隔离 HOME、配置与工作目录，`OPENCODE_TEST_HOME` 同步指向隔离 HOME。触发分析按客户端、实验、可执行文件、Agent、模型及完整 Skill 快照的哈希租用工作区，复用配置与插件依赖，但每条 Case 启动独立进程和会话。忙碌租约不得并发复用；目录使用 realpath 避免临时目录别名导致重复 Skill 扫描。空闲 120 秒、切换实验配置、取消、`MODEL_UNAVAILABLE` 或客户端退出时清理缓存。工作区连接配置在租约存续期间保持不变。

远端执行保留真实 `ExperimentCase` ID 与数据集绑定；尝试记录保存客户端、Agent、模型与 command ID，按本次返回的 Trace ID 绑定，不用旧输出或按输入猜测。Skill 请求在绑定前拒绝空输出、缺失实际模型或模型不一致；模型错误不可自动回退重试。取消信号下发 `CANCEL_EXPERIMENT_RUN`，删除继续复用原取消确认机制。执行重试沿用冻结目标和版本文件，普通 Trace 重试读取历史 command 的 Skill 快照。已有历史实验缺失真实执行目标时拒绝再次执行，要求重建。详情 API 保留每个 Case 的 `actualModel/actualHost`，页面不再额外展示实际模型、实际主机与评估模型卡片；历史不一致只做警告而不改写旧结果。非 A/B 的 Case 与评估明细默认展开，手动折叠不受轮询刷新影响；切换到另一实验时默认展开。A/B 明细继续直接展示。

用例分析与 A/B 的用户触发重跑统一调用 `POST /api/debug/grayscale-tasks/:taskId` 的 `action='retry-execution'`。服务端用 `caseId + side + runIndex` 锁定单次运行；A/B 的 `side='both'` 同时锁定 `runIndexes.a/b`，两侧 Agent 在同一任务锁内并行执行。重跑保留 backing `ExperimentCase` 的稳定 ID，清空当前绑定与评分后按冻结的 Skill、模型和运行配置重新执行 Agent；执行成功后只对目标 Case/侧启动包含全部已配置评估器的标准实验批次，执行失败则直接把对应评估单元结算为失败。前端不再整份 PATCH `caseStatesJson`，提交后立即轮询，并把 409 等错误显示在当前行；成功结果重新执行前要求确认。操作可用性以 backing `Experiment` 的终态为权威来源，运行记录已有有效得分也视为已结束，避免灰度任务投影未收敛时仍显示“执行中”；后端采用同一口径，保证按钮恢复后请求不会因残留状态被拒绝。这里的用户操作语义与上文“只补失败评估器”的内部自动重试不同。

三种 Skill 实验均冻结向导提交的执行上限，默认 600 秒、可配置范围为 30～3600 秒。触发分析另外传递 `startupTimeoutSeconds=120`，收到认证事件通道的根 `session.created` 后才启动路由与首响应计时；启动超时为 `AGENT_STARTUP_TIMEOUT`，路由超时为 `TRIGGER_ROUTING_TIMEOUT`，均不自动重试、不计为未触发。服务端命令 TTL 与等待窗口增加启动预算及 90 秒收尾余量，超时或取消后的迟到命中不得覆盖终态。用例/A/B、普通实验的计时起点和评估器独立超时策略保持不变。

非触发 OpenCode 执行仍从进程启动时计算总执行上限；认证监测通道的根会话允许最多 120 秒初始化（或命令另设更短上限），首个模型响应的计时从根会话创建后开始。这样初始化阶段的依赖安装不会被误判为监测通道缺失，模型错误、取消和总执行上限仍按各自信号收敛。

实验建议同步按稳定 `runId + dedupKey` 更新已有派生行，保留 SkillIssue ID 与优化写入的解决状态。候选质量通过且产生真实文件差异后，执行项、归并计划与相同 dedupKey 的源问题在同一事务中完成状态回写；失败、冲突与 backlog 保持待处理。

FI 采集链路为 Worker 执行注入 → `collect-result` → `persistFiCollectIngress` 保存事实并结束采集。独立 FI Judge 已移除；采集不会隐式调用评测模型、等待 Judge 轨迹或生成评价标记，客户端槽位在上传确认后释放。业务 Trace 仍由普通采集器独立入库，实验编排等待本批 Case 的 Trace 就绪或失败收口，再运行用户显式选择的评估器。历史 FI 判定数据只读保留，旧重评接口返回 410；新 FI 采集完成不代表故障发生或恢复成功。RAS 环内模型判定与恢复链路保持原有行为。

RAS 可靠性执行由 `run-experiment.ts` 将可靠性 ID 分发到 `ras-reliability-evaluator.ts`。新实验只暴露检测恢复 profile：Judge 先通过 `faultOccurred` 判断预期故障是否真实发生；仅当 verdict 为 `met` 时，Zod 契约才接受齐全的 `fault_detected/mitigation_triggered/fault_mitigated` 三维结果并等权计分。门控为 `partial/missing` 时契约要求 `dimensions=[]`，适配器输出三个带原因但无 `score/status` 的评分点，评估器总分为空，通用 `overallAverage` 不把它计入分母。`preset-ras-reliability-fault-injection` 和旧 `preset-ras-reliability` 仅保留历史运行、名称解析与结果展示兼容，不进入新建实验的预置目录；`task_outcome` 也只保留给旧五维历史重评。

“从数据集生成”路径中的 `BatchEvalTask.configJson.evaluationBatchId` 是用户选择的评测任务，也是 case/result 的唯一写入与读取目标；兼容字段 `evalExperimentId` 只在用户未选择评测任务时作为回退。case 状态中的 `evaluatorRunId` 必须写实际使用的 Experiment id，避免执行状态挂在任务 A、评分却落到任务 B。

```mermaid
flowchart LR
    submit["批量提交 Trace"] --> cases["预创建全部 Case"]
    cases --> rows["预创建 Case × Evaluator 结果行"]
    rows --> accepted["202 Accepted / running"]
    rows --> pool["后台受控并发评测"]
    pool --> settle["全部终态后 settle Experiment"]
    settle --> align["analyze-match / 轨迹归因"]
```

### 普通单组实验的执行进度与重试隔离

OpenCode、xiaoO、Pi 客户端发现本次根会话后，通过 `RUNNING(state=TRACE_STARTED, traceId)` 提前回传。公共指令回执在事务内校验 `commandId/clientId`、冻结 correlation 中的 `traceAttemptId/caseRunId/experimentId`，将根 ID 写入对应 Attempt；同轮重复幂等，换根或复用其他轮根 ID 返回冲突。命令终态合并保留已绑定根 ID。进度只读取最新 Attempt，在 Agent 未退出时也可查询唯一的根 Execution 并提供链接；正式回填输出和进入评测仍须等待执行结束及完整 Session。旧轮只能补自己的 Attempt，不能重写当前 Case；前端同轮保留已确认链路，新轮撤下旧链路，阶段和终态不回退。


现有 `GET /api/experiments/:id` 在普通单组实验的 `cases[].executionProgress` 返回当前执行身份、轮次、阶段、更新时间、精确主执行 ID 和各评估器状态。`execution-progress-service.ts` 在只读事务中读取同一份 Case、最新 Attempt、结果及主 Execution，并同步投影当前行的实际输出、链路和评分行，避免拼接不同轮次的数据。生成流程使用 `ExperimentTraceAttempt`，FI 使用当前 `fiRunId`，已有 Trace 直接进入评测；主记录查询按当前用户限定且排除子 Agent。没有唯一主记录时不生成链接。Attempt 已下发时继续读取对应命令：`CREATED/SENT/RECEIVED` 显示等待客户端开始，`RUNNING` 显示 Agent 执行，`SUCCEEDED` 显示等待 Trace 入库；不把服务端下发当作客户端已开始执行。

提前回传的 Trace ID 或已入库的部分根链路只用于关联，不作为 Agent 成功完成的证据。普通实验与 Skill 触发、用例、A/B 共用的阶段投影中，执行失败、取消或待重试仍停留 Agent 阶段；只有成功命令、明确的 `waiting_trace` 状态或 `TRACE_INGEST_TIMEOUT` 才证明已进入入库阶段。历史命令记录缺失时，明确的入库超时仍保留在等待 Trace 入库步骤。失败后的迟到链路可补充查看入口，不改变失败阶段或启动评测；重试身份与进度不回退规则保持不变。Benchmark 继续按执行器上报的业务阶段定位失败，不根据是否有关联链路推进阶段。

普通 Trace 重试通过 `reserveTraceRetry` 在同一事务中锁定实验、校验调用方看到的旧 Attempt、创建新 `queued` Attempt、清空 Case 旧链路和重置结果。执行调度消费这个预占 Attempt，不额外创建一轮。数据库事务和 `(caseId, attemptNo)` 唯一约束负责多进程互斥；进程内锁只用于快速拒绝重复请求。最新 Attempt 无论处于排队、失败还是取消状态，旧 Attempt 均不得绑定当前 Case；历史回收也只检查最新 Attempt。客户端返回历史 Attempt 的 Trace ID 时以 `TRACE_ID_REUSED` 终止，不自动重试，也不按输入文本或最新记录猜测主链路。

评测行通过状态、`updatedAt`、单调递增的 `attempts` 和当前 Case 执行身份竞争领取；写回须同时匹配领取时的计数、Execution/Task/FI Run 和最新 Trace Attempt。重置评测递增计数，不归零，防止旧完成写入新的评测轮次。外层调度异常不再无条件覆盖可能已重置的结果行。`attempts` 同时包含重置的隔离计数，不应解释为精确模型调用次数。

列表每 2 秒串行轮询；打开弹窗、恢复焦点及重试受理后触发刷新。前端同时校验请求顺序、执行轮次、快照版本和阶段，拒绝回退；拒绝某行快照时同步保留该行原有结果，不能只保留进度文字。仅显式的新执行或新评测轮次允许重新进入对应阶段。`/trace?executionId=...&taskId=...` 优先按具体 Execution ID 查询、选中和渲染，找不到时明确提示，不回退到同一会话的其他记录。客户端上报机制和普通 Case 详情布局保持原样。

## 后端流水线：Benchmark Agent 执行与回传

```mermaid
flowchart LR
    parquet["本地 Verified Parquet"] --> official["官方 load_swebench_dataset"]
    official --> isolate["Adapter 白名单拆分 Public / Private"]
    isolate --> create["POST /api/experiments\ndatasetKind=benchmark"]
    create --> freeze["冻结 Dataset / Case / Client / RunConfig"]
    start["POST /api/experiments/:id/run"] --> split["Adapter 拆分 Public / Private"]
    split --> task["Adapter 构造完整 Prompt\n并校验 AgentTaskEnvelope"]
    task --> outbox["事务保存 Task + digest + Outbox"]
    outbox --> dispatch["RUN_BENCHMARK_CASE\nWSS / HTTPS 长轮询"]
    dispatch --> accepted["COMMAND_STATUS accepted\nrunId/digest 匹配"]
    accepted --> workspace["按能力 ID 选择 Workspace\nAgent Runtime + Artifact Collector"]
    workspace --> agent["Agent Runtime 执行\nOpenCode 解析结构化事件"]
    agent --> patch["收集 model.patch"]
    agent --> earlyFail["无模型响应时提前失败"]
    patch --> artifact["POST /api/benchmark/v1/artifacts"]
    artifact --> cleanup["清理工作区"]
    cleanup --> complete["POST /runs/:runId/complete\nRun=submitted"]
    complete --> validate["Adapter 校验 Artifact\n重算 size + SHA-256"]
    validate --> evaluation["事务冻结 EvaluationJob + Outbox"]
    config["运行时配置快照\n文件热加载 + env 兜底"] --> health
    evaluation --> health["GET Evaluator /health"]
    health --> evalDispatch["POST Evaluator /api/v1/evaluations"]
    evalDispatch --> evalAccepted["202 + evaluationId/digest 匹配\nrunning_evaluator"]
    evalAccepted --> download["Evaluator 经受控 API 下载 model.patch"]
    download --> runtime["按 Catalog 准备并缓存\nBenchmark Runtime"]
    runtime --> entrypoint["统一 evaluator doctor/evaluate\n文件输入输出契约"]
    entrypoint --> harness["SWE-bench: 官方 make_test_spec + run_instance\n每 Case 独立容器"]
    harness --> evalCleanup["Harness 清理 + Controller 标签兜底清理"]
    evalCleanup --> evidence["POST evaluation artifacts\nreport/test_output/run_instance.log"]
    evidence --> raw["POST evaluation complete\nRaw Result 先落库"]
    raw --> normalize["冻结任务 + 证据闭合校验\nAdapter.normalizeResult"]
    normalize --> continuation["事务写终态 + continuation pending\n租约续跑可恢复"]
    continuation --> settle["按最新重试叶子收敛实验\nexpectedCaseCount 固定分母"]
    settle --> query["GET /api/experiments/:id（浏览器）\nBenchmark 专用只读查询保留"]
```

导入阶段要求真实 Verified 数据恰好包含 500 个唯一 Case。同一实验固定单 Case 串行。`benchmarks/*/benchmark.yaml` 是接入唯一 Manifest，构建期 Catalog 把 Adapter 和 Evaluator 描述装配进三端；核心链路不直接 import 具体 Benchmark。执行器只接收 Public；Private 留在服务端，完整 Prompt 由 Adapter 生成。执行下发和评测下发都先持久化再联网，连接结果未知时使用同一 `runId + requestDigest` 重发；`SERVICE_BUSY` 延迟重试，`RUN_ID_CONFLICT` 永久失败。执行器按统一信封中的能力 ID 选择工作区、Agent Runtime 和每个 Artifact Collector；准备独立 Git 工作区后同时设置子进程 `cwd` 与 `PWD`，收集 diff 时排除协议保留路径 `model.patch`。执行器先逐个上传 Artifact，再清理工作区，最后回传终态。Agent Insight 随后校验 Patch 并下发包含隐藏测试配置但不含 gold patch 的 EvaluationJob；评测服务通过仅限受控网络访问的 Artifact API 获取 Patch。常驻通用 Controller 容器把 Docker Socket 映射到宿主 Docker，按 Catalog 为首个任务准备并缓存 Benchmark Runtime，再通过统一文件 Entrypoint 执行实例 Evaluator；SWE-bench Entrypoint 仍只在自己的 Runtime 与每 Case 容器中运行官方 Harness。Harness 自身清理后，Controller 再按 evaluation 标签兜底删除遗留容器，然后回传三类证据和 Raw Result。平台先冻结 Raw Result，再归一化和投影；`resolved=false` 是有效业务失败，镜像、Docker 或 Harness 失败才是无分的系统失败，清理异常作为独立事实保留而不覆盖已生成的官方判分。相同 completion 以 digest 幂等重放，不同内容冲突；Raw Schema/映射失败返回非重试 422 并把 Case 收敛为 `evaluation_failed`，数据库持久化失败才保留可重试状态。实验仅在终态 Case 数严格等于 `expectedCaseCount` 时结束；全部评估结果成功写 `done`，成功与失败并存写 `partial`，全部失败写 `failed`。查询服务使用固定 Case 分母计算 `resolvedRate`，只返回安全 `nativeMetrics` 和 Artifact 描述，完整官方报告通过归属校验后的证据下载访问。

Benchmark 的执行目标发现与普通实验共享客户端能力真源：从客户端上报的 `platforms[].agents/models` 中筛选支持普通 Trace 生成、`RUN_BENCHMARK_CASE` 且可回传 Trace ID 的平台。Adapter Manifest 只校验 Benchmark 固定能力；所选平台在候选查询和创建实验时动态追加 `agent-runtime/{platform}/v1`，执行器守护进程也只为同一批就绪平台注册 Runtime。平台、Agent 或能力在创建前失效时拒绝创建，不进入持久化调度。

前端接入不建立第二套流程：受控导入同时生成只读 `AgentEvalDataset` 公共投影和私有 `BenchmarkDataset`；通用实验创建按公共数据集类型在服务端分流并预建每 Case 的 Official/普通评估结果。Agent 成功后把 Trace ID 绑定回 `ExperimentCase`，Official 完成后再运行不依赖参考答案的补充评估器，全部结果终态后继续下一 Case 并收敛实验。Case 重跑创建新的 `BenchmarkCaseRun`；Official 单项重评复用最新 Patch、新建 attempt，且全局只允许一个重评任务。

第一阶段在 Agent 子进程与 Artifact 收集边界做确定性失败收敛，`BenchmarkCaseRun.status` 统一进入 `execution_failed`，具体原因保存在 `failureCode` 并由详情页映射展示。OpenCode 执行直接解析 `opencode run --format json` 事件，不等待 Trace 异步入库：结构化 `session.error`/错误事件按确定证据分为 `MODEL_UNAVAILABLE` 或 `MODEL_ERROR`；`session.idle` 或正常退出时若从未看到非空文本、推理、工具或 step finish 则为 `MODEL_NO_RESPONSE`；进程仍活着但默认 90 秒内没有首个模型活动则为 `MODEL_START_TIMEOUT`。以上失败会立即 TERM/KILL 进程组；已观察到模型活动后才继续使用冻结的 Agent 总超时，超时使用 `AGENT_TIMEOUT`。其他非零退出使用 `AGENT_EXIT_NONZERO`；模型已运行但必需 Patch 为空时使用 `AGENT_NO_OUTPUT`。这些确定性失败立即停止当前 Case，不进入 Artifact 上传或 Official Harness，也不参与自动重试；用户修复外部条件后通过 Case 重跑开启新的 Run。

共享 `scripts/agent-run-diagnostics.cjs` 在通用模型分类前识别确定的存储证据：`ENOSPC` / `no space left on device` 返回 `ENOSPC`，`EDQUOT` / `disk quota exceeded` 返回 `EDQUOT`。客户端事件处理、进程结束检查和 OpenCode SDK 的结构化失败都保留具体分类，只有通用结构化错误才回退 `MODEL_ERROR`；正常回答和工具输出中的错误示例不触发失败。Pi 解析器使用中性的 `Pi runtime:` 前缀，仍等到最终事件或进程退出判断失败，成功的后续 assistant 消息可清除重试期间的旧错误。进程退出 0 不会覆盖已经确认的终态存储错误。

Benchmark 的 `failure-presentation.ts` 对新存储错误提供独立标签，并仅对历史通用执行错误码（`MODEL_ERROR` / `AGENT_EXIT_NONZERO` / `WORKSPACE_PREPARE_FAILED` / `EXECUTION_FAILED`）或缺失错误码按明确存储证据修正展示；已明确为超时、模型不可用或 Harness 失败的记录不被覆盖。展示模型保留 `originalCode`，数据库原始码、消息、Case 状态和评分均不回写。平台更新即可修正历史提示；新执行任务的分类依赖执行客户端同步更新并重启。

平台运行两类 Benchmark watchdog。Agent Run 在启动时先扫描一次，此后每 30 秒扫描 `running_agent/collecting/uploading/cleaning`：进度为 `preparing` 时阈值 7 分钟，其余 `running_agent` 取冻结 `timeoutSeconds + 90s`，后三阶段固定 5 分钟。Evaluation 同周期扫描 queued/dispatch 不确定、运行 Harness、证据收集/上传/清理和 `normalizing`：除 Harness 取 `timeoutSeconds + 90s` 外，其余阶段固定 5 分钟。活性一律使用服务端接收时间。watchdog、完成回调和下发响应分别以状态/活性时间及 outbox `attemptCount` 做 CAS；胜者写终态，迟到 completion 或 dispatch 不能复活已回收任务。终态事务先持久化结果行、Case 状态和 `continuationStatus=pending` 再 ACK；持久化 continuation 使用递增 attempt 作为 owner lease，服务重启或下次 watchdog 可恢复，且会跳过已经完成的补充评估器。旧 Run 发现后继重跑时直接停止，不能覆盖新投影。执行器把 `complete_pending/upload_pending` 从 Agent 串行槽中拆成独立投递 lane，持久化失败次数和下次投递时间，采用 5 秒起步、最大 5 分钟的指数退避；单次 HTTP 回调 30 秒超时。投递 lane 与新 Agent 任务可并行，重启后均从磁盘状态恢复。Git Workspace Provider 的 fetch 单次超时为 120 秒，只对白名单瞬时网络故障进行总计 3 次尝试，退避为 1 秒、2 秒并附加小幅随机抖动；每次尝试前重建仓库，避免超时遗留 lock/半包，最后一次以 invocation-local `-c http.version=HTTP/1.1` 兜底。fetch 使用独立进程组，超时先 TERM、2 秒后 KILL，并禁用交互式凭据提示；永久仓库、revision、鉴权、证书和磁盘错误不重试。

SWE-bench 的归一化不信任单一回传字段。平台把冻结 `EvaluationJob` 和重读、复核 size/SHA-256 后的 `report.json` 一起交给 Adapter；Adapter 要求实例一致、严格 JSON boolean、`FAIL_TO_PASS/PASS_TO_PASS` 与冻结名单完整且唯一、Raw Result 计数与官方报告一致，并精确验证三类证据契约。字符串 `"false"`、错误实例、空/缺失/重复/未知测试或证据内容漂移都收敛为无分的分类错误，不能产生 pass；运行架构不参与结果准入。Controller 对超时后的进程退出 0 仍固定判为 `EVALUATION_TIMEOUT`，且仅接受结构和状态均匹配的 callback ACK。实验结果查询只采用 Case 重试图中的叶子 Run，并以 `createdAt + id` 稳定排序，避免旧尝试重复计分。

评测通信配置由 `EvaluatorRuntimeConfigProvider` 统一提供：每次相关操作从 `data/config/benchmark-evaluator.env` 读取 Evaluator URL 与 HTTP 策略的完整快照，文件缺失时回退进程环境变量。合法原子替换在下一次操作生效，非法或半写入更新继续使用上一份有效配置。Agent Insight 的健康检查与任务下发、Controller 的接单、Artifact 下载及进度/证据/完成回调都不发送或校验 Authorization，安全边界由双向白名单、安全组或防火墙承担。Agent Insight 从实验启动请求的 `Host` / `X-Forwarded-*` 自动推导并冻结公开回调地址；Evaluator 可通过 `EVALUATOR_AGENT_INSIGHT_BASE_URL`（启动参数 `--platform-base-url`）覆盖其实际下载 Artifact 和回调 Agent Insight 的网络地址，未配置时沿用任务中冻结的地址。执行客户端不增加独立部署配置：安装 `curl` 已写入的 `insightBaseUrl` 同时用于 Artifact 上传、进度和完成回调，因而 Agent Insight、执行客户端、Evaluator 三机分离时也不会误用任务中的 loopback origin。可选的 `AGENT_INSIGHT_BENCHMARK_EXECUTOR_CALLBACK_BASE_URL` 仅作为旧客户端和冻结协议的兼容字段；新版客户端仍校验其 HTTP(S) 协议和精确 Run 路径，但不将该 origin 作为出站目标。Benchmark 执行任务本身通过现有客户端 WSS/长轮询控制通道下发，不要求客户端开放端口。执行 Outbox 仍冻结回调 URL 以保持 digest 和旧客户端兼容；已冻结任务不会被改写。新 Evaluation 冻结目标 URL 与配置修订；已冻结旧目标的重试不会自动改用新地址。Linux/macOS 上由 `evaluator.sh start` 构建和常驻运行不含具体 Harness 的通用 Controller；脚本不接受 Benchmark 选择或预热参数。任务到达后，Controller 按 Catalog 检查内容摘要相符的 Runtime 镜像，本地缺失时先拉取，源码部署且远端制品不可用时才用接入包 Dockerfile 构建。SWE-bench Harness 的固定源码、Python 环境和依赖仅存在于 SWE-bench Runtime 镜像。新 Controller 镜像就绪后，脚本每次都重建同名容器；Doctor 成功后精确清理旧 Controller 镜像，但保留命名 volume、Runtime 镜像与全部 Case 镜像。Node 基础镜像名称保持官方值并复用宿主 Docker daemon 的 registry mirror；Case 镜像默认同样使用官方名称并复用宿主 registry mirror。x86-64 官方模式默认按顺序尝试两个公开 SWR Verified 仓库的 `<repository>:<instance_id>`；`SWE_BENCH_VERIFIED_MIRROR_REPOS` 可覆盖默认列表，显式空值可禁用。成功后恢复官方 tag，并把命中的镜像引用、候选仓库和 registry digest 写入 `resolved-image.json`；候选全部失败后继续尝试 `SWE_BENCH_IMAGE_PROXY_PREFIX`，最后回退官方地址。ARM64 和 Epoch 路径不读取 Verified x86-64 镜像列表。在线 Case 镜像优先冻结 registry digest；`docker save/load` 离线导入且没有 `RepoDigests` 时冻结不可变 Image ID。部署脚本不修改宿主全局配置。默认 Doctor 不准备 Runtime 或 Case 镜像，显式 Smoke 和真实任务才按需准备 Runtime；Case 镜像仍由具体 Benchmark 实现按任务拉取。

OpenCode 的 `runExperimentCase()` 使用 `createOpencodeFailureMonitor` 实时消费 stdout 生命周期 `session.status.retry` 和 stderr 中明确的运行时错误（含分段、ANSI、无换行尾段）。`session.error` 和鉴权/配置错误立即终止；retry attempt ≥ 2 或首次错误后 10 秒无有效模型响应/工具活动时以 `MODEL_ERROR` 终止。相同 attempt 的重复事件不计为新重试，有效活动清除当前错误窗口；该窗口覆盖整个运行期，不依赖首响应计时器。失败一经确定不会被迟到输出或退出码 0 覆盖，退出与取消均清理计时器。没有错误证据仍保留 90 秒首响应保护。此监控仅接入 OpenCode，不改变 Pi/xiaoo 的平台事件策略。普通实验、Benchmark、Skill 客户端执行共用此路径；错误诊断先脱敏，再沿既有失败回传链路展示，不等待成功 Trace 或启动评分。

`trace-retry-policy.ts` 是 Trace 生成与灰度编排的公共错误码重试规则。`MODEL_START_TIMEOUT` 归类为 `agent_timeout`；模型错误、无输出、取消等均不可自动重试。`shouldAutoRetryGrayscaleExecution` 对已走客户端 Trace 链路的任务禁用外层自动重跑，避免内部执行预算结束后再触发两轮；旧服务端路径仍按统一错误码允许临时执行错误重试。用户手动重试策略不变。

真实 OpenCode CLI 并不保证打印 `session.status.retry`，因此不能仅测试模拟 stdout。`opencode-experiment-events.cjs` 将本地 `opencode-experiment-events.mjs` 插件追加到子进程的 `OPENCODE_CONFIG_CONTENT.plugin`，保留已有配置与插件，使用随机运行 token 和专用 fd 3 NDJSON 管道，不写用户全局配置。插件先确认 ready，再绑定新建的首个根 Session；忽略其他根会话和子 Agent，只转发脱敏错误、retry 次数与模型活动标记，不发送正文。模型活动必须来自已确认 assistant 消息，避免用户输入清除首响应保护。通道事件接入既有 `inspectOpencodeRunEvent/createOpencodeFailureMonitor`；stdout/stderr 保留兼容，不承担原始重试事件的唯一来源。启动 30 秒未确认 ready 或成功退出前未 ready，使用不可自动重试的 `EVENT_MONITOR_UNAVAILABLE`；Run facts 保存 `eventMonitorReady/eventSignalCount`，并将该通道发现的模型活动来源标为 `event-channel`。客户端安装包同时包含两个事件文件，更新后需重启。

`test/opencode-event-channel.test.ts` 覆盖跨会话过滤、配置保留、用户输入排除与脱敏；设置 `OPENCODE_EVENT_TEST_CLI` 为真实 OpenCode 可执行文件后，通过独立临时目录与本地 HTTP 模拟模型验证 401、断连重试、恢复输出和真实事件到达，不使用用户模型凭据。

普通 `RUN_EXPERIMENT_CASE` 的取消链路现与 Benchmark 一样持久化运行状态：客户端在 `<client>/experiment-runs/<commandId>.json` 记录接受、子进程 PID/启动身份、终态及退出确认，取消意图继续写入 `cancelled-experiments`。重启时在接收新任务前恢复未结案记录：先核对旧进程身份，再终止仍存活的对应进程组；确认退出后记录终态，服务端原有取消对账随下一次回执结案。正常停服会先取消并等待活动实验结束，避免执行命令因客户端重启丢失回执。无状态的旧版本运行任务不能推断退出，返回 `RUN_STATE_UNAVAILABLE` 并保持待确认；PID 身份不符或进程组退出未确认则返回 `RUN_PROCESS_UNCONFIRMED`，不向复用 PID 发信号。用例分析、A/B 与普通实验生成 Trace 共用此链路；Benchmark 保留自身的 durable run store。

### xiaoo 实验 Runtime Adapter

xiaoo Collector 的上传配置按完整来源选择：完整环境变量对 → 当前 RAS 安装配置 → 仅当 RAS 配置文件不存在时使用旧 FI 配置。禁用、损坏或不完整的 RAS 配置不会回退旧密钥，401 也不轮换其他身份重试。此修改局限于 `scripts/xiaoo-trace-collector/`，不改变 RAS/FI 自身或公共 OTLP API。

安装器使用 `exec python3` 启动 Hook，使父进程稳定为 xiaoo；Collector 用父进程 PID 与启动时间派生进程作用域，在 `_active_sessions/<scope>/` 维护活动 Session。显式 Session ID 优先，无 ID 事件仅在该作用域有唯一未过期 Session 时归属；多个候选、进程识别失败或缓存损坏时跳过。idle/终态释放该 Session 的关联，即使上传失败也不占用活动关联（Trace 缓冲仍保留）。旧 `_active_session.json` 不读取。升级需更新安装文件并重启 xiaoo，禁止盲目重放已串线的旧 Trace 缓冲。

Collector 只在生命周期终态 flush 时构建根 Agent span，并写入 `agent.insight.trace.completed=true`。通用 OTLP 聚合器仅在看到该显式标记时投影 `trace_completed_at`，由存储层写入 `Session.endTime`；因此退出 xiaoo 后列表立即从“执行中”收敛为“已完成”，不会以普通 span 的结束时间误判其他 Agent 的运行状态。

xiaoo 模型发现通过 Python 3.11+ 标准库 `tomllib` 读取原生 `[llm]`，正确处理行尾注释、字符串中的 `#`、转义和段落边界；非法 TOML 产生不含配置正文的错误，不上报拼接了注释的模型 ID。launchd/systemd 下运行 xiaoo 时，`buildAgentProcessLaunch()` 用当前用户的 POSIX 登录交互 shell 恢复已保存的终端环境，再恢复 Case 工作目录并以独立 argv `exec` 原始 CLI。密钥仍由 xiaoo 的原生配置、密钥存储和 provider 默认变量规则解析；客户端不持久化或上传密钥，也不创建额外 `model.env`。shell 启动 stdout/stderr 丢弃，CLI 输出使用独立管道，因此 profile 中的输出不会污染 Trace 或诊断。shell 与 CLI 共用现有进程组和超时，OpenCode 继续直接启动。环境只存在于该 Case 子进程，不导入常驻客户端的全局环境。

`scripts/reliability-client.cjs` 的 `runtimeAdapters` 注册表提供 OpenCode/xiaoo 的命令构造、事件解析、能力探测和无输出错误码，`runExperimentCase()` 共用进程启动、工作目录、stdout 分行、模型活动计时、TERM/KILL、错误分类和状态回写。xiaoo 使用 `--cli run --format json --agent defaultagent --title <caseRunId> -p <input>`，旧版原生 CLI 可省略 `--cli`；显式 `provider/model` 拆成两个参数。

xiaoo 只从 `session_start` 事件认领本次 Session，避免误取工具输出中的其他 Session ID。客户端回报的协议字段 `traceId` 是原生 Session ID，按 `Execution.taskId` 绑定：Collector 同时上报原生 `session.id` 与 SHA-256 派生的 span `traceId`，服务端优先采用 `session.id` 聚合，因此不得把 span 哈希当作实验绑定键。`test/reliability-client-xiaoo.test.ts` 直接调用现有 Python Collector，再走真实 normalize/aggregate 校验这一契约。

xiaoo 原生 JSON CLI 可以只返回 `session_start` 和最终 `response`，工具调用后最后一轮没有文本时 `raw_reply` 为空，即使此前已执行工具。因此空 `response` 不提前终止进程；无输出判定延后到正常退出。执行器为每次运行创建私有临时目录，通过内部环境变量 `AGENT_INSIGHT_XIAOO_ACTIVITY_DIR` 传给 Collector；Collector 仅在非空模型文本/推理或具名工具执行后原子写入活动记录，按 Session ID 的 SHA-256 分文件，内容只有 Session ID、活动标记和时间。该记录独立于上传成功后删除的 Trace 缓冲，不依赖平台网络或同机部署。退出码为 0 且没有明确错误/超时的情况下，stdout 未识别活动时才读取本次运行、同一 Session 且时间有效的记录，回报 `modelActivitySource=collector`（直接识别则为 `stdout`）；结束后清理临时目录。用户输入、根 span 完成标记和其他 Session 记录不能作为活动证据；此兜底也不会跳过必需 Patch 校验。需要同时更新客户端和 xiaoo Collector，旧实验不会自动改判。

能力发现探测 CLI 的 JSON/Agent/title 支持以及 Collector 安装注册；帮助命令探测按二进制文件指纹缓存最多30秒，失败不永久缓存。Benchmark runtime 注册表在常驻客户端启动时建立，安装或更新后需重启客户端。Collector、安装入口、OTLP 接口与官方评测逻辑继续复用。xiaoo 错误事件复用 `MODEL_UNAVAILABLE` / `MODEL_ERROR` 分类，无模型活动返回 `AGENT_NO_OUTPUT`，超时和进程失败沿用通用错误码。xiaoo 默认仅使用实验总超时：当前版本的增量模型事件尚未完成真实验证，不能将最终 `response` 未到当作首模型无响应。显式传入 `firstModelResponseTimeoutSeconds` 时仍可复用首响应计时；OpenCode 默认90秒保护不变。

### Pi Agent 实验 Runtime Adapter

`runtimeAdapters['pi-agent']` 将平台 ID 与可执行名 `pi` 分开，复用 `runExperimentCase()`、登录 shell、首响应/总超时、进程组终止、控制回写以及 Benchmark workspace/Git/patch 链路。不增加 API、数据表、Pi FI 支持或 stdout-to-OTLP 上传器；已有 Extension Collector 与 OTLP Adapter 保持不变。

启动参数为 `pi --mode json --session-id <random-launch-id> --no-approve --print [--name <caseRunId>] [--model <provider/model>]`，Prompt 通过 stdin 传入，避免 Pi 将 `@文件` / `--参数` 解释为 CLI 语法。`--session-id` 会续开已有 Session，因此每次 launch 都生成随机 ID，包括重复下发和同一个 Case 的重试。模型凭据继续由 Pi 原生配置解析；`--no-approve` 禁止项目资源自动加载，但不构成工具执行沙箱。

Pi 使用每次运行独立的 `createEventInspector`，只消费完整 JSON 行（含退出时无换行的最后一行），stdout/stderr 流启用 UTF-8 解码。只有顶层 `session.id` 与本次 ID 一致才回报 `<base>__task0`，对应 Collector `before_agent_start` 派生的 task Session ID 和 `Execution.taskId`，不采信工具返回的嵌套 Session。assistant delta / 有内容的最终 message / 工具事件计入模型活动；用户消息及重试通知不计入。临时错误暂存，成功 assistant 消息清除旧错误，等待 `agent_settled` 后才判断最终结果，并等待进程退出让 Collector 完成收尾上传。新增 `TRACE_ID_MISMATCH` / `AGENT_INCOMPLETE` 分别表示错 Session 和退出前缺少完成事件；模型、无输出、超时错误沿用共享分类。默认复用 OpenCode 的 90 秒首响应保护，收到模型活动后仍由 Case 总超时约束；可显式覆盖首响应时间。

能力探测要求 Pi 至少 0.82.1 且实际支持必需参数；检查标准安装目录的 manifest/extension、全局 `settings.json.packages` 注册与有效 Collector config，并在独立 Node 进程调用现有 `selfCheck()`，逐项确认 `configured/endpoint/spoolWritable`。这是本地检查，不验证远端鉴权。包过滤采用保守规则：支持标准安装产生的路径注册和单一显式 extension；关闭 autoload 或其他无法确认的过滤形式不声明 ready。`PI_CODING_AGENT_DIR`、`AGENT_INSIGHT_USER_HOME` 与 `AGENT_INSIGHT_PI_CONFIG` 遵循各自原有语义。Pi 能力在 FI inventory 非空时仍独立合并；不就绪时同时关闭 `returnsTraceId` 与 runtime ready，实际启动前再次检查。

CLI/Collector 就绪检查保持 3 秒单命令超时及 5 分钟缓存，文件指纹变化即时失效；30 秒能力扫描只检查 settings/models/auth、Collector 与可执行文件，不扫描 Pi 历史 Sessions。`probePiRuntime()` 不再同步调用模型目录，只读取就绪信息和已缓存目录。`refreshCapabilityReports()` 并行等待隔离 FI inventory 与 `refreshPiModelCatalog()`，完成后才上报能力。模型目录通过异步 `spawn` 执行 `--no-approve --list-models`，允许 20 秒，不阻塞主进程心跳；输出合计限制 1 MiB，超时/输出超限杀进程组，服务退出也清理未完成探测。同一配置的并发探测合并为一次；成功缓存 5 分钟，失败保留同指纹上次成功列表并在 30 秒后允许重试，无旧列表时保留“平台默认”，配置变更不沿用旧目录。有效空目录与超时、异常退出、格式错误明确区分，日志 `Pi model catalog` 只记录固定错误码、数量、耗时和重试周期，不记录原始 stdout/stderr 或密钥。模型发现不影响 Collector 就绪判定。

实验第二步的环境检查不调用或等待上述全量刷新；它只检查本次数据集与所选 Agent，复用已验证事实增量同步相关能力和 Profile，随后回报就绪。可靠性检查只读取所选平台的 FI 适配和所需故障定义，不扫描其他平台或完整模型目录。恢复时依据持久化上下文对当前组合做只读复查，再增量同步；不会直接回放旧的就绪结论，也不会在恢复时自动重装。终态通过 HTTP 确认，未确认结果保留并定期重试，已过期或不存在的服务端任务停止补报。Benchmark Runtime 列表在能力同步后动态更新，安装或修复后无需为此重启客户端。

`test/reliability-client-pi.test.ts` 覆盖慢于 3 秒时仍可发现模型且定时器持续运行、并发去重、失败重试与成功缓存保留，以及隔离启动、重试、能力合并及真实 Collector→normalize→aggregate 契约；设置 `PI_EXPERIMENT_TEST_CLI=/absolute/path/to/pi` 可额外运行隔离本地 HTTP provider + 真实 Pi/Collector 的测试，不使用真实模型凭据。

模型目录探测也通过 `buildAgentProcessLaunch()` 启动，复用执行时的用户 shell、环境与启动输出隔离，并从 `child.stdio[stdoutIndex]` 而非固定 stdout 读取结果。bash 交互登录会关闭 fd 3–19，因此无 profile 的引导 shell 先将私有管道移至 fd 20/21，再 exec 登录 shell；实际 CLI 启动前还原 stdout/stderr 并关闭额外描述符，进程组管理不变。缓存 key 包含 supervisor、shell、HOME/ZDOTDIR；shell 配置变更需要重启服务。客户端完整接受 Pi 列出的模型，不做额外白名单、凭据有效性/余额/权限探测或逐模型调用。

实验向导通过 `RuntimeModelSelect` 为 Pi、OpenCode、xiaoo 等平台提供同一个可搜索模型选择器，复用 `ui/popover`、`ui/input` 和 `ui/button`；`normalizeRuntimeModels()` 按完整 ID 去重并保留首个非空友好名称，每个选项仅渲染一行，ID 保留在搜索索引、`title` 和提交值中；`filterRuntimeModels()` 分别对名称及完整 ID 做大小写不敏感的字面 `includes` 匹配，不再使用跨字符子序列或多关键词拆分。搜索不修改 `genModel`，选择仍提交原始完整 ID，主机切换重置搜索状态，目录为空仍提供空 ID 的“平台默认”，不改变实验 API 契约。`test/runtime-model-search.test.ts` 覆盖去重、单行展示、大小写与连续子串边界、400+ 模型不截断和选中值渲染。

## 后端流水线：Skill 生成与优化
```mermaid
flowchart TD
    gen["POST /api/skill-generator/chat"] --> bridge["skill-generator-opencode-bridge\n(StreamSkillGenerator*)"]
    bridge --> agent["runGeneralAgent / generateSkillStream\n(deepagents + OpenCode)"]
    agent --> files["SKILL.md + assets (FilesState)"]
    files --> save["SkillGeneratorSession (Prisma)"]

    opt["POST /api/skill-opt/chat"] --> optbridge["skill-opt-bridge\n(StreamSkillOpt*) — checked SkillIssues"]
    optbridge --> agent
    agent --> draft["SkillOptIteration draft → publish as new SkillVersion"]
```
引擎：`engine/skill-generation/index.ts:generateSkill*`、`general-agent/runner.ts:runGeneralAgent`、`lib/skill-generator-opencode-bridge.ts`、`lib/skill-opt-bridge.ts`。静态合规检查：`engine/skill-issues/static-evaluator/index.ts:runStaticEvaluation`。

### Skill 工作台

Skill 实验列表的“同配置实验”复用 `/api/experiments` 的 `createMode=same-config` 入口。带 `grayscaleTaskId` 的工作台实验由 `cloneWorkbenchExperimentFromFrozenConfig` 重新创建 Experiment 和 GrayscaleTask，并保留原任务冻结的 Skill 文件、客户端目标、运行参数以及未删除的 Case；新记录使用新的 `evalExperimentId`、`grayscaleTaskId` 和 `sourceExperimentId`，随后由灰度任务入口启动。只分析已有 Trace、没有 GrayscaleTask 的用例实验沿用普通实验克隆与运行路径。“复用同配置”读取实验详情中的安全配置并预填内嵌 `ExperimentWizard`，校验当前 Skill、版本和模板后仍走原工作台创建流程。三种 Skill 实验的新建向导、服务端默认名和同配置克隆共用 `defaultSkillExperimentName`，其时间部分与普通实验共用 `formatExperimentTimestamp`；用户填写的名称不追加时间。

`/skills` 是正式 Skill 工作台；`/skill-workbench` 保留为兼容别名，`/config/skills` 渲染原资产管理能力。旧生成、评测、A/B 与优化 API 未删除，工作台通过服务端适配层复用它们。生成和优化的 SSE 是发起页面的低延迟实时视图，领域执行与最终同步由服务端持久化任务完成；运行开始时先创建 Agent 消息，流事件在内存中合并并限频更新同一行，串行 checkpoint 的最终 flush 先于任务 `done/failed`。观察页面按任务状态读取这些增量快照，因此刷新、复制会话 URL 或在另一个页面打开同一 `sessionId` 时都能继续追赶；同一会话和任务类型在服务端拒绝并发运行。评估、实验和复测同样以数据库状态作为恢复真源，因此任何站内导航都不会取消已接受的运行。生成/上传与优化候选在发布前都只保存不可执行的文件快照。静态评估状态按当前文件 hash 恢复，UI 将“评估器执行状态”和“无 high 的质量门禁状态”分开显示；评估中持续轮询并禁用发布，完成后清理旧的门禁错误。门禁阻断时，UI 可显式把当前问题集交给既有 Skill 优化 Agent；生成/上传来源会把 Agent 输出回写为同版本工作快照并重新静态评估，正式管理版本则继续形成独立 `SkillOptimizationRecord`，二者都不会自动发布。Skill 实验与全局实验共用执行模型但按 `scope` 隔离列表。实验创建时冻结客户端执行目标、模型 ID、数据集、Case 顺序、评估器、Skill 版本与对应快照；用例/A-B 的服务端评估模型配置与客户端执行模型是独立契约。客户端密钥始终由其本地 OpenCode 配置读取，不进入实验下发 payload。

OpenCode 环境预检与客户端执行前共用 `scripts/opencode-connection-config.cjs` 的 `checkOpenCodeModelConfig()`。`services.checkAgent()` 供普通、Skill 和原生 Benchmark 环境适配器复用；`runExperimentCase()` 覆盖实际客户端执行，并在 Skill 隔离或缓存工作区准备后使用该工作区的 cwd/env 检查，将解析后的模型固定到本次调用。模型优先级为显式选择、Agent 默认、全局默认；未选 Provider 和 MCP 不参与模型连接的脱敏恢复。所选 Agent 被禁用或仅为子 Agent、Provider 被禁用、连接地址无效、Key/请求头为空或引用未解析、认证记录不完整时返回脱敏的 `MODEL_UNAVAILABLE`。

1.x 公共检查按完整 ID 接受生效配置 `provider.<id>.models` 中明确声明的自定义模型，前提是所选连接、认证、Provider 开关及模型黑白名单校验通过；未声明的模型再用 `opencode models` 确认。配置声明使用模型键而非展示名称，不依赖 CLI 必须列出自定义模型，与候选发现的合并口径一致。2.x 保持原生 `api --standalone model.list/model.default` 检查，仅接受原生目录中启用的模型，不回退到 1.x 配置或文本目录。1.x 目录子进程设置 `OPENCODE_DISABLE_MODELS_FETCH=1` 和 `OPENCODE_DISABLE_AUTOUPDATE=1`，不传 `--refresh`，不执行 `run` 或真实推理探测；内置 Provider 的注册及原生认证能力交由原生目录判断，自定义 Provider 额外校验配置、认证存储、环境变量或认证请求头，本地回环免密连接保留。检查只返回解析后的模型 ID，不向服务端传递凭据，不保证远端 Key、权限、余额或网络可用。

环境准备原本在独立 Worker 中执行同步检查；实际 Case 执行通过同模块的 `checkOpenCodeModelConfigAsync()` 在独立子进程检查，整体上限 120 秒，为依次读取版本、配置及模型目录预留时间，支持取消并终止检查进程组，避免额外 CLI 等待阻塞常驻客户端心跳。子进程只回传模型 ID 或脱敏错误；CLI 的配置输出仍留在私有临时文件中。

底层仍复用 `readOpenCodeConfig()` 与现有本地连接恢复规则。配置和目录命令输出写入权限为 `0600` 的临时文件，避免 stdout 管道截断；限制为 8 MiB，每条命令最多等待 60 秒，读取后清理文件。配置解析允许前置插件日志，拒绝多个配置对象、不完整 JSON 和尾部杂项。需要恢复的脱敏连接继续遵守已验证版本与本地来源限制；安装包分发同一模块，源码和安装目录使用同一规则。

Skill 的 1.x 隔离工作区在写入配置前，从客户端账号的 `OPENCODE_CONFIG_DIR`、XDG OpenCode 配置目录或用户 `.opencode` 中选择一套完整的 `@opencode-ai/plugin`、`@opencode-ai/sdk`、`zod`。只复制这三个包的实体文件到隔离配置目录与工作目录的 `.opencode`，并生成仅声明插件依赖的 package/lock 元数据，避免 OpenCode 在新目录中重复自动安装；写时复制可用时由文件系统优化，每个副本保持独立可写。找不到完整依赖时返回 `SKILL_ISOLATION_UNAVAILABLE` 并提示补齐依赖，失败工作区立即清理。用户配置、其他插件与其他依赖不会复制；不引入额外缓存或安装锁，2.x 继续原生隔离流程。

OpenCode 实验进程关闭后，常驻客户端调用本机上传器，以 `AGENT_INSIGHT_UPLOADER_FORCE_SESSION` 限定本次 Trace，最多等待 20 秒；补报失败不改变 Agent 的执行结果，服务器仍通过 Trace 完整性检查后才绑定用例。上传器在账号对应的 checkpoint 中保存 `__pendingSessions`（会话到 spool 文件的映射），未完成 CLI 结束上报或 HTTP 上传失败时继续重检这些文件，进程退出不再依赖 mtime 变化。结束上传成功后移除待处理记录，内容指纹抑制重复上传；指定会话的补报不重传同文件内其他根会话。`waiting_trace` 在详情页显示为“执行已结束，等待 Trace 完成上报”，不再落到“等待执行”。

工作台会话首次从管理中心选择时写入固定 `skillName` 和起始 `workVersion`。会话内每次成功发布只推进 `workVersion`，不会改变 `skillName`；历史任务和优化记录继续保存各轮精确基线。顶部资产选择器是独立的右栏资产状态，不持久化到会话；详情、正式评估、实验和优化记录都读取该 `skillName + version`。正式评估和实验不为资产创建过程会话。重新打开历史会话、开始生成或开始优化时，前端才以过程会话保存的 `skillName + workVersion` 恢复右侧资产。

工作台的“Skill 优化”快捷操作直接提交当前输入框的诉求，准备优化会话成功后才触发执行。生成与优化对话通过快捷操作回调传递各自的输入及忙碌状态，准备阶段使用同步锁拦截重复点击；归并和执行期间复用现有运行锁、取消与质量门禁。没有人工诉求时，正式版本归并已有评估与实验问题，工作快照使用当前有效的静态问题；无可执行依据时明确提示，不构造占位诉求绕过前后端空请求校验。

```mermaid
flowchart LR
    start["新工作台会话"] --> choose["管理中心选择 name + version"]
    start --> generate["生成 Agent + 共享质量规则"]
    start --> upload["上传 UTF-8 Skill 目录"]
    choose --> snapshot["会话工作快照"]
    upload --> snapshot
    generate --> snapshot
    snapshot --> detail["文件详情与下载"]
    snapshot --> eval["同口径静态评估"]
    choose --> experiment["Experiment + GrayscaleTask\ntrigger / use-case / skill-ab"]
    eval --> candidate["优化 Agent → SkillOptimizationRecord"]
    experiment --> candidate
    candidate --> gate["静态门禁 → 待复测 / 放弃"]
    gate --> retest["复制来源配置，仅替换候选 Skill"]
    retest --> decision{"真实得分达到来源基线？"}
    decision -- 否 --> failed["复测失败，记录保留"]
    decision -- 是 --> confirm["用户二次确认"]
    confirm --> version["追加并激活 SkillVersion"]
```

## 后端流水线：故障诊断
`POST /api/fault/diagnosis/stream` 从某个 session/Execution 构建上下文，读取 AgentDebug 上游分析结果并以流式方式回答追问。上游分析由观测页触发：`POST /api/observe/executions/:executionId/agent-debug` 将 `AgentDebugReport` 写成 `running` 后启动 Node 进程内后台任务，任务完成后将 `AgentDebugReportPayload` 持久化到 `AgentDebugReport`；`POST /api/observe/executions/:executionId/agent-debug/skills-analysis` 同样将 `AgentDebugSkillsAnalysis` 写成 `running` 后独立启动 Skills 步骤核验，完成后持久化到 `AgentDebugSkillsAnalysis`。前端 `components/observe/AgentDebugCard.tsx` 会并行触发两条链路，分别轮询 `/agent-debug` 和 `/agent-debug/skills-analysis`，任一结果完成后独立刷新对应区块。后台任务使用 `interactionsHash` 做条件写入，避免旧任务晚完成后覆盖新结果；进程内 active map 用于防重复启动和识别服务重启后的失活 `running`。故障追问上下文读取主诊断报告和新 Skills 分析缓存，不读取旧 `reportJson.skillsAnalysis`。
统一 `agent-debug-diagnosis` Skill 承载三条路线：一键诊断运行 AgentDebug 五模块和全部适用专项诊断器；普通追问保持现有上下文问答；定向查因只在用户症状命中诊断器清单时调用对应专项诊断器，不启动五模块。专项诊断器位于 `skills/agent-debug-diagnosis/detectors/<name>/`，每个目录通过自己的 `detector.json` 自注册，公共 `scripts/detector_runner.py` 扫描、匹配和执行；服务端不维护诊断器名称注册表，也不运行专项诊断器。

一键诊断只启动一次 `fault-diagnosis-agent`。同一个 Agent 先根据 Trace、静态检测和五模块规程生成 `.agent-insight/agent-debug-core.json`，再调用 Skill-local runner 生成 `.agent-insight/agent-debug-detectors.json`，随后由该 Agent 基于真实证据完成通用富化、语义查重和关联，并直接写出 `.agent-insight/agent-debug-final.json`。重复结果进入目标 core finding 的 `supplementalEvidence`，独立结果进入 `detectorFindings`；冻结 core 字段和专项 `facts`、`anchors`、`details` 由 `agentdebug_validate.py --core --detectors` 确定性校验。服务端只准备输入与 trace bundle、启动 Agent、标准化并持久化最终报告、转发流式事件。


`.agent-insight/agent-debug-final.json` 是一键诊断的唯一报告真源。每次运行使用 execution 哈希与 runId 组成的独立 workspace，并在运行前清除该目录的旧 final 文件，Agent 校验新文件后只返回 `AGENT_DEBUG_REPORT_READY`，服务端不再解析或要求模型回显完整报告。AgentDebug 将事件流最长时间设为 45 分钟，并给通用 Agent 配置默认 10 分钟“无有效进展” watchdog；只有心跳而没有真实 session 事件时，watchdog 通过 AbortSignal 中止底层 `session.prompt`。重跑同一 Execution 时会重新生成 `AgentDebugReport.id`，并同时刷新 `ranAt` 与 `updatedAt`；`id` 用于区分当前 attempt，`ranAt` 表示该 attempt 的开始边界。

主诊断过程通过 `progress-observer.ts` 接入通用 Agent 已有的工具开始/结束/失败回调，在工具结束、文件修改和步骤结束时读取完整的 static/core 中间文件。有模块证据才产生对应模块事件；不从工具名称猜测模块完成状态。static 和仅有执行记录的 core 片段仍作为 evidence；core 中明确提供模块结论的条目生成 analysis/completed，表示本轮结果已写入，最终结论仍待 final 确认。Skill 在真实模块边界分别上报 started/update/completed/skipped；全局或跨模块活动使用 `--module overall`，collector 转为无模块归属的 stage 事件，不能归到 System。`agentdebug_progress.py` 追加结构化摘要，collector 只接受当前 runId 的完整 JSONL 行，并将 Trace 引用映射到输入中的真实节点。上报失败不阻断诊断，不修改最终报告或增加诊断模型调用。

`progress-store.ts` 按用户、Execution、runId 将有界快照原子写入 workspace root 下的用户 `.diagnosis-progress/` 目录；每次运行事件单调编号并去重，保留最近 200 条，摘要最多 1000 字符，不保存原始工具输入/输出或模型思维链。记录写入失败时活动任务可返回内存快照与 `unavailable`；服务重启后恢复磁盘中已成功保存的部分。进程仍沿用原有失活任务检测，不自动恢复执行。主任务 runId 为报告行 id；Skills 的 runId 独立生成并保存在现有 analysisJson 内。Skills 在提取、核验和建议生成的实际调用边界记录进展，与主诊断互不等待。

AgentDebug 主诊断后端只向诊断 Agent 提供执行元数据、turn/node/artifact 数量和输入、静态、trace bundle 文件路径，不再把长 turn 摘要嵌入提示词。Skill 依次运行 `agentdebug_static.py` 全量拆分与静态检测、`agentdebug_inspect.py` 生成五模块候选信号并执行有界的 `tail/range/search/repeated-calls` 查询，再由 Agent 补充语义问题和 Phase 2；`agentdebug_validate.py --static` 校验最终报告未删除静态 step、issue 或 Phase 1 证据。超过 4000 字符的节点输入/输出由 trace bundle 外置为 artifact，查询脚本只返回完整 artifact 中的命中片段。

## 实验 Agent 执行超时

普通实验与 Benchmark 实验冻结的 Agent 默认执行上限均为 600 秒。实验向导允许用户配置 30～3600 之间的整数秒数，创建时分别写入普通实验的 `executionTarget.timeoutSeconds` 或 Benchmark 的 `runConfig.timeoutSeconds`；复用实验时会回填冻结值。该值只控制执行器运行 Agent 的时间；Benchmark Evaluator/Harness 使用独立的评测超时配置。

## 跨模块流程说明
每条后端流水线都跨越 `app`（路由）→ `lib`（引擎/存储），并经常涉及 `prompts`（LLM 模板）和 `server`（Prisma 仓库）。`lib ↔ server` 循环（见 [architecture.md](./architecture.md#layering--pattern)）意味着存储辅助函数与仓库会相互调用；应将它们视为同一个持久化核心。




## 后端流水线：Trace Bundle 回放

```mermaid
flowchart LR
    detail["Trace 详情导出"] --> exportApi["GET /api/observe/traces/export"]
    exportApi --> resolveRoot["定位根 Execution + 全部子 Agent"]
    resolveRoot --> bundle["Trace Bundle v1 JSON"]
    bundle --> importApi["POST /api/observe/traces/import"]
    importApi --> validate["大小 / 版本 / 树结构校验"]
    validate --> collision["Execution + task ID 冲突检测"]
    collision --> remap["仅重映射冲突 ID 与内部引用"]
    remap --> persist["按父节点优先写 Execution / Session"]
    persist --> skills["重算 ExecutionSkill，不触发 LLM 评测"]
```

实现入口为 `src/lib/trace-transfer.ts`（Bundle 校验、排序与 ID 重映射）和 `src/lib/trace-transfer-service.ts`（所有权、完整树查询、持久化与失败清理）。Session 的 `interactions` 随树迁移；Langfuse Session 同时迁移完整 `langfuseTraceNodes`，冲突重映射只改其中的 `subagentSessionId`，保留 OTel trace/span 父子标识。导入目标 user 始终取当前请求身份，不信任 Bundle 中的来源用户。任一节点写入或 Skill 重算失败时，服务会清理本次已创建的 Session 与 Execution，避免保留可见的半棵树。
[//]: # (Codex trace collector contract: Hook and native OTel Logs are merged by the loopback relay; the Codex adapter uses the latest snapshot for a duplicated span without changing other framework dedupe semantics.)

### Trace 数据集生成与清理

Trace 生成特性的生产采样方案称为**智能采样**，生产策略由 `sampling/production.ts` 固定为 `trace-coverage-v6.35`。效果验收以当前需求分析和最终对比报告为准，不使用研究脚本中的历史默认版本或已取消门槛。

`TraceDatasetManager` 是进程级单例，任务根目录锁限制同一数据目录只运行一个服务调度器。主服务启动钩子返回后，通过 `setImmediate` 后台初始化；启动调用不等待恢复队列或 Worker 就绪。初始化状态与首个请求共享，未就绪接口快速返回 `503 FEATURE_INITIALIZING`，失败后进入 30 秒重试冷却。初始化时恢复持久队列；4个长期复用Worker各自使用独立Prisma客户端，FIFO领取，实例最多接受20个未完成作业。SQLite使用WAL，写事务冲突有界重试。Worker构建入口为`scripts/build-trace-dataset-worker.cjs`，Next配置在开发/构建阶段生成`generated/trace-datasets/worker.cjs`，standalone追踪规则将其纳入产物。

数据流：固定绝对时间与Agent身份 → 分页固定成员清单及正文摘要 → 两次完整哈希校验并原子保存来源 → sealed → 双字段去重及输入组共享签名 → 智能采样 v6.35（全局预算覆盖优化、参考回答选择与回填）→ 单事务发布所有案例、投影和状态。来源与中间文件按owner哈希/job UUID隔离；成功或失败事务同时持久化cleanupPending。成功任务在临时目录清理后，以事务写入 succeeded 操作回执并删除任务记录；失败任务仅清理临时文件和清除标记，保留失败原因与配置。调度器兼容旧版成功任务，清理失败或事务中断则保留记录并重试。已发布数据集独立提供终态进度和删除能力，回执保证重复请求不重建。保存已发布数据集允许成功任务已删除，或关联任务仍为 succeeded；生成中与 deleting 仍禁止写入，案例修改同步维护评测投影。

取消先增加leaseEpoch并置deleting，再通知对应Worker协作停止；5秒内未停止则先发送shutdown让Worker断开Prisma客户端并自行退出，只有超出宽限期仍未退出的线程才被强制终止，确认退出后重建对应槽位。强制终止正在执行原生数据库调用会遗留句柄并可能触发进程级崩溃，因此shutdown是默认路径。迟到消息必须匹配jobId/epoch/incarnationId，发布也校验租约。删除等待文件清理后才原子删除任务与数据集并写无正文回执；清理失败保留deleting供恢复。原始Execution/Session不在清理范围。实验创建复制所选caseId对应的输入与参考答案，显式轨迹配对在评测记录中冻结案例，避免删除原集损坏评测。

采样计算会分块让出线程事件循环，以响应取消与心跳。来源读取通过SQLite JSON投影分页提取必要事件字段，不将巨型工具正文传入JavaScript；完整原文哈希分段扫描。分页读取与原文扫描都不开启交互式事务：Prisma的SQLite交互式事务一开始就持有写锁，数秒以上的读取会让其他Worker与调度器写入超时（P1008），一致性改由两次读取的摘要比对保证。最终casesJson/referenceCasesJson仍由现有Prisma接口物化；这不是无限大小或全链路恒定内存保证，资源不足须明确失败，不以样本大小静默过滤。

Trace 评测集在生成阶段仅做结构提取，不改采集/入库，不验证语义独立性。source-reader 只读当前 owner 的 Execution/Session，不再读取原始 OTEL spool，不要求原始请求 messages。来源摘要覆盖执行、会话元数据及完整 interactions；冻结前后变化照旧排除。trace-analysis 按已落库消息顺序以 user 划分轮次，检查已知 traceId 冲突、子 Agent 消息和跨轮响应时间重叠；单轮归一器定位排除思考/工具调用后的最终回答，检查截断、非文本输入、失败/未完成响应和后续工具活动。Execution.query 只校验首轮，finalResult 只校验末轮，不能把整会话的最后回答套到每轮。数字毫秒及 ISO 消息时间均投影为 ISO。

新任务冻结 stored-interactions-v4；不产生 CONTEXT_UNCONFIRMED/HISTORY/INPUT_LOSS 原因。旧 unit/units[] 已封存来源仍按冻结结果恢复，历史原因保留展示兼容；未捕获旧来源摘要不一致时按 SOURCE_CHANGED 跳过，需重新生成使用新规则。统计从冻结结果重算，经 Worker IPC 传给本次窗口的临时中转区，GET 轮询续期 60 秒，关闭窗口以 DELETE generation 释放；释放或过期后不因迟到 IPC/重读重新建立缓存。窗口已收到的数据只保留在组件状态，不写数据库、configJson 或额外统计文件；任务原有冻结/取消/清理机制保持。

智能采样的生产策略由 `sampling/production.ts` 的 `PRODUCTION_POLICY` 指定为 `trace-coverage-v6.35`，Manager 冻结该策略，Worker 复用 `evidenceSampleSteps` 的 V635 分支。输入词项/签名共享，候选回答按问答键仅在 Worker 内存中保留，用于词项共识、长度与重复片段校准；不新增 Trace 字段、持久特征缓存或模型调用。缺少必要特征或未知版本明确拒绝。已保存 v4/v5 的任务按旧算法恢复；底层 `sampling/index.ts` 的 `POLICY` 保留为 v4 研究基线，不是生产默认。预算不可行时保留 v6.35 原有 v4 回退。


效果验证与生产执行分开：`prepare-v635-confirmation.py` 固定来源及算法指纹，并将文本与人工评分分离；`run-v635-confirmation.ts` 完成选样后，`audit-v635-confirmation.ts` 才读取评分。`verify-v635-source-isolation.py` 检查新旧来源及输入词项近重复。研究用签名缓存不进入产品存储，标签不进入生产选择函数。

当前开发池与五个新来源的适用效果均值目标通过；独立统计确认、全平台真实 Trace、完整浏览器操作链路和生产压力验证仍有缺口。五源只与同池随机采样比较。冻结实验附件中的历史默认、旧门槛和通过字段不作为现行结论，见[最终对比报告](https://gitcode.com/openeuler/agent-insight/blob/master/design/evaluation/trace-eval-dataset/eight-datasets-comparison-report.md)与[开发计划](https://gitcode.com/openeuler/agent-insight/blob/master/design/evaluation/trace-eval-dataset/phase3-development-plan.md)。仓库保留指定指标与审计摘要，不包含全部原始数据及逐轮运行产物；重放历史脚本需另行准备其要求的数据与附件。

## 自建评估器 Prompt + Skills

创建或编辑时，从库中选固定版本或通过系统选择器直接上传 Skill 文件夹；本地项更新通过移除后重新添加完成，不提供重新导入按钮；库文件从 SkillVersion 读取，本地文件只暂存，均经 evaluator-skill-store 校验后冻结完整字节。PUT 成功才替换卡片，返回持久绑定；本地来源不经过 Skill 库写入链路。

普通实验、对比实验、Benchmark 追加评估器、工作台、eval-traces backing 实验与轨迹任务在创建时冻结自建卡片。行执行优先读取任务冻结配置，重试/追加/监听不重读最新卡片；复用同配置复制冻结内容。历史无快照任务使用旧 Prompt 解析且 skills 为空，新任务缺失已声明的冻结卡片时明确失败。

无 Skills 沿用原传输。有 Skills 进入 custom-evaluator-runtime，校验快照摘要，为每个 Case/evaluator/attempt 建立独立临时目录，将所有 SKILL.md 原文加入请求，并挂载完整 scripts/references/assets，Case 写入 inputs/case.json。强制 OpenCode，不走直连 Judge 或无 Skill 降级；透传所属实验取消，排队可取消，进程结束后清理运行目录，持久快照保留。有实验运行策略时只限制 OpenCode 模型及工具执行时间，准备和服务启动不计入；失败重试创建新目录和新会话，使用冻结输入及 Skills。`CustomEvaluatorExecutionError.cause` 保留原始错误类型，进程组清理未确认时以 `EVALUATION_CLEANUP_UNCONFIRMED` 停止重试。无新策略的历史任务保留原 180 秒保护。

全局实验返回统一 EvaluatorOutput；旧轨迹接口适配 score/reason 并保留完整 output/runtime。工具事件来自 OpenCode onTool，独立于模型声称的调用。证据容器保留原评分依据与运行元数据，结果详情仅渲染原依据。Agent 会话删除前读取真实消息，复用 evaluator-execution-recorder 保存加载指令和工具调用；使用 skip_evaluation/skip_internal_judgment 防止监听循环，保存成功后写入 evaluationTraceId。详情 API 再校验 Execution 存在且属于当前用户，满足条件才返回评估链路入口；空会话、普通 LLM、历史无记录或已失效引用均不显示。HOME 与工作目录隔离不等于操作系统沙箱，沿用已有 read/bash 等权限。

Agent 执行完成与 Trace 入库是两个阶段：前者以客户端成功结果为证，后者需可用轨迹实际入库后才能绑定 Case 并评分。入库等待独立计时 60 秒；超时保留关联 ID，终止自动执行重试，避免把采集故障转化为重复推理；迟到 Trace 仍可由补绑定逻辑关联到同一最新 Attempt，不创建新执行命令。Skill 进度从最新 Attempt 投影等待状态，不改写已冻结的执行结果。
