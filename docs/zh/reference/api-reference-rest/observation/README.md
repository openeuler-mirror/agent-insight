# 观测 API

内容整理自 `apps/server/rest-interfaces/observation/` 下的 OpenAPI 契约，与契约不一致时以契约为准。

观测 API 负责采集与查询平台的可观测性数据：OTLP Trace 与日志上报、Langfuse OTLP 兼容入口、执行与会话证据、标签与执行标签、Agent 总览与仪表盘、多 Agent 协作以及诊断对话历史。

## 模块约定

认证、请求体、幂等键、分页、错误体和 HTTP 状态码的对应关系属于平台通用约定，各模块一致，见 [REST API 通用约定](../conventions.md)。观测 API 的模块约定如下：

- **基础路径**：项目内观测接口位于 `/v1/projects/{projectId}/observation/...`，诊断对话历史位于 `/v1/projects/{projectId}/diagnosis/...`；就绪检查为 `/ready`。
- **采集入口**：OTLP 与 Langfuse 兼容入口使用独立认证方案，具体见契约的 `security` 声明与示例命令。

## 资源

| 分组 | 资源 | 路径 | 用途 | 对象 |
| --- | --- | --- | --- | --- |
| Trace 数据 | [Trace 查询](traces.md) | `v1/projects/{projectId}/observation/traces` | 按条件列出 Trace，读取详情、Span 快照和协作关系 | [TraceSummary](traces.md#tracesummarytrace-摘要对象)、[NativeCollaboration](traces.md#nativecollaborationtrace-协作关系对象) |
| Trace 数据 | [Trace 导入与快照](trace-imports.md) | `v1/projects/{projectId}/observation` | 接收 Trace 数据，按回执查询导入结果，并保存 Trace 版本快照 | [Receipt](trace-imports.md#receipt导入回执对象)、[TraceEvidence](trace-imports.md#traceevidencetrace-证据快照对象) |
| Trace 数据 | [数据就绪检查](ready.md) | `ready` | 检查平台的数据依赖是否就绪 | — |
| 标签 | [执行标签绑定](execution-tags.md) | `v1/projects/{projectId}/observation/executions/{executionId}/tags` | 读取、绑定、替换和解绑执行的标签 | [TagBindings](execution-tags.md#tagbindings执行标签绑定对象)、[TagIds](execution-tags.md#tagids标签编号列表对象) |
| 标签 | [标签管理](trace-tags.md) | `v1/projects/{projectId}/observation/tags` | 列出、新建、更新和删除项目的标签 | [Tag](trace-tags.md#tag标签对象)、[TagDraft](trace-tags.md#tagdraft标签草稿对象) |
| Agent 与协作 | [Agent 总览](agents.md) | `v1/projects/{projectId}/observation/agents` | 查询 Agent 总览，删除用户 Agent 及其关联 Trace | [AgentPage](agents.md#agentpageagent-分页对象)、[AgentSummary](agents.md#agentsummaryagent-摘要对象)、[AgentDeletionResult](agents.md#agentdeletionresultagent-删除结果对象) |
| Agent 与协作 | [项目指标看板](fleet-metrics.md) | `v1/projects/{projectId}/observation/fleet` | 查询项目级指标趋势、分布、可靠性和单个 Agent 的运行指标 | [FleetMetrics](fleet-metrics.md#fleetmetrics项目指标对象)、[FleetTrendBucket](fleet-metrics.md#fleettrendbucket指标趋势分桶对象)、[FleetTrends](fleet-metrics.md#fleettrends项目指标趋势对象)、[FleetBreakdowns](fleet-metrics.md#fleetbreakdowns项目指标分布对象)、[FleetReliability](fleet-metrics.md#fleetreliability项目可靠性指标对象)、[FleetAgent](fleet-metrics.md#fleetagentagent-运行指标对象) |
| Agent 与协作 | [多 Agent 协作](collaborations.md) | `v1/projects/{projectId}/observation/collaborations` | 列出协作，查询协作成员和关系，并重新关联协作事件与 Trace | [CollaborationList](collaborations.md#collaborationlist协作列表对象)、[CollaborationSummary](collaborations.md#collaborationsummary协作摘要对象)、[CollaborationEvent](collaborations.md#collaborationevent协作事件对象)、[CollaborationNode](collaborations.md#collaborationnode协作节点对象)、[CollaborationPage](collaborations.md#collaborationpage协作明细对象) |
| 执行记录 | [执行会话与可靠性](execution-evidence.md) | `v1/projects/{projectId}/observation` | 查询执行的会话、线程关系和可靠性事件时间线 | [ExecutionSession](execution-evidence.md#executionsession执行会话对象)、[ExecutionRecoveryAction](execution-evidence.md#executionrecoveryaction恢复动作对象)、[ExecutionRecoveryResult](execution-evidence.md#executionrecoveryresult恢复结果对象)、[ExecutionReliability](execution-evidence.md#executionreliability执行可靠性对象)、[ExecutionReliabilityAnchor](execution-evidence.md#executionreliabilityanchor可靠性事件定位对象)、[ExecutionReliabilityMarker](execution-evidence.md#executionreliabilitymarker可靠性事件标记对象) |
| 执行记录 | [运行记录](observation-records.md) | `v1/projects/{projectId}/observation` | 读取和删除运行记录，修改业务标注，并读取工作台与任务统计 | [ObservationHistory](observation-records.md#observationhistory运行记录分页对象)、[ObservedExecution](observation-records.md#observedexecution观测执行记录对象)、[TraceFacetValues](observation-records.md#tracefacetvalues筛选项取值对象)、[TraceListStatistics](observation-records.md#traceliststatisticstrace-列表统计对象)、[DashboardStats](observation-records.md#dashboardstats工作台统计对象)、[TaskStatistics](observation-records.md#taskstatistics任务用量统计对象) |
| 执行记录 | [诊断会话](diagnosis-sessions.md) | `v1/projects/{projectId}/diagnosis/sessions` | 创建或读取指定执行已保存的诊断会话 | [DiagnosisConversation](diagnosis-sessions.md#diagnosisconversation诊断对话对象)、[DiagnosisSession](diagnosis-sessions.md#diagnosissession诊断会话对象)、[TraceFilterClause](diagnosis-sessions.md#tracefilterclausetrace-筛选条件对象) |
| 数据接入 | [OTLP 数据接收](otlp-ingestion.md) | `v1/projects/{projectId}/observation` | 通过 OTLP/HTTP 接收 Trace、日志和指标 | [OtlpValue](otlp-ingestion.md#otlpvalueotlp-属性值对象) |
| 数据接入 | [Langfuse 兼容接入](langfuse-otlp.md) | `v1/projects/{projectId}/observation/langfuse/api/public/otel/v1/traces` | 受理 Langfuse SDK 上报的项目 Trace | [LangfuseTraceReceipt](langfuse-otlp.md#langfusetracereceiptlangfuse-接收回执对象)、[OtlpAttribute](langfuse-otlp.md#otlpattributeotlp-属性对象)、[OtlpResourceSpans](langfuse-otlp.md#otlpresourcespansotlp-资源-span-对象)、[OtlpScopeSpans](langfuse-otlp.md#otlpscopespansotlp-作用域-span-对象)、[OtlpTraceExport](langfuse-otlp.md#otlptraceexportotlp-trace-导出对象)、[OtlpSpan](langfuse-otlp.md#otlpspanotlp-span-对象)、[OtlpValue](langfuse-otlp.md#otlpvalueotlp-属性值对象) |
| 数据接入 | [协作事件与交互记录上报](collaboration-ingestion.md) | `v1/projects/{projectId}/observation/ingest` | 上报协作事件，绑定协作会话，并归档框架交互记录 | [FrameworkInteraction](collaboration-ingestion.md#frameworkinteraction框架交互记录对象) |
| 数据接入 | [可靠性事件上报](reliability-events.md) | `v1/projects/{projectId}/observation/ingest/ras-events` | 上报、查询和删除可靠性事件及运行记录 | [RasEvent](reliability-events.md#rasevent可靠性事件对象) |
| 数据接入 | [Skill 版本同步](skill-sync.md) | `v1/projects/{projectId}/observation/ingest/sync` | 读取客户端可用的 Skill 版本清单，并把指定版本同步到受管 OpenCode 工作区 | — |

## 端点一览

| 方法 | 路径（相对基础路径） | 说明 | 资源 |
| --- | --- | --- | --- |
| `GET` | `v1/projects/{projectId}/observation/traces` | [查询 Trace 列表](traces.md#查询-trace-列表) | [Trace 查询](traces.md) |
| `GET` | `v1/projects/{projectId}/observation/traces/{traceId}` | [查询 Trace 详情](traces.md#查询-trace-详情) | [Trace 查询](traces.md) |
| `GET` | `v1/projects/{projectId}/observation/traces/{traceId}/export` | [下载当前已索引的 Trace Span 快照](traces.md#下载当前已索引的-trace-span-快照) | [Trace 查询](traces.md) |
| `GET` | `v1/projects/{projectId}/observation/traces/{traceId}/collaboration` | [读取 Trace 中的 Agent 调用关系](traces.md#读取-trace-中的-agent-调用关系) | [Trace 查询](traces.md) |
| `POST` | `v1/projects/{projectId}/observation/traces` | [接收 OTLP Trace](trace-imports.md#接收-otlp-trace) | [Trace 导入与快照](trace-imports.md) |
| `POST` | `v1/projects/{projectId}/observation/traces/imports` | [提交Trace 列表imports](trace-imports.md#提交trace-列表imports) | [Trace 导入与快照](trace-imports.md) |
| `POST` | `v1/projects/{projectId}/observation/traces/{traceId}/snapshots` | [保存指定 Trace 版本的不可变证据](trace-imports.md#保存指定-trace-版本的不可变证据) | [Trace 导入与快照](trace-imports.md) |
| `GET` | `v1/projects/{projectId}/observation/trace-batches/{receiptId}` | [查询上报回执](trace-imports.md#查询上报回执) | [Trace 导入与快照](trace-imports.md) |
| `GET` | `v1/projects/{projectId}/observation/trace-batches/{receiptId}/raw` | [下载原始上报内容](trace-imports.md#下载原始上报内容) | [Trace 导入与快照](trace-imports.md) |
| `GET` | `ready` | [检查平台数据依赖就绪状态](ready.md#检查平台数据依赖就绪状态) | [数据就绪检查](ready.md) |
| `GET` | `v1/projects/{projectId}/observation/executions/{executionId}/tags` | [读取当前项目内执行的绑定标签](execution-tags.md#读取当前项目内执行的绑定标签) | [执行标签绑定](execution-tags.md) |
| `POST` | `v1/projects/{projectId}/observation/executions/{executionId}/tags` | [绑定指定标签并保留原标签](execution-tags.md#绑定指定标签并保留原标签) | [执行标签绑定](execution-tags.md) |
| `PUT` | `v1/projects/{projectId}/observation/executions/{executionId}/tags` | [替换执行的完整标签列表，空数组清除全部绑定](execution-tags.md#替换执行的完整标签列表空数组清除全部绑定) | [执行标签绑定](execution-tags.md) |
| `DELETE` | `v1/projects/{projectId}/observation/executions/{executionId}/tags` | [解除指定标签与该执行的绑定](execution-tags.md#解除指定标签与该执行的绑定) | [执行标签绑定](execution-tags.md) |
| `GET` | `v1/projects/{projectId}/observation/tags` | [列出项目可见标签](trace-tags.md#列出项目可见标签) | [标签管理](trace-tags.md) |
| `POST` | `v1/projects/{projectId}/observation/tags` | [新建标签](trace-tags.md#新建标签) | [标签管理](trace-tags.md) |
| `PUT` | `v1/projects/{projectId}/observation/tags/{id}` | [更新标签](trace-tags.md#更新标签) | [标签管理](trace-tags.md) |
| `DELETE` | `v1/projects/{projectId}/observation/tags/{id}` | [删除标签及当前项目的标签绑定](trace-tags.md#删除标签及当前项目的标签绑定) | [标签管理](trace-tags.md) |
| `GET` | `v1/projects/{projectId}/observation/agents` | [查询 Agent 总览](agents.md#查询-agent-总览) | [Agent 总览](agents.md) |
| `DELETE` | `v1/projects/{projectId}/observation/agents/{id}` | [删除用户 Agent 及其关联 Trace](agents.md#删除用户-agent-及其关联-trace) | [Agent 总览](agents.md) |
| `GET` | `v1/projects/{projectId}/observation/fleet/trends` | [查询项目系统指标与趋势](fleet-metrics.md#查询项目系统指标与趋势) | [项目指标看板](fleet-metrics.md) |
| `GET` | `v1/projects/{projectId}/observation/fleet/breakdowns` | [查询性能、模型、工具、Agent 及编排分布](fleet-metrics.md#查询性能模型工具agent-及编排分布) | [项目指标看板](fleet-metrics.md) |
| `GET` | `v1/projects/{projectId}/observation/fleet/reliability` | [查询可靠性指标和异常 Trace](fleet-metrics.md#查询可靠性指标和异常-trace) | [项目指标看板](fleet-metrics.md) |
| `GET` | `v1/projects/{projectId}/observation/fleet/agent` | [查询 Agent 运行指标和慢 Trace](fleet-metrics.md#查询-agent-运行指标和慢-trace) | [项目指标看板](fleet-metrics.md) |
| `GET` | `v1/projects/{projectId}/observation/collaborations` | [列出项目可见的协作](collaborations.md#列出项目可见的协作) | [多 Agent 协作](collaborations.md) |
| `GET` | `v1/projects/{projectId}/observation/collaborations/{collaborationId}` | [查询协作成员、关系和原始 Trace 引用](collaborations.md#查询协作成员关系和原始-trace-引用) | [多 Agent 协作](collaborations.md) |
| `POST` | `v1/projects/{projectId}/observation/collaborations/relink` | [重新关联协作事件与 Trace](collaborations.md#重新关联协作事件与-trace) | [多 Agent 协作](collaborations.md) |
| `GET` | `v1/projects/{projectId}/observation/session` | [查询执行会话和线程关系](execution-evidence.md#查询执行会话和线程关系) | [执行会话与可靠性](execution-evidence.md) |
| `GET` | `v1/projects/{projectId}/observation/executions/{executionId}/reliability` | [查询执行的可靠性事件与处置时间线](execution-evidence.md#查询执行的可靠性事件与处置时间线) | [执行会话与可靠性](execution-evidence.md) |
| `GET` | `v1/projects/{projectId}/observation/observation-data` | [读取项目内的执行记录](observation-records.md#读取项目内的执行记录) | [运行记录](observation-records.md) |
| `GET` | `v1/projects/{projectId}/observation/dashboard/stats` | [读取工作区统计、告警与近期活动](observation-records.md#读取工作区统计告警与近期活动) | [运行记录](observation-records.md) |
| `DELETE` | `v1/projects/{projectId}/observation/data` | [删除匹配的运行记录](observation-records.md#删除匹配的运行记录) | [运行记录](observation-records.md) |
| `PATCH` | `v1/projects/{projectId}/observation/data` | [修改运行记录的业务标注](observation-records.md#修改运行记录的业务标注) | [运行记录](observation-records.md) |
| `GET` | `v1/projects/{projectId}/observation/task-stats` | [读取指定任务的用量、耗时和调用次数](observation-records.md#读取指定任务的用量耗时和调用次数) | [运行记录](observation-records.md) |
| `GET` | `v1/projects/{projectId}/diagnosis/sessions` | [读取指定执行已保存的诊断对话](diagnosis-sessions.md#读取指定执行已保存的诊断对话) | [诊断会话](diagnosis-sessions.md) |
| `POST` | `v1/projects/{projectId}/diagnosis/sessions` | [创建或读取诊断会话](diagnosis-sessions.md#创建或读取诊断会话) | [诊断会话](diagnosis-sessions.md) |
| `POST` | `v1/projects/{projectId}/observation/otlp/v1/traces` | [接收 OTLP/HTTP traces](otlp-ingestion.md#接收-otlphttp-traces) | [OTLP 数据接收](otlp-ingestion.md) |
| `POST` | `v1/projects/{projectId}/observation/otlp/v1/logs` | [接收 OTLP/HTTP logs](otlp-ingestion.md#接收-otlphttp-logs) | [OTLP 数据接收](otlp-ingestion.md) |
| `POST` | `v1/projects/{projectId}/observation/otlp/v1/metrics` | [接收 OTLP/HTTP metrics](otlp-ingestion.md#接收-otlphttp-metrics) | [OTLP 数据接收](otlp-ingestion.md) |
| `POST` | `v1/projects/{projectId}/observation/logs` | [接收 OTLP 日志](otlp-ingestion.md#接收-otlp-日志) | [OTLP 数据接收](otlp-ingestion.md) |
| `POST` | `v1/projects/{projectId}/observation/metrics` | [接收 OTLP 指标](otlp-ingestion.md#接收-otlp-指标) | [OTLP 数据接收](otlp-ingestion.md) |
| `POST` | `v1/projects/{projectId}/observation/langfuse/api/public/otel/v1/traces` | [受理 Langfuse SDK 的 Trace](langfuse-otlp.md#受理-langfuse-sdk-的-trace) | [Langfuse 兼容接入](langfuse-otlp.md) |
| `POST` | `v1/projects/{projectId}/observation/ingest/collaborations/events` | [上报协作事件](collaboration-ingestion.md#上报协作事件) | [协作事件与交互记录上报](collaboration-ingestion.md) |
| `POST` | `v1/projects/{projectId}/observation/ingest/collaborations/sessions` | [绑定协作会话到 Trace 会话](collaboration-ingestion.md#绑定协作会话到-trace-会话) | [协作事件与交互记录上报](collaboration-ingestion.md) |
| `POST` | `v1/projects/{projectId}/observation/ingest/upload` | [归档框架交互记录](collaboration-ingestion.md#归档框架交互记录) | [协作事件与交互记录上报](collaboration-ingestion.md) |
| `POST` | `v1/projects/{projectId}/observation/ingest/ras-events` | [上报可靠性事件](reliability-events.md#上报可靠性事件) | [可靠性事件上报](reliability-events.md) |
| `GET` | `v1/projects/{projectId}/observation/ingest/ras-events` | [查询可靠性事件或任务汇总](reliability-events.md#查询可靠性事件或任务汇总) | [可靠性事件上报](reliability-events.md) |
| `DELETE` | `v1/projects/{projectId}/observation/ingest/ras-events` | [按授权范围删除可靠性运行记录](reliability-events.md#按授权范围删除可靠性运行记录) | [可靠性事件上报](reliability-events.md) |
| `GET` | `v1/projects/{projectId}/observation/ingest/sync/manifest` | [读取客户端可用的 Skill 版本清单](skill-sync.md#读取客户端可用的-skill-版本清单) | [Skill 版本同步](skill-sync.md) |
| `POST` | `v1/projects/{projectId}/observation/ingest/sync/opencode` | [同步 Skill 版本到 OpenCode 工作区](skill-sync.md#同步-skill-版本到-opencode-工作区) | [Skill 版本同步](skill-sync.md) |

## 参考

- [观测 API 通用对象](common.md)：下列对象被多个端点引用，统一在这里说明。各资源页遇到这些对象时链接到这里。
- [REST API 通用约定](../conventions.md)：认证、请求体、幂等键、分页、错误体，以及 HTTP 状态码与错误分类的对应关系
