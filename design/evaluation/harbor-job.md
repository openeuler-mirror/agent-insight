# Harbor Benchmark Job

选择一题或多题都创建一个 Harbor Job。平台保存冻结的 Task 摘要、设备、Agent、模型、并发及超时，每道题拥有独立的 Case Run。设备每个 Job 调用一次 Harbor，Trial 完成后按该题的 Run ID 独立上传和回传。评分可以在其余 Trial 执行期间完成。

导入时逐题汇总 Agent 时限，多步骤任务优先使用步骤声明，其次继承任务声明；两处均未声明时，该步骤使用 600 秒。全数据集时限相同则通过 `benchmark.uniformAgentTimeoutSeconds` 提供这个数值；已知任务或步骤时限存在差异时，输入框显示“默认”并说明按各任务时限执行。所有任务都未声明时限时显示 600 秒；部分缺少声明时按补齐后的实际时限判断是否一致。确认页使用相同的显示规则。历史版本缺少汇总字段时，从原有冻结快照读取并按数据集摘要缓存结果。Harbor 准备请求和实验计划的 `timeoutSeconds` 可省略，留空或填入相同值时沿用各题配置。手动覆盖接受 30 至 86400 秒的整数。Job 根据选中题目的作答、构建和验证时限估算总预算。600 秒兜底仅写入设备已校验的执行副本。

## 接口

- OpenCode 和 xiaoO 的 OTLP 资源使用 `agent.insight.framework` 声明实际框架。`service.name` 继续标识执行器。观测模块在入库和读取历史详情时归一化 Span 类型与证据字段，保留 Trace ID、Span ID 和现有 Case 关联。
- Web 沿用现有 `/v1` 数据集、目标、实验、取消和报告接口。Case 重跑沿用现有 Case retry 接口与幂等键，在原实验下生成只含该题的 Job。
- 删除 Case 沿用 `DELETE /v1/projects/{projectId}/evaluation/experiments/{experimentId}/cases/{caseId}`，成功返回 `deleted` 和 `experimentDeleted`。事务中移除实验选题并结束该题后续评分，保留源数据集和已存证据。删除最后一题时，从报告和实验列表隐藏该实验。重复删除返回当前删除结果。
- 整场实验重命名、删除、评论和人工评分沿用评测 REST。删除且仍等待设备确认的 Harbor 实验出现在现有取消列表，设备确认后移除该条目。Harbor 的评论和追加评估器修正分保存在实验记录中。列表和详情使用同一批结果和生效分汇总。
- 设备在 `READY.inventory` 声明 `harborJob: true`。平台在同一个 `benchmark.execute`、`version: '1'` 中发送 `kind: 'harbor-job'` 载荷。载荷包含 Job ID、Case Run IDs、题包摘要、大小、运行预算和回调凭据。命令编号使用首个 Case Run 的 ID，它只用来定位持久化的 Job。
- 支持预检的客户端声明 `harborPreparation: true`。现有实验环境准备接口入队后返回 `checking`，执行端通过同一命令类型接收 `harbor-prepare` 并检查所选 Agent、模型、Docker 与 Harbor。状态和投递次数保存在同一条准备记录中。执行端回执绑定设备身份、准备编号和投递次数，前端沿用准备轮询接口。
- 新客户端在原 WebSocket 上调用版本为 `1` 的 `device.commands.ready`。空对象查询支持情况，包含 `lane` 和 `capabilities` 时申请该通道的下一条命令，只发送 `capabilities` 时更新能力而不新建接单请求。客户端在设备心跳的发现周期内复查 Docker 和 Harbor，按结果更新 Benchmark 能力。能力撤销后平台清除 Benchmark 执行登记，已确认的命令仍可通过原连接回传。设备可同时等待 `standard` 和 `harbor`，平台在命令帧标明通道。Harbor 环境检查与 Job 走 `harbor`，标准任务仍走串行消费。旧客户端继续发送 `READY`，旧平台返回 `DEVICE_OPERATION_UNSUPPORTED` 时新客户端回退到旧协议。
- 环境准备继续使用原 REST 路径。Harbor 准备记录的 `state` 为 `checking` 时，可同时返回 `phase`。设备 ACK 之前为 `queued`，收到 ACK 且租约有效时为 `checking`。
- 设备 ACK 后，通过现有 Benchmark 产物读取路径指定 `view=harbor-job-tasks`，获取冻结题包。设备启动后用 `PROGRESS` 回报已收到平台确认的 Trial 数。每个 Trial 仍通过统一 HTTP 上传接口保存产物，设备随后以 `harbor-case` 类型的 `RESULT` 携带 Case Run ID 和产物引用。平台落库后返回 `RECEIPT`，其余 Trial 继续执行。`harbor-job` 类型的 `RESULT` 提交 Job 终态，收尾尚未收到执行结果的 Case。旧设备可继续使用现有 HTTP Case complete 回调，两种回传共用幂等回执。

## 题包额度

平台把所选任务打包为同一个 HTTP 产物，设备流式下载并校验长度与 SHA-256。Job 压缩包上限为 1 GiB。题包的解包额度随压缩包内部的 `plan.json` 冻结为 `taskMaxExtractedBytes`。单题默认 64 MiB，设备接受的上限为 256 MiB。设备仍能读取缺少该字段的已派发 Job。每题包含最多 10,000 个归档条目，整 Job 解包总量最多 4 GiB。平台打包时检查额度，超限返回 HTTP 413 和触发上限的题号、实际值与限制。设备解包前核算声明的大小，逐文件核对实际写入字节数。旧的内嵌归档 CLI 随新链路退役。

## 持久状态与重试

同一实验内，官方评分和追加评分的单项重评按幂等键摘要保存目标结果 ID 和重评任务 ID。同键同目标返回原回执，同键换目标返回 `BENCHMARK_IDEMPOTENCY_CONFLICT`。旧版只保存目标和键的组合摘要，仍可按原请求重放。追加评分先检查已有回执，未命中时在事务外预检评分环境，写入时在实验锁内再次核对回执和目标状态。

实验、每题的运行记录和 Job 在同一个事务内创建。Job 元数据保存在首个 Case 的记录中，其余 Case 记录引用相同的锚点。用既有设备锁领取命令，ACK 在实验事务内确认整批 Case 与投递次数。能力声明用事务库持久化供页面判断，实际派单以当前 WebSocket 的声明为准。

同设备的 Harbor Job 可以并行执行，环境检查可以与多个 Job 同时进行。既有设备锁仅用于事务内原子领取 Job，环境检查按准备记录领取。执行通过各自的命令 ID 和投递次数维护租约、取消及回执。每个 Job 保留实验设置的题内并行度。共享 Harbor 运行时的首次安装只运行一次，所有仍在等待的任务复用安装结果。

同一个 Job 内，已完成的 Trial 独立上传和重试，由各自的 Case Run 回执确认。单客户端的所有 Job 共享 4 个回传名额，名额在读取产物前取得，等待重试时释放。已失效 Case 的回执拒绝局限于对应 Run，设备保留被拒绝的本地文件。所选 OpenCode Agent 的配置与凭据在执行设备上准备，平台验证 Trial 时使用冻结的 Agent 名称核对挂载执行结果。JiuwenSwarm 企业版的中继检查在客户端准备和执行时完成。企业版失败 Case 的 Trace 关联可独立结束，保留原失败状态及分数。

设备按命令与产物摘要保留本机回执，网络重试复用原消息。设备可在进度消息中附上已启动的 Case Run ID，平台记录开始、验证和结束时间。报告据此区分仍在等待的题和已启动的 Trial，并展示耗时。设备可在原 Trial 回执的 `runFacts` 中附带链路异常状态，该状态独立于官方评分，补充状态的设备仍可重放旧回执。Case 重跑核对该题及其所属 Job 已结束，再创建新 Run ID。已结束的官方评分可复用原 Trial 重评，单项追加重评复用原 Trace 并只更新指定结果。Job 凭据只受理本 Job 内已确认的 Run。平台验证 Trial 的题号、Agent、模型和证据，保存原始指标，并在 reward 可折算时另存 0–100 分值。

设备 ACK 后，平台在事务库保存执行租约。已认证连接的 WebSocket 心跳和重连 ACK 续租，续租以数据库时间为准，受原执行截止时间约束。设备可在租约内切换平台实例并继续原命令。租约失效后，平台按 Job 和原 Case Run 核对已持久化的回执，只为未完成的 Case 在原设备上排队一次恢复执行。恢复沿用实验、Job ID 和单题解包额度，生成新的命令编号、Case Run ID 及回调凭据。旧命令的未完成回执不能写回，已接收回执及已保存结果保留。到达执行截止时间、取消或恢复后再次中断时，结束尚未完成的 Case。

Harbor 进程退出后，设备保留已落盘的 Trial 结果。上传遇到 503 时，在原命令和租约下使用同一 Run ID 与结果摘要重试，直到平台确认接收。设备重启后可从工作目录继续补传。进度消息、Trial 上传和结果回执独立处理。设备可在结果的 `runFacts.harborTrialStartedAt` 中附带已落盘的启动时间，进度回执延迟时平台也能记录本次 Trial 的实际开始时间。

如果执行端进程重启后发现本地 Job 已开始，且没有进程退出标记，补发已落盘结果后用 `interrupted` 交还剩余题。平台立即结束该次执行租约并沿用原截止时间恢复。单个 Job 超过 Node 定时器的单次上限时，客户端按绝对截止时间分段计时。

此前已确认且仍待取消确认的 Job 会在重连 ACK 时再次收到 `CANCEL`。客户端停止本地任务并清理工作目录后回传 `cancelled`。平台收到终态回执后清除后台取消状态。

新 Job 可在冻结命令中附带 `deferredTrace: true`。支持的设备将 Trace 保存到独立的本地队列，官方 Trial 回执和校验可先完成。网络故障、限流与服务端错误会后台重试，队列在客户端重启后继续投递。上传重试最长七天。OTLP 响应的 `X-Agent-Insight-Trace-Id` 确认了预期的 Trace ID 后，设备通过原 Case Run 的 progress 回调绑定链路。回调凭据只适用于原 Job 的有效 Case Run，晚到时保留已完成的官方和追加结果，仅补评缺少链路证据的追加项。

JiuwenSwarm 企业版共享 Worker 支持按会话注册 Trace 目标。中继的 `ready` 回执以 `traceRouting: 1` 声明协议支持。启用路由的客户端用登记平台、项目和设备采集 Key 派生路由凭据。普通实验和普通数据集 Skill 实验在上传文件和 `chat.send` 前向中继提交 `POST /trace`，正文含 `session`、`traceRoute` 和 `traceProof`。Benchmark 和可靠性实验通过原有 `POST /bind` 同时提交这两个路由字段。只有收到相同 `traceRoute` 才能继续作答。两者都使用原有客户端中继鉴权，Worker 的 Rail 凭据无权注册。平台 API 和实验回执保持兼容。

中继在共享卷 `insight-harbor-rail/` 中按 `trace-target-<路由标识>.json` 查找已登记目标，校验会话签名后独占创建 `sessions/trace-<会话摘要>`，内容只有路由标识和签名。只有 Benchmark 才创建工具转发标记。采集扩展按主 Agent 会话固定目标，子 Span 和异步队列复用该目标。关闭工具租约后保留路由以接收迟到的 Span。没有注册的会话沿用默认配置，已注册但验证失败的会话停止导出。

报告中的 `runStatus` 表示官方核验结果。配置普通评估器且已进入追加评分阶段时，Case 返回 `additionalEvaluation.state` 和已写回的结果数 `resultCount`（含未出分的终态结果）。实验和报告进度都等普通评估器结束后才计入已完成数。评分期间 Case 继续计时，综合分等对应结果同步后展示。仅在后台补关联 Trace 的任务不影响完成进度。官方核验时间与追加评分时间分别保存，报告按两者的结束时间计算总耗时。

官方结果核验和追加评估器分别领取工作，执行期间续租，写回时检查领取编号及有效期。另一实例可在租约到期后接续核验或未完成的评估器，仍使用原 Trial 产物和已经冻结的证据。

删除共享 Job 中尚未提交 Trial 的 Case 时，平台通过既有设备取消协议结束旧 Job，并在同一事务中登记仅包含尚未提交的其他题的新 Job。保留已接收的其余 Trial 结果和原执行截止时间。打包期间有其他 Trial 完成或被删除时，按最新状态重新计算题包。旧 Job 的已替换 Case Run 不再接收新结果。

## Hub 自动导入

部署启动脚本按显式清单路径、部署目录的 `config/benchmark-datasets.yaml`、内置清单的顺序选择配置。镜像部署在使用默认文件时只读挂载部署配置目录。清单的可选 `description` 通过现有数据集描述字段返回。描述独立于来源摘要、冻结清单和发布版本。

平台后台按配置从 Harbor Hub 下载题包，或读取本地 Task 目录。评测模块通过 Storage Core 按项目和题集 ID 保存来源摘要、领取编号及有效期、重试时间和发布清单。题集快照保存在共享 Harbor 目录，下载临时文件保留在执行实例。清单发布与导入完成在同一事务提交。旧版共享目录中已有的清单在校验后登记入库。已发布 ID 的来源保持固定，列表和详情均从事务库读取已发布清单，并核对共享目录中的快照是否存在。缺失时目录显示不可用，恢复同版本快照后即可重新使用。

实验向导通过数据集目录接口读取已配置的目录及导入状态。按需导入只接收目录 ID，复用项目内的导入租约。目录响应提供显示名称、状态和已发布数据集编号。评估器目录按请求显示已就绪数据集的官方评估器。

## 历史兼容

维护命令从旧 Storage Core 的一致性备份读取普通 Harbor 实验、当前 Case 的官方和追加评分、原始指标、人工修正和当前评论，校验制品摘要后按显式账号映射导入新版事务库。旧实验 ID 保持可访问。已由旧版命令导入的实验可从同一备份补录一次。补录只更新对应的旧 Case Run，同时保留新版已写入的反馈和已产生的运行。可读的冻结题目用于同配置重跑。仍在执行的旧任务保留为历史结果，并由新版独立发起新执行。

Harbor 报告与普通实验共用整体表现卡片、Case 表格样式和分页。Benchmark 报告的 Harbor 行附带实验冻结清单中的 `instruction`，沿用 `caseId` 过滤器读取单题。独立 Case 页使用同一条结果呈现官方评分、Trace 与 Verifier 压缩包。已评测但缺少百分制得分时，页面可以展示记录中的原始 `reward`。`harbor-trial.json` 供平台核验和重评分使用。返回报告保留页码、每页条数和用例定位。

设备可在 Job 进度消息的 `startedRunIds` 同批附上 `startedAtByRunId`，记录每个 Trial 启动标记的 Unix 毫秒时间。服务端按 Run ID 合并重复上报，旧客户端仍按消息接收时间计时。

设备在 Harbor 触发 Verifier 启动事件时记录 Case Run 的评分开始时间，通过 `PROGRESS` 的可选字段 `scoringStartedAtByRunId` 和 Case `RESULT` 的 `runFacts.harborScoringStartedAt` 上报。评分进度上报失败时，启动和完成进度可以继续发送，Case 结果仍携带评分时间。平台只更新当前执行尝试下的 Case Run，保留第一次确认的时间并在报告返回 `scoringStartedAt`。报告和单题详情统一显示「作答与评分中」。设备接单后显示「等待执行」，收到该题启动或评分开始的确认后进入合并步骤。评分结果和 Trace 继续独立回传。

带 `dataset.toml` 的导出按清单顺序和 `组织/题名` 生成 Case。Harbor 摘要用于核对导出的 Task 文件，平台快照摘要覆盖已选题、原始 `dataset.toml` 和 `[[files]]` 声明的题集级文件。题集级文件保存在快照的 `.harbor` 目录。设备仍按所选 Case 接收各自的 Task 目录，使用逐题 Verifier 和现有平台汇总规则。

## 追加评估器

创建实验时冻结追加评估器的标识和版本。对已发布的自定义 LLM 评估器，同时冻结 Prompt、模型和 Skill 内容。官方结果提交时登记追加评分，独立后台任务按 Case Run 领取，通过持久化租约保护写回。必要时等待 Trace 完成索引，最多两分钟。同一次作答尚未完成的追加评估器共用冻结的 Trace 和输出，通过一次 `evaluateExperimentCase` 提交给同一个服务端评分 Trial。每组评分的总时间预算按有效评估器数乘以 90 秒计算，仍受 Harbor 评分超时限制。单项失败或不可用时，其他项可以正常计分。整批结果由持有租约的 Worker 一次写回。中断恢复保留已入库的结果，单项重评只提交选中的评估器。

Skill A/B 的两次作答各自创建评分 Trial。Worker 用 `datasetCaseId` 查原题，用各自的 `caseId` 记录结果，用执行 Run ID 关联 Trace 快照和重评记录。未分组时沿用原题 ID。

官方分数及聚合指标独立发布，追加结果复用现有实验报告的 `results`。Case 故障诊断通过现有接口读取该题的官方和追加评分。同配置复用沿用评估器版本，重跑 Case 使用新 Run 的 Trace。

企业版设备随 Case 回传经过 Trial 校验的会话和请求编号。平台在所属账号的观测索引中匹配已完成的主 Agent Trace，再关联 Case。没有追加评估器时也可补回链接。

九问企业版执行端在答题容器内用 `pwd -P` 获取工具的默认工作目录，通过 v3 工具桥绑定到本次 Trial 的九问会话。预检通过后，Rail 用该目录替换送给模型的 `directory_boundaries`，并在调用结束后恢复原提示段。题面通过原来的消息通道发送。

### 导入与运行快照

本地题包通过任务元数据声明 SWE-bench Verified 子集时，所有任务必须使用同一标记，并且规范化后的任务 ID 唯一且属于官方集合。数据集 Case 通过 `values.harborAgentTimeouts` 提供题目声明的时限。新实验保存设备上报的 Agent 展示名，取消 Case 时保存最后已知的执行状态。缺少这两项快照的历史记录按已有信息展示。

Harbor 的有限数值 reward 在 0 至 1 之间时折算为百分制。仅两个端点产生通过或未通过结论。客户端在写入待上传目录前清理敏感 Trace 属性，按本次运行重建 xiaoO 会话与 span 关系，并校验 JiuwenSwarm 个人版的遥测来源。企业版使用设备上报的 Agent 身份关联 session 和 request。

企业版 Agent 的单条 bash 超时按工具错误回传，重复调用编号复用工具回执。在作答阶段发生异常、运行时允许采用评分且评估器随后完成时，设备可在 Trial 包附带脱敏的 `agentIssue`（`tool_timeout` 或 `interrupted`）。服务端核对评分文件与结果一致后将诊断随 Case 返回，正式分数按原规则计入汇总。

## Benchmark 作答时加载 Skill

带有 `plan.agentSkill` 的 Benchmark 只在对应 Skill 版本的实验记录中展示。普通实验列表在计数和分页前排除这些记录。两处共用 Harbor 的执行和报告接口。

Skill 实验与普通实验共用列表操作。点击实验名称或所在行查看详情。「同配置实验」重新检查执行环境并复用原实验的快照。「复用评测配置」在当前 Skill 工作台回填原计划，由用户确认后创建新实验并重新固定版本内容。排队或运行中显示「停止并删除」，其他状态显示「删除」，均需确认。

Skill 工作台的用例分析和 A/B 测试可选择已就绪的 Harbor Benchmark。工作台数据集列表通过 `datasetKind` 区分 `benchmark` 和 `ideal_output`，选中时直接确定向导流程。用例分析加载当前 Skill 版本。A/B 测试与工作台普通数据集共用版本选择，A 组选择当前工作版本或无 Skill，B 组选择可用版本或无 Skill。两组必须不同。两者复用 Benchmark 的设备准备、官方评估器、可选追加评估器和报告，按 Skill 名称及版本查询历史。触发分析仍使用带触发标签的评测集。普通实验和 Skill 实验均从待执行 Agent 和可选 Trace 中排除来源为 `evaluator` 的评分记录，链路跟踪保留这些记录。

Harbor Benchmark 的环境准备和创建请求使用相同的可选字段 `agentSkill = { name, version, compare, groups? }`。`version` 标识工作台版本并用于查询历史。开启对照时，`groups = { control, skill }` 依次指定 A、B 两组的版本号，`null` 表示不加载。省略 groups 的旧对照配置仍按 A 组不加载、B 组加载当前版本处理。显式分组要求客户端上报 `harborSkillGroups`，执行目标返回 `supportsSkillGroups`。设备通过 `benchmark.execute` 的 `harborAgentSkill` 声明支持，平台在执行目标上返回 `supportsAgentSkill`。选择进入准备摘要，服务端创建实验时从项目 Skill 库读取指定版本，按设备协议校验文件并保存私有快照。重试和同配置复制复用快照，公开计划只包含引用。

Job 在 `plan.json` 中按组携带所选快照，旧配置沿用单份快照。开启对照时每题展开为两个独立 Trial，以原题 ID 配对，分别记录 `control` 和 `skill`。插件为每个 Trial 复制 Agent 配置，通过 Harbor 的 `agent.skills` 注入对应组的目录，未选择版本的组使用空列表。四个已有 Harness 在题目沙箱中验证工具结果，回执携带名称、版本、SKILL.md 摘要、组别和加载状态。服务端核对回执后才接收官方分数。此项验证依赖执行端提供的工具记录，无法证明 Agent 遵循了所有指令。

报告的 `agentSkill.groups` 汇总各组有效分数，显式分组的 `snapshot` 包含该组版本和摘要或为 `null`，`pairs` 只计双方都有分数的题，`delta` 为这些题逐题计算 B 减 A 后的均值。配对执行可单独重试，不能单独删除。首期不和可靠性扰动组合。

## 可靠性评测

可靠性评测沿用 Benchmark 实验链路与 `HarborJob`，每个运行槽位（`数据集用例 × 条件 × 重复序号`）作为一条独立 Case 记录执行与评分。

- **目录与预检**：`GET /v1/projects/{projectId}/evaluation/benchmark/reliability/catalog` 从 Harbor 扩展的 `reliability-catalog` 读取扰动大类、小类与默认重复次数。环境预检 `harbor-prepare` 可携带 `reliability.catalogVersion`，客户端校验扰动目录版本（不一致返回 `DEVICE_HARBOR_RELIABILITY_VERSION_MISMATCH`）、拒绝非挂载 OpenCode（`DEVICE_HARBOR_RELIABILITY_AGENT_UNSUPPORTED`）、检查 `Reliable*` 适配器 Schema、预检 JiuwenSwarm 沙箱模型配置，并向 `check-agent` 传入 `--reliability --catalog-version`。
- **创建校验与冻结**：创建实验时 `plan.reliability` 接收 `{ classes, conditions? }`，仅允许 Harbor 数据集及受支持目标（执行机上发现的 OpenCode Agent，如 `build`、`xiaoo`、`jiuwenswarm` 与 `openjiuwen` 企业版 Agent，否则 `RELIABILITY_AGENT_UNSUPPORTED`），禁止同时选择追加评估器（`RELIABILITY_ADDITIONAL_EVALUATORS_UNSUPPORTED`），按目录校验大类与小类（`RELIABILITY_CLASS_INVALID` / `RELIABILITY_CONDITION_INVALID`），校验总槽位数不超过 `EVALUATION_RELIABILITY_MAX_SLOTS`（默认 2000，`RELIABILITY_SLOTS_EXCEEDED`），并通过 `task-budgets` 校验 `timeoutSeconds` 达到所选任务各步骤声明的最大 Agent 作答时间（最多 3600 秒）；环境准备、评分和清理时间由 Job 单独计算（`RELIABILITY_TIMEOUT_TOO_SHORT`，单次运行上限仍保持 `3600` 秒）。
- **槽位展开、派单与证据**：启动和复测时为每道题按 `normal` 重复 `1..baselineRepeats` 及各所选小类展开槽位（`datasetCaseId:condition:repeat`），同一道题的槽位相邻排列；`HarborJobInput` 携带 `reliability: true`，每个 `HarborTrial` 携带 `{ condition, perturbTools, maxInjections, repeat, catalogVersion }`。官方校验通过 `verify` 接收 `reliabilityEvidence` 并归档 `reliability.zip`（`kind: 'reliability'`）与 `agent.zip`（`kind: 'agent'`）。
- **报告、筛选、重跑与限制**：`listExperiments` 和报告 `progress.total` 使用展开后的总槽位数；`GET /v1/projects/{projectId}/evaluation/benchmark/experiments/{experimentId}` 支持 `condition` 和 `class` 筛选（非冻结配置项返回 400 `CASE_CONDITION_FILTER_INVALID`），并在读取时计算 `ReliabilitySummary` 返回于 `reliability`。支持单槽位重跑和整场实验复用，禁止删除单个槽位（`409 HARBOR_RELIABILITY_CASE_DELETE_UNSUPPORTED`），可靠性实验不计入普通基线趋势。

## 可靠性实现归属与评审核对

| 路径 | 负责内容 | 核对结果 |
| --- | --- | --- |
| `extensions/evaluation/benchmarks/harbor/reliability/` | 扰动目录、Trial 规则、Hook 服务和验证器证据 | 属于 Harbor 执行与产物校验。Core 使用公开评测契约汇总数据。 |
| `extensions/observation/agent-runtimes/` | 各 Agent 框架的追踪与运行时接点 | 框架内的 Hook 和 Rail 由对应扩展维护。设备客户端负责发现能力、预检与派发。 |
| `test/UT/extensions/evaluation/harbor/` | Harbor Python 打包、回执、框架适配与 Hook 回归 | 就近扩展现有用例。依赖 Harbor SDK 的用例由 0.27.0 环境执行，需真实 OpenCode v2 的用例用 `INSIGHT_TEST_OPENCODE_V2` 指向测试二进制。PR 门禁运行该目录。 |
| `test/support/reliability-metrics.fixture.json` | 多条件可靠性统计的共享样例 | 夹具归入测试支持目录，Core UT 校验统计结果。 |

可靠性环境检查由平台发出设备预检，成功回执带 `harbor-reliability/v1` 和实际通过检查的目录版本。旧设备回执只适用于普通 Harbor。平台验证 Trial 回执时检查总评分有效性与逐步骤异常策略，保留原始验证器证据。报告按明确的对错判定计算二元指标。

## 普通实验的作答与评分

普通实验沿用 [Harbor Harness](../../extensions/evaluation/benchmarks/harbor/) 的 `setup` 和 `run`。OpenCode、xiaoO、Jiuwen 个人版和企业版在 Benchmark 和普通实验中各自使用同一个类。客户端负责选择已发现的程序或网关并建立专用通道，Harbor 负责装配环境和 Agent。服务端从可信配置选择评分镜像、环境和 Verifier。

### 设备协议和恢复

- [设备安装器](../../apps/client/src/install/harbor.ts) 在登记锁内检查本机环境。未安装 Harbor 时执行 `uv tool install harbor --with harbor-atif2otel`，由 uv 管理工具路径和版本，同一系统用户跨平台复用。已有环境检查失败且无可用替代时，提示用户处理，保留原安装。只有 Linux 在线安装不可用时才从平台下载离线包。离线安装校验依赖后原子切换 `bin/harbor`，失败时继续安装采集器和常驻服务。纯采集模式跳过 Harbor。
- 安装器凭登记后取得的采集 Key 调用 `GET /v1/platform/install-assets/harbor-runtime?file=linux-amd64.tar.gz`，ARM64 使用 `linux-arm64.tar.gz`。服务端从发布清单读取文件和 SHA-256，流式响应 `application/gzip`，返回 `Content-Length` 和 `X-Checksum-Sha256`。未认证返回 401，清单缺项或不支持的架构返回 404。客户端限制为 512 MiB，摘要不符时停止解压。
- [设备运行时](../../apps/client/src/capabilities/execution/harbor-runtime.ts) 只检查环境并动态上报能力。普通实验检查 Harbor Trial 和环境接口，Benchmark 还需要 CLI、ATIF 和 Docker。v5 作答前单独预留 60 秒检查环境，服务端使用同一预算。缺失时提示重新运行安装命令，任务不触发安装。
- [设备契约](../../packages/core/foundation/device-protocol/evaluation-execution.ts)统一使用 `evaluation.execute` v5。固定设备与注册设备共用同一执行入口。未指定具体 Agent 时由客户端解析本机 OpenCode 配置，默认选择 `build`。v5 的 `inventory` 按平台声明能力。OpenCode 使用 `skillSnapshot` 和 `multiTurn`，xiaoO 使用 `xiaooSkillSnapshot`，Jiuwen 个人版和企业版使用 `jiuwenSkillSnapshot`，未声明的能力默认关闭。服务端与设备端都校验任务要求。
- Skill 用例分析和 A/B 测试复用 `parallelCases`。设备在 v5 的 `inventory` 上报 `parallelSkillCases: true` 并支持对应平台的 Skill 快照时才开放并发，旧设备上限为 1。触发分析直接调用模型，独立于设备能力。三种实验的 `executionConcurrency` 默认 1，最大 100，且不能超过执行目标上限。
- Skill 工作台的每个实验由一个工作进程持有租约。一个并发名额覆盖一次作答或触发判定及后续评分，A/B 两侧各占一个名额。每条完成后独立保存结果并补入下一条，报告按原始顺序展示。取消或失去租约后停止补入，已保存的结果可用于恢复。
- 同一项目、Run 和 Case 生成固定命令 ID。旧命令不再派发或执行。客户端持久化的历史回执沿 v5 通道补交，服务端按原命令版本、摘要、编号和投递次数校验。v5 成功回执必须携带源 Trial。历史回执不补造源 Trial。升级前排空旧队列。
- [客户端](../../apps/client/src/capabilities/execution/harbor-native-trial.ts) 创建禁用评分的源 Trial，通过 `NativeEnvironment` 传递探测及作答请求。命令结果附带 `sourceTrial = { result, manifest, answerSha256 }`，上限 64 KiB。与 Trace 或原生会话回执共用原持久化队列，整个结果上限 2 MiB。本地完整归档留在设备。
- [接收端](../../packages/core/evaluation/adapters/device-execution.ts) 校验派发身份、Harness、所选 Agent 和指定模型、环境、产物清单及回答摘要。服务端写入回答、源记录、接收时间和追踪回执，Case 进度与结果的可选 `sourceTrial` 只保存项目内的 `ArtifactRef`。需要轨迹的任务从接收时开始计算索引等待预算。超时后标记 `traceUnavailable`，文本项可继续，缺证项不计分。Jiuwen 的会话索引迟到时，单项重评可从归档中取回会话引用，按原用户身份重新匹配 Trace。

### 普通实验逐题异步评分

普通实验的 `concurrency` 只限制同时作答的题数。比如并发为 1，第一题在设备上保存后，第二题可以立即开始。如果第二题的证据先到，报告先显示第二题的分数。两题都结束后，报告仍按题目原顺序展示。

1. 服务端按剩余作答名额派题，普通实验设备命令带 `reportAnswerSaved: true`。客户端把完整回执原子写入本地队列并同步到磁盘，再通过 v5 的 `PROGRESS` 发送 `answer_saved`，同时恢复接单。每个客户端最多同时上传两份普通实验回执。
2. 服务端按项目、设备、命令和投递次数校验通知。迁移 `074-device-result-saved.sql` 增加 `device_command_deliveries.result_saved`，已有命令默认为 0。已确认收件的命令收到通知后保持 `received`，回执附带 `resultSaved: true`。持有实验租约的进程据此释放一次作答名额。重复通知幂等。未收到通知时，终态回执也能释放名额。
3. 完整 `RESULT` 通过校验后，服务端才使用回答和证据。设备收到终态确认后清理本地回执。断线重启只补交已保存的回执。每题独立等待所需的 Trace，证据就绪后才进入服务端评分池。Skill 用例分析和 A/B 测试复用普通实验的作答并发池、进度记录和 Case 评分流程。工作台继续管理 Skill 快照、分组、租约与 Watch Mode。
4. 同一实验的作答、证据等待和评分共用可续期的实验租约。进度和结果写入均校验租约，取消或失去租约后停止补题。接管时沿用原命令和已保存的回答、评估项，跳过已完成的题。所有题处理结束后才结算实验。

### 普通实验结束后的 Trace 关联

规则评分可以早于 Jiuwen 的独立 Trace 上报完成。服务端提交每题评分时，若有源 Trial 且尚无 Trace ID，就在同一事务中保存待关联记录。报告的 `traceLinksPending` 和用例进度的 `traceLinkPending` 提醒页面继续刷新。实验照常结算，作答和评分名额均已释放。

[后台任务](../../packages/core/evaluation/application/experiment-trace-links.ts) 按实验所有者读取源 Trial，复用已有的会话和请求匹配规则。首次查询未命中或遇到临时错误，约 3 秒后重试。每次最多领取 4 题，领取后 15 秒未提交可重新领取。自评分落库起最多查找 120 秒，重启不会重新计时。

[存储适配器](../../packages/core/evaluation/adapters/experiment-trace-links.ts) 在写回前核对领取标识和源 Trial 版本，只补齐同次作答的 Trace ID 和进度。重跑整题会替换旧任务，取消实验或移除用例会清除相应任务。关联成功和超时均不触发重评。缺证的评分项仍可在轨迹到达后手动重评。

迁移 `075-experiment-trace-links.sql` 为 `evaluation_experiments` 增加 `trace_links_json` 和有索引的 `trace_link_due_ms`。升级前的 Jiuwen 实验首次扫描时仅为有源 Trial 且缺少关联的用例开启一次补查窗口。

### Skill 用例分析与 A/B 链路

[工作台](../../packages/core/evaluation/application/workbench-native.ts) 用设备适配器注入冻结的 Skill 快照和本次命令标识，调用普通实验的 `runCasePool`、`trackOrdinaryCase` 和 `evaluateExperimentCase`。A/B 按组保留独立 Case ID，设备命令标识还包含执行尝试编号。选择历史 Trace 做用例分析时保留所选 Trace 和 Span。A/B 选择历史输入时，每组重新作答并展示本组新链路。

工作台在 `evaluation_workbench_experiments.body_json` 的每个 Case 内保存已核验的回答、`sourceTrial`、`runtimeTraceId`、`progress` 和可选的 `traceLink`。保存作答后中断可直接恢复评分。评分先完成时，沿用 `due_at` 和工作台租约，批次释放后按普通实验的 120 秒窗口和 3 秒间隔补查，每次最多 4 题。写回前核对实验所有者、租约、Case ID 和源归档版本。首次读取缺少进度且有源归档的旧结果时，安排一次补查。取消、删除不再调度，整组重跑清空该组旧链路。公开报告和明细分别用 `traceLinksPending` 与 `progress.traceLinkPending` 提示刷新，均不暴露归档位置。

每个评分结果的 `traceId` 指向被测 Agent，`evaluationTraceId` 指向评估器。Verifier 回传单项起止时间，服务端核验奖励后登记预置评估器的 Trace。规则检查只记录实际评分区间，调用模型或工具时记录对应步骤。预置评估器的直连模型步骤按实际调用保存阶段、系统提示词、用户消息和模型回复，模型返回用量时一并记录。系统提示词最多保留 4000 个字符，用户消息与回复各保留 8000 个字符，过滤常见凭据格式，不额外保存附件、请求头或上游异常原文。历史步骤只有计时时不推断输入输出。自定义评估器在容器内使用[内置 OpenCode 和受限 Skill 工具](evaluator-skill-runner.md)，核验后走 OpenCode 的 OTLP 采集链路。单项重评复用作答，只替换目标评分的评估链路。历史评分缺少计时数据时不生成推测的评估链路。

### 被测 Skill 的动态注入

1. 平台在创建实验时固定 Skill 的名称、版本和文本文件。客户端校验 `skillExecution` 后把该版本写入本次 Trial 的临时源目录。命令不接受用户指定的宿主机路径或 Git 地址。
2. [客户端 Trial](../../extensions/evaluation/benchmarks/harbor/native_trial.py) 将相对目录交给 `TrialConfig.agent.skills`。Harbor 在 Agent 准备前调用 `empty_dirs()` 和 `upload_dir()`。本机环境保留脚本执行位，当前用户拥有文件，Harbor 0.27.0 上传后的跨用户权限请求无需提权或执行 Shell。
3. [OpenCodeMounted](../../extensions/evaluation/benchmarks/harbor/opencode_v2.py) 使用 Harbor 提供的 `skills_dir`。本机路径由 `NativeEnvironment` 映射，客户端把它注册到临时 OpenCode 配置。版本校验沿用原有 Trace 证据。作答结束后清理快照源目录和临时运行目录。
4. [XiaoO](../../extensions/evaluation/benchmarks/harbor/xiaoo_agent.py) 在临时配置中清空额外搜索目录，使用独立 HOME，将 Harbor 快照注册在工作区 `.xiaoo/skills`。采集器在截断前计算工具输出摘要，客户端比对 `skill` 工具的名称、正文及运行时附带的目录标记。验证后沿用服务端对 Skill Span 的检查。
5. [JiuwenSwarm](../../extensions/evaluation/benchmarks/harbor/jiuwen_agent.py) 和 [JiuwenEnterprise](../../extensions/evaluation/benchmarks/harbor/jiuwen_enterprise_agent.py) 为每题新建会话。本地个人版使用 Trial 路径，远程及企业版通过网关 `file.upload_chunk` 写入会话上传目录，保留相对路径。每个文件须返回匹配的路径、上传编号和字节数。客户端只给模型指定入口路径，通过同一会话内的 `chat.tool_call` 和 `chat.tool_result` 配对验证 `read_file` 的路径和完整正文。此流程不修改共享 Skill 库。远程副本由网关按会话策略保留。
6. Jiuwen 回执新增 `nativeTrace.skillEvidence`。实验组携带 `{name, version, contentSha256}`，服务端与任务快照核对。无 Skill 对照组必须明确返回 `null`，普通实验省略此字段。网关缺少工具事件或正文不完整时，实验组执行失败。
7. A/B 两组分别创建 Trial。无 Skill 对照组传入空列表，发现加载 Skill 的证据时拒绝结果。普通实验未指定 `skillExecution` 时沿用用户配置。服务端重评复用答案和证据，不需要重新下载被测 Skill。评估器自己的 Skill 仍由评分沙箱按需读取。

### 独立评分 Trial

[评分契约](../../packages/core/evaluation/interfaces/internal/grading-sandbox.ts) 的 `grade(context, items, reader, source?)` 接收同一道题的评估器版本、输入、重试设置和可选源归档。普通实验、工作台、历史轨迹和持续评估通过服务端注册表或显式注入的同一个适配器评分。重评只传入选定项。

[镜像准备](../../extensions/evaluation/benchmarks/harbor/verifier-runtime.ts) 仅接受服务端配置的镜像。API 启动时优先读取 `EVALUATION_HARBOR_VERIFIER_IMAGE`。未设置或留空时，读取随 API 发布的 [verifier-image.json](../../extensions/evaluation/benchmarks/harbor/verifier-image.json) 中的 `repository`。该文件只指定仓库，修改仓库不改变运行环境版本。默认配置缺失或无效且未提供覆盖值时，评分环境检查返回 `VERIFIER_IMAGE_INVALID`，平台仍可启动。带命名空间的仓库名缺少标签和摘要时，API 根据运行环境版本清单末项和进程架构补全标签。显式标签、摘要和本地短名保持原样。API 启动后异步查找镜像，按拉取策略补齐缺失的仓库镜像，失败记入日志。普通实验、工作台和需要追加评分的 Benchmark 在下发前调用评分环境检查。首次使用和镜像 ID 变化时执行禁网自检。同进程并发请求共享进行中的检查，失败后释放等待状态，后续请求可以重试。任务最终按本地镜像 ID 运行，评分容器始终使用 `--pull=never`。

评分镜像只提供运行依赖。[API 侧的代码注入](../../extensions/evaluation/benchmarks/harbor/verifier-code.ts) 在获得并发名额后创建一个不启动的临时容器，用 `docker cp` 将随 API 发布的 `verifier.mjs` 和 `skill_guard.py` 写入其匿名卷，文件权限为 `0444`。评分容器通过 `--volumes-from=<临时容器>:ro` 在 `/app` 读取。这样 API 在容器内运行时也无需与宿主机共享源码路径。挂载来源由 API 生成，设备和评估器无法指定。Trial 结束、失败或取消后清理临时容器和卷。

1. [调度适配器](../../extensions/evaluation/benchmarks/harbor/grading.ts) 校验归属和大小，按进程限制并发。有源归档时重建允许恢复的回答，走 Regrade。历史快照和旧设备结果走 nop。两种方式均跳过被测模型。
2. [服务端 Trial](../../extensions/evaluation/benchmarks/harbor/grading_trial.py) 通过 `import_path` 选择 `GradingEnvironment` 和 `CaseVerifier`。API 通过部署平台时使用的 Docker 为每题启动一个 Verifier 容器。只有 API 挂载 Docker 套接字。[评分程序](../../extensions/evaluation/evaluators/harbor-verifier.ts) 和本题评估器 Skill 脚本共用容器。模型、轨迹和附件请求经管道回到平台处理。脚本在子进程中执行，使用独立临时目录、Seccomp 和资源限制。同题各项共享文件系统，脚本之间不提供文件访问隔离。Seccomp 加载失败时拒绝该次脚本调用。沙箱启动失败时本次评分失败。
3. 平台按顺序核对 Case、评估器版本、分数范围与 Harbor 奖励。评分依据带 `gradingTrialId`，有源归档时增加 `sourceTrialId`。评分临时文件随 Trial 清理。部署方法和运行时配置见[操作说明](../../docs/zh/how-to/platform/harbor-benchmark.md#普通实验的服务端评分)。
