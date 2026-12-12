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

实验、每题的运行记录和 Job 在同一个事务内创建。Job 元数据保存在首个 Case 的记录中，其余 Case 记录引用相同的锚点。用既有设备锁领取命令，ACK 在实验事务内确认整批 Case 与投递次数。能力声明用事务库持久化供页面判断，实际派单以当前 WebSocket 的声明为准。

同设备的 Harbor Job 可以并行执行，环境检查可以与多个 Job 同时进行。既有设备锁仅用于事务内原子领取 Job，环境检查按准备记录领取。执行通过各自的命令 ID 和投递次数维护租约、取消及回执。每个 Job 保留实验设置的题内并行度。共享 Harbor 运行时的首次安装只运行一次，所有仍在等待的任务复用安装结果。

同一个 Job 内，已完成的 Trial 独立上传和重试，由各自的 Case Run 回执确认。单客户端的所有 Job 共享 4 个回传名额，名额在读取产物前取得，等待重试时释放。已失效 Case 的回执拒绝局限于对应 Run，设备保留被拒绝的本地文件。所选 OpenCode Agent 的配置与凭据在执行设备上准备，平台验证 Trial 时使用冻结的 Agent 名称核对挂载执行结果。JiuwenSwarm 企业版的中继检查在客户端准备和执行时完成。企业版失败 Case 的 Trace 关联可独立结束，保留原失败状态及分数。

设备按命令与产物摘要保留本机回执，网络重试复用原消息。设备可在进度消息中附上已启动的 Case Run ID，平台记录开始、验证和结束时间。报告据此区分仍在等待的题和已启动的 Trial，并展示耗时。设备可在原 Trial 回执的 `runFacts` 中附带链路异常状态，该状态独立于官方评分，补充状态的设备仍可重放旧回执。Case 重跑核对该题及其所属 Job 已结束，再创建新 Run ID。已结束的官方评分可复用原 Trial 重评，单项追加重评复用原 Trace 并只更新指定结果。Job 凭据只受理本 Job 内已确认的 Run。平台验证 Trial 的题号、Agent、模型和证据，保存原始指标，并在 reward 可折算时另存 0–100 分值。

设备 ACK 后，平台在事务库保存执行租约。已认证连接的 WebSocket 心跳和重连 ACK 续租，续租以数据库时间为准，受原执行截止时间约束。设备可在租约内切换平台实例并继续原命令。租约失效后，平台按 Job 和原 Case Run 核对已持久化的回执，只为未完成的 Case 在原设备上排队一次恢复执行。恢复沿用实验、Job ID 和单题解包额度，生成新的命令编号、Case Run ID 及回调凭据。旧命令的未完成回执不能写回，已接收回执及已保存结果保留。到达执行截止时间、取消或恢复后再次中断时，结束尚未完成的 Case。

Harbor 进程退出后，设备保留已落盘的 Trial 结果。上传遇到 503 时，在原命令和租约下使用同一 Run ID 与结果摘要重试，直到平台确认接收。设备重启后可从工作目录继续补传。进度消息、Trial 上传和结果回执独立处理。设备可在结果的 `runFacts.harborTrialStartedAt` 中附带已落盘的启动时间，进度回执延迟时平台也能记录本次 Trial 的实际开始时间。

如果执行端进程重启后发现本地 Job 已开始，且没有进程退出标记，补发已落盘结果后用 `interrupted` 交还剩余题。平台立即结束该次执行租约并沿用原截止时间恢复。单个 Job 超过 Node 定时器的单次上限时，客户端按绝对截止时间分段计时。

此前已确认且仍待取消确认的 Job 会在重连 ACK 时再次收到 `CANCEL`。客户端停止本地任务并清理工作目录后回传 `cancelled`。平台收到终态回执后清除后台取消状态。

新 Job 可在冻结命令中附带 `deferredTrace: true`。支持的设备将 Trace 保存到独立的本地队列，官方 Trial 回执和校验可先完成。网络故障、限流与服务端错误会后台重试，队列在客户端重启后继续投递。上传重试最长七天。OTLP 响应的 `X-Agent-Insight-Trace-Id` 确认了预期的 Trace ID 后，设备通过原 Case Run 的 progress 回调绑定链路。回调凭据只适用于原 Job 的有效 Case Run，晚到时保留已完成的官方和追加结果，仅补评缺少链路证据的追加项。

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

创建实验时冻结追加评估器的标识和版本。对已发布的自定义 LLM 评估器，同时冻结 Prompt、模型和 Skill 内容。官方结果提交时登记追加评分，独立后台任务按 Case Run 领取，通过持久化租约保护写回。必要时等待 Trace 完成索引，最多两分钟。各追加评估器复用同一个冻结 Trace 和输出，逐项存储结果。调度中断后已记录的评估项继续保留。官方分数及聚合指标独立发布，追加结果复用现有实验报告的 `results`。Case 故障诊断通过现有接口读取该题的官方和追加评分。同配置复用沿用评估器版本，重跑 Case 使用新 Run 的 Trace。

企业版设备随 Case 回传经过 Trial 校验的会话和请求编号。平台在所属账号的观测索引中匹配已完成的主 Agent Trace，再关联 Case。没有追加评估器时也可补回链接。

九问企业版执行端在答题容器内用 `pwd -P` 获取工具的默认工作目录，通过 v3 工具桥绑定到本次 Trial 的九问会话。预检通过后，Rail 用该目录替换送给模型的 `directory_boundaries`，并在调用结束后恢复原提示段。题面通过原来的消息通道发送。

### 导入与运行快照

本地题包通过任务元数据声明 SWE-bench Verified 子集时，所有任务必须使用同一标记，并且规范化后的任务 ID 唯一且属于官方集合。数据集 Case 通过 `values.harborAgentTimeouts` 提供题目声明的时限。新实验保存设备上报的 Agent 展示名，取消 Case 时保存最后已知的执行状态。缺少这两项快照的历史记录按已有信息展示。

Harbor 的有限数值 reward 在 0 至 1 之间时折算为百分制。仅两个端点产生通过或未通过结论。客户端在写入待上传目录前清理敏感 Trace 属性，按本次运行重建 xiaoO 会话与 span 关系，并校验 JiuwenSwarm 个人版的遥测来源。企业版使用设备上报的 Agent 身份关联 session 和 request。

企业版 Agent 的单条 bash 超时按工具错误回传，重复调用编号复用工具回执。在作答阶段发生异常、运行时允许采用评分且评估器随后完成时，设备可在 Trial 包附带脱敏的 `agentIssue`（`tool_timeout` 或 `interrupted`）。服务端核对评分文件与结果一致后将诊断随 Case 返回，正式分数按原规则计入汇总。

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
