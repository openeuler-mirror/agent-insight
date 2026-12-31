# 评测 API

内容整理自 `apps/server/rest-interfaces/evaluation/` 下的 OpenAPI 契约，与契约不一致时以契约为准。

评测 API 覆盖平台的结果评测、轨迹评测、Skill 专项评测与 Benchmark 设备管理，统一提供评测集准备、任务受理、状态查询、结果读取和质量分析能力。

## 模块约定

认证、请求体、幂等键、分页、错误体和 HTTP 状态码的对应关系属于平台通用约定，各模块一致，见 [REST API 通用约定](../conventions.md)。评测 API 的模块约定如下：

- **基础路径**：评测接口主要位于 `/v1/projects/{projectId}/evaluation/...`，批量评测任务与部分诊断数据位于 `/v1/projects/{projectId}/diagnosis/...`。
- **评测任务**：写操作通过请求体或幂等键约束重复提交；具体字段与约束见各资源页。

## 资源

| 分组 | 资源 | 路径 | 用途 | 对象 |
| --- | --- | --- | --- | --- |
| 评测集 | [评测集管理](datasets.md) | `projects/{projectId}/evaluation/datasets` | 创建、编辑、发布、查看和暂存评测集 | [DatasetPage](datasets.md#datasetpage评测集分页对象)、[DatasetCase](datasets.md#datasetcase评测用例对象)、[DatasetVersion](datasets.md#datasetversion评测集版本对象)、[GeneratedDatasetMetadata](datasets.md#generateddatasetmetadata生成评测集元数据对象)、[DatasetDraftView](datasets.md#datasetdraftview评测集草稿视图对象) |
| 评测集 | [评测集生成与清理](dataset-generation.md) | `projects/{projectId}/evaluation/datasets` | 从 Trace 生成评测集和用例草稿，回流用例，删除评测集并查询清理进度 | [Config](dataset-generation.md#config评测配置项对象)、[Progress](dataset-generation.md#progress生成进度对象)、[Deletion](dataset-generation.md#deletion评测集删除进度对象)、[TraceBackflowSource](dataset-generation.md#tracebackflowsourcetrace-回流来源对象)、[TraceDraft](dataset-generation.md#tracedrafttrace-用例草稿对象)、[BackflowReceipt](dataset-generation.md#backflowreceipttrace-回流回执对象)、[BackflowTarget](dataset-generation.md#backflowtarget回流目标对象) |
| 评测集 | [Benchmark 题集目录](benchmark-datasets.md) | `projects/{projectId}/evaluation/benchmark/dataset-catalog` | 列出支持评测的数据集及其导入状态，并把已配置的题集加入导入队列 | — |
| 实验 | [实验管理](experiments.md) | `projects/{projectId}/evaluation/experiments` | 创建、查看、重命名、复制和删除实验，处理实验取消 | [CaseRow](experiments.md#caserow实验用例行对象)、[Management](experiments.md#management实验用例管理信息对象)、[PendingCancellation](experiments.md#pendingcancellation待确认取消对象) |
| 实验 | [实验运行](experiment-runs.md) | `projects/{projectId}/evaluation/experiments/{experimentId}` | 登记实验运行，补扫 Trace，读取运行状态和评分 | — |
| 实验 | [实验用例](experiment-cases.md) | `projects/{projectId}/evaluation/experiments/{experimentId}/cases` | 从 Trace 追加或移除实验用例，并重跑用例 | [AppendCase](experiment-cases.md#appendcase追加用例请求对象) |
| 实验 | [实验结果修正](experiment-results.md) | `projects/{projectId}/evaluation/experiments/{experimentId}/results/{resultId}` | 设置或撤销人工修正，并重跑指定结果的评估器 | — |
| 实验 | [实验评论](experiment-comments.md) | `projects/{projectId}/evaluation/experiments/{experimentId}/comments` | 读取、发表和删除实验、用例或结果的评论 | [Comment](experiment-comments.md#comment评论对象) |
| 实验 | [实验执行端](execution-targets.md) | `—` | 查询可用的实验执行端，以及指定评测集版本可用的设备、Agent、模型和参数模板 | [ExperimentAgents](execution-targets.md#experimentagents实验-agent-诊断对象)、[BenchmarkTarget](execution-targets.md#benchmarktargetbenchmark-执行端对象) |
| 评分作业 | [评分作业](jobs.md) | `projects/{projectId}/evaluation/jobs` | 创建、查询和停止可独立运行的评分作业，并读取评分结果 | [Asset](jobs.md#assetbenchmark-数据集资产对象)、[TraceSource](jobs.md#tracesourcetrace-来源对象)、[JobStatus](jobs.md#jobstatus评分作业状态对象)、[FailedCase](jobs.md#failedcase评分失败用例对象)、[ScoredCase](jobs.md#scoredcase已评分用例对象) |
| 评分作业 | [外部评分导入](result-imports.md) | `projects/{projectId}/evaluation/result-imports` | 导入外部计算得到的 Skill 分数 | — |
| 评估器 | [评估器管理](evaluators.md) | `projects/{projectId}/evaluation` | 查看已注册的评估器，新增、发布和维护自定义评估器及其 Skill 文件 | [Collection](evaluators.md#collection评估器集合对象)、[Evaluator](evaluators.md#evaluator评估器对象)、[VersionView](evaluators.md#versionview评估器版本视图对象)、[Import](evaluators.md#import评估器导入对象)、[Files](evaluators.md#filesskill-文件列表对象) |
| Benchmark 评测 | [评测环境准备](environment-preparations.md) | `projects/{projectId}/evaluation/experiments/environment-preparations` | 检查并准备实验的设备环境，查询环境检查任务 | [EnvironmentTask](environment-preparations.md#environmenttask环境准备任务对象) |
| Benchmark 评测 | [Benchmark 数据生成](benchmark-generation.md) | `projects/{projectId}/evaluation/skills/{name}/benchmark-generate` | 为指定 Skill 版本生成召回率和执行效果评测数据 | [SkillBenchmarkGeneration](benchmark-generation.md#skillbenchmarkgenerationskill-benchmark-生成结果对象) |
| Benchmark 评测 | [可靠性评测目录](reliability-catalog.md) | `—` | 读取 Harbor 可靠性评测的扰动目录，以及故障模式和所需参数 | [ReliabilityCatalog](reliability-catalog.md#reliabilitycatalog可靠性评测目录对象)、[FaultMode](reliability-catalog.md#faultmode故障模式对象) |
| Benchmark 评测 | [Benchmark 实验结果](benchmark-experiments.md) | `projects/{projectId}/evaluation/benchmark/experiments/{experimentId}` | 查询 Benchmark 实验汇总和用例结果 | [BenchmarkReport](benchmark-experiments.md#benchmarkreportbenchmark-实验报告对象) |
| Benchmark 评测 | [Benchmark 执行上报](benchmark-runs.md) | `projects/{projectId}/evaluation/benchmark` | 由设备和评测服务上报执行进度并提交终态 | [NormalizedResult](benchmark-runs.md#normalizedresult归一化评分结果对象) |
| Benchmark 评测 | [Benchmark 产物](benchmark-artifacts.md) | `projects/{projectId}/evaluation/benchmark` | 上传并读取执行提交物和评分证据 | [ArtifactReceipt](benchmark-artifacts.md#artifactreceipt产物回执对象) |
| Benchmark 评测 | [评测记录](evaluation-records.md) | `projects/{projectId}/evaluation/evaluations/{evaluationId}` | 读取评测记录关联的 Skill 版本 | — |
| Skill 评测 | [Agent 评测版本](agent-evaluation-versions.md) | `projects/{projectId}/evaluation/agent-versions` | 读取和登记外部 Agent 的评测版本 | [AgentEvaluationVersion](agent-evaluation-versions.md#agentevaluationversionagent-评测版本对象)、[AgentEvaluationVersionHistory](agent-evaluation-versions.md#agentevaluationversionhistoryagent-评测版本历史对象)、[AgentIdentity](agent-evaluation-versions.md#agentidentityagent-标识对象)、[AgentEvaluationVersionDraft](agent-evaluation-versions.md#agentevaluationversiondraftagent-评测版本草稿对象) |
| Skill 评测 | [Skill 静态评测](skill-static-evaluation.md) | `projects/{projectId}/evaluation` | 执行指定 Skill 版本的静态评测，读取评测摘要和质量门禁 | [StaticEvaluation](skill-static-evaluation.md#staticevaluation静态评测对象)、[StaticSummary](skill-static-evaluation.md#staticsummary静态评测摘要对象)、[StaticIssue](skill-static-evaluation.md#staticissue静态评测问题对象)、[StaticOverview](skill-static-evaluation.md#staticoverview静态评测概览对象)、[StaticRun](skill-static-evaluation.md#staticrun静态评测运行对象) |
| Skill 评测 | [Skill 评测工作台](skill-workbench.md) | `projects/{projectId}` | 为正式 Skill 版本创建实验，生成触发分析评测集，查看静态修复记录 | [DatasetRef](skill-workbench.md#datasetref评测集引用对象)、[DatasetSummary](skill-workbench.md#datasetsummary评测集摘要对象)、[EvaluatorRef](skill-workbench.md#evaluatorref评估器引用对象)、[ExperimentFinding](skill-workbench.md#experimentfinding实验发现对象)、[TraceEvidence](skill-workbench.md#traceevidencetrace-证据引用对象)、[WorkbenchCatalog](skill-workbench.md#workbenchcatalog评测工作台目录对象)、[CreatedWorkbenchExperiment](skill-workbench.md#createdworkbenchexperiment已创建工作台实验对象) |
| 触发评测 | [触发评测](trigger-evaluation.md) | `projects/{projectId}/evaluation/skill-eval/trigger/{skillName}` | 维护 Skill 的触发评测集，启动、查询和终止触发评测运行 | [TriggerSetInfo](trigger-evaluation.md#triggersetinfo触发评测集信息对象)、[TriggerSetResponse](trigger-evaluation.md#triggersetresponse触发评测集响应对象)、[TriggerSet](trigger-evaluation.md#triggerset触发评测集对象)、[TriggerRun](trigger-evaluation.md#triggerrun触发评测运行对象)、[TriggerRunRequest](trigger-evaluation.md#triggerrunrequest触发评测运行请求对象) |
| 任务评测 | [A/B 评测任务](grayscale-tasks.md) | `projects/{projectId}/diagnosis` | 创建、查询、更新和操作批量或灰度 A/B 评测任务 | [GrayscaleTask](grayscale-tasks.md#grayscaletaskab-评测任务对象)、[GrayscaleDetail](grayscale-tasks.md#grayscaledetailab-评测任务详情对象)、[GrayscaleSide](grayscale-tasks.md#grayscalesideab-评测分组结果对象) |
| 任务评测 | [批量评测任务](batch-tasks.md) | `projects/{projectId}/diagnosis/batch-tasks` | 创建批量评测任务，读取状态并提交评测、终止或重试 | [BatchTaskDetail](batch-tasks.md#batchtaskdetail评测任务详情对象)、[BatchAction](batch-tasks.md#batchaction评测任务操作对象) |
| 轨迹评测 | [独立轨迹评测](trajectory-runs.md) | `projects/{projectId}/evaluation` | 新建、追加、查询和删除独立轨迹评测，读取评分结果，终止运行中的评测 | [RunDeletion](trajectory-runs.md#rundeletion轨迹评测删除结果对象)、[ResultDeletion](trajectory-runs.md#resultdeletion轨迹评分删除结果对象)、[IndependentSubmission](trajectory-runs.md#independentsubmission独立提交回执对象)、[WatchResult](trajectory-runs.md#watchresult自动观测设置结果对象)、[StopResult](trajectory-runs.md#stopresult终止评测结果对象) |
| 轨迹评测 | [实验轨迹评分](experiment-trajectories.md) | `projects/{projectId}/evaluation/experiments` | 读取实验的轨迹批次和结果，新建实验或追加 Trace 评分 | [ExperimentSubmission](experiment-trajectories.md#experimentsubmission实验提交回执对象) |
| 评测配置 | [评测配置](evaluation-config.md) | `projects/{projectId}/evaluation` | 创建、解析、重新解析和批量替换评测配置，补全路由意图 | [EvaluationConfig](evaluation-config.md#evaluationconfig评测配置对象)、[ExpectedSkill](evaluation-config.md#expectedskill期望-skill-对象)、[WeightedPoint](evaluation-config.md#weightedpoint加权评分点对象)、[ConfigImport](evaluation-config.md#configimport评测配置导入对象)、[ConfigCreate](evaluation-config.md#configcreate评测配置创建请求对象)、[ConfigDocumentUpload](evaluation-config.md#configdocumentupload评测配置文档上传对象)、[RoutingBackfill](evaluation-config.md#routingbackfill路由补全结果对象) |
| 质量监控 | [质量报告](quality-insights.md) | `projects/{projectId}/evaluation/quality` | 查询质量监控筛选项，读取 Agent 质量报告及执行明细 | [QualityOptions](quality-insights.md#qualityoptions质量监控筛选项对象)、[QualityDimension](quality-insights.md#qualitydimension质量维度对象)、[QualityMetric](quality-insights.md#qualitymetric质量指标对象)、[QualityProblem](quality-insights.md#qualityproblem质量问题对象)、[QualityReport](quality-insights.md#qualityreport质量报告对象)、[QualityTrendBucket](quality-insights.md#qualitytrendbucket质量趋势分桶对象)、[QualityExecution](quality-insights.md#qualityexecution质量执行记录对象)、[QualityExecutions](quality-insights.md#qualityexecutions质量执行明细对象) |
| 质量监控 | [版本分析](version-analysis.md) | `projects/{projectId}/observation/version-analysis` | 比较 Trace 的版本标签，查询版本下的 Trace 明细 | [VersionCompare](version-analysis.md#versioncompare版本对比结果对象)、[VersionTraces](version-analysis.md#versiontraces版本-trace-列表对象) |

## 端点一览

| 方法 | 路径（相对基础路径） | 说明 | 资源 |
| --- | --- | --- | --- |
| `GET` | `projects/{projectId}/evaluation/datasets` | [列出当前用户的评测集](datasets.md#列出当前用户的评测集) | [评测集管理](datasets.md) |
| `POST` | `projects/{projectId}/evaluation/datasets` | [创建理想输出、轨迹或可靠性评测集](datasets.md#创建理想输出轨迹或可靠性评测集) | [评测集管理](datasets.md) |
| `GET` | `projects/{projectId}/evaluation/datasets/{datasetId}` | [读取评测集详情](datasets.md#读取评测集详情) | [评测集管理](datasets.md) |
| `PATCH` | `projects/{projectId}/evaluation/datasets/{datasetId}` | [保存评测集的新版本](datasets.md#保存评测集的新版本) | [评测集管理](datasets.md) |
| `GET` | `projects/{projectId}/evaluation/datasets/{datasetId}/draft` | [读取数据集草稿](datasets.md#读取数据集草稿) | [评测集管理](datasets.md) |
| `PUT` | `projects/{projectId}/evaluation/datasets/{datasetId}/draft` | [暂存数据集编辑](datasets.md#暂存数据集编辑) | [评测集管理](datasets.md) |
| `DELETE` | `projects/{projectId}/evaluation/datasets/{datasetId}/draft` | [放弃数据集草稿](datasets.md#放弃数据集草稿) | [评测集管理](datasets.md) |
| `POST` | `projects/{projectId}/evaluation/datasets/{datasetId}/draft/publish` | [发布草稿为新版本](datasets.md#发布草稿为新版本) | [评测集管理](datasets.md) |
| `GET` | `projects/{projectId}/evaluation/datasets/generation-options` | [查询可选的 Trace 平台和 Agent](dataset-generation.md#查询可选的-trace-平台和-agent) | [评测集生成与清理](dataset-generation.md) |
| `POST` | `projects/{projectId}/evaluation/datasets/trace-generation` | [从已有 Trace 生成评测集](dataset-generation.md#从已有-trace-生成评测集) | [评测集生成与清理](dataset-generation.md) |
| `GET` | `projects/{projectId}/evaluation/datasets/{datasetId}/generation` | [查询生成进度与筛选明细](dataset-generation.md#查询生成进度与筛选明细) | [评测集生成与清理](dataset-generation.md) |
| `DELETE` | `projects/{projectId}/evaluation/datasets/{datasetId}/generation` | [释放生成筛选明细](dataset-generation.md#释放生成筛选明细) | [评测集生成与清理](dataset-generation.md) |
| `POST` | `projects/{projectId}/evaluation/datasets/{datasetId}/generation/cancel` | [取消生成并清理未发布数据](dataset-generation.md#取消生成并清理未发布数据) | [评测集生成与清理](dataset-generation.md) |
| `DELETE` | `projects/{projectId}/evaluation/datasets/{datasetId}` | [删除有权限管理的评测集](dataset-generation.md#删除有权限管理的评测集) | [评测集生成与清理](dataset-generation.md) |
| `GET` | `projects/{projectId}/evaluation/datasets/deletions/{deletionId}` | [查询评测集清理进度](dataset-generation.md#查询评测集清理进度) | [评测集生成与清理](dataset-generation.md) |
| `POST` | `projects/{projectId}/evaluation/datasets/trace-drafts` | [从 Trace 形成用例草稿](dataset-generation.md#从-trace-形成用例草稿) | [评测集生成与清理](dataset-generation.md) |
| `POST` | `projects/{projectId}/evaluation/datasets/backflow` | [创建评测集或按版本追加 Trace 用例](dataset-generation.md#创建评测集或按版本追加-trace-用例) | [评测集生成与清理](dataset-generation.md) |
| `GET` | `projects/{projectId}/evaluation/benchmark/dataset-catalog` | [列出支持评测的数据集及导入状态](benchmark-datasets.md#列出支持评测的数据集及导入状态) | [Benchmark 题集目录](benchmark-datasets.md) |
| `POST` | `projects/{projectId}/evaluation/benchmark/dataset-catalog/{id}/import` | [将已配置题集加入导入队列](benchmark-datasets.md#将已配置题集加入导入队列) | [Benchmark 题集目录](benchmark-datasets.md) |
| `GET` | `projects/{projectId}/evaluation/experiments` | [读取当前调用人的实验](experiments.md#读取当前调用人的实验) | [实验管理](experiments.md) |
| `POST` | `projects/{projectId}/evaluation/experiments` | [保存实验和固定的数据版本](experiments.md#保存实验和固定的数据版本) | [实验管理](experiments.md) |
| `GET` | `projects/{projectId}/evaluation/experiments/{experimentId}` | [读取实验用例及评分管理信息](experiments.md#读取实验用例及评分管理信息) | [实验管理](experiments.md) |
| `PATCH` | `projects/{projectId}/evaluation/experiments/{experimentId}` | [重命名实验或停止自动跟踪](experiments.md#重命名实验或停止自动跟踪) | [实验管理](experiments.md) |
| `DELETE` | `projects/{projectId}/evaluation/experiments/{experimentId}` | [删除实验](experiments.md#删除实验) | [实验管理](experiments.md) |
| `POST` | `projects/{projectId}/evaluation/experiments/{experimentId}/copies` | [以相同配置发起独立实验运行](experiments.md#以相同配置发起独立实验运行) | [实验管理](experiments.md) |
| `PUT` | `projects/{projectId}/evaluation/experiments/{experimentId}/cancellation` | [取消草稿或运行中的实验](experiments.md#取消草稿或运行中的实验) | [实验管理](experiments.md) |
| `GET` | `projects/{projectId}/evaluation/experiments/cancellations` | [查询尚在等待退出确认或需要处理的实验删除](experiments.md#查询尚在等待退出确认或需要处理的实验删除) | [实验管理](experiments.md) |
| `POST` | `projects/{projectId}/evaluation/experiments/{experimentId}/runs` | [登记一次可恢复的实验运行](experiment-runs.md#登记一次可恢复的实验运行) | [实验运行](experiment-runs.md) |
| `GET` | `projects/{projectId}/evaluation/experiments/{experimentId}/report` | [查询运行状态及评分](experiment-runs.md#查询运行状态及评分) | [实验运行](experiment-runs.md) |
| `POST` | `projects/{projectId}/evaluation/experiments/{experimentId}/rescan` | [按实验配置补扫 Trace](experiment-runs.md#按实验配置补扫-trace) | [实验运行](experiment-runs.md) |
| `POST` | `projects/{projectId}/evaluation/experiments/{experimentId}/cases` | [从已有 Trace 追加用例](experiment-cases.md#从已有-trace-追加用例) | [实验用例](experiment-cases.md) |
| `DELETE` | `projects/{projectId}/evaluation/experiments/{experimentId}/cases/{caseId}` | [从实验中移除用例](experiment-cases.md#从实验中移除用例) | [实验用例](experiment-cases.md) |
| `POST` | `projects/{projectId}/evaluation/experiments/{experimentId}/cases/{caseId}/retry` | [按原配置重跑用例或重试失败评分](experiment-cases.md#按原配置重跑用例或重试失败评分) | [实验用例](experiment-cases.md) |
| `PATCH` | `projects/{projectId}/evaluation/experiments/{experimentId}/results/{resultId}` | [设置或撤销人工修正](experiment-results.md#设置或撤销人工修正) | [实验结果修正](experiment-results.md) |
| `POST` | `projects/{projectId}/evaluation/experiments/{experimentId}/results/{resultId}/retry` | [重跑指定结果的评估器](experiment-results.md#重跑指定结果的评估器) | [实验结果修正](experiment-results.md) |
| `GET` | `projects/{projectId}/evaluation/experiments/{experimentId}/comments` | [读取实验、用例或结果评论](experiment-comments.md#读取实验用例或结果评论) | [实验评论](experiment-comments.md) |
| `POST` | `projects/{projectId}/evaluation/experiments/{experimentId}/comments` | [发表指定范围评论](experiment-comments.md#发表指定范围评论) | [实验评论](experiment-comments.md) |
| `DELETE` | `projects/{projectId}/evaluation/experiments/{experimentId}/comments/{commentId}` | [删除本人评论](experiment-comments.md#删除本人评论) | [实验评论](experiment-comments.md) |
| `GET` | `projects/{projectId}/evaluation/execution-targets` | [查询可用的实验执行端](execution-targets.md#查询可用的实验执行端) | [实验执行端](execution-targets.md) |
| `GET` | `platform/execution-targets` | [按评测集版本列出执行目标](execution-targets.md#按评测集版本列出执行目标) | [实验执行端](execution-targets.md) |
| `POST` | `projects/{projectId}/evaluation/jobs` | [创建可独立运行的评分作业](jobs.md#创建可独立运行的评分作业) | [评分作业](jobs.md) |
| `GET` | `projects/{projectId}/evaluation/jobs` | [按 Trace 查询关联作业](jobs.md#按-trace-查询关联作业) | [评分作业](jobs.md) |
| `GET` | `projects/{projectId}/evaluation/jobs/{jobId}` | [读取评分作业进度](jobs.md#读取评分作业进度) | [评分作业](jobs.md) |
| `PUT` | `projects/{projectId}/evaluation/jobs/{jobId}/cancellation` | [请求停止一个评分作业](jobs.md#请求停止一个评分作业) | [评分作业](jobs.md) |
| `GET` | `projects/{projectId}/evaluation/jobs/{jobId}/results` | [按 Case、评估器读取评分作业结果](jobs.md#按-case评估器读取评分作业结果) | [评分作业](jobs.md) |
| `POST` | `projects/{projectId}/evaluation/result-imports` | [导入外部算出的 Skill 分数](result-imports.md#导入外部算出的-skill-分数) | [外部评分导入](result-imports.md) |
| `GET` | `projects/{projectId}/evaluation/evaluators` | [查看已注册的评估器及其必需输入](evaluators.md#查看已注册的评估器及其必需输入) | [评估器管理](evaluators.md) |
| `GET` | `projects/{projectId}/evaluation/user-evaluators` | [读取当前项目的自定义评估器](evaluators.md#读取当前项目的自定义评估器) | [评估器管理](evaluators.md) |
| `PUT` | `projects/{projectId}/evaluation/user-evaluators` | [新增或移除自定义评估器](evaluators.md#新增或移除自定义评估器) | [评估器管理](evaluators.md) |
| `GET` | `projects/{projectId}/evaluation/user-evaluators/{evaluatorId}/versions` | [读取评估器当前版本、历史和内容](evaluators.md#读取评估器当前版本历史和内容) | [评估器管理](evaluators.md) |
| `POST` | `projects/{projectId}/evaluation/user-evaluators/{evaluatorId}/publications` | [按基准版本发布评估器](evaluators.md#按基准版本发布评估器) | [评估器管理](evaluators.md) |
| `POST` | `projects/{projectId}/evaluation/user-evaluators/skill-imports` | [暂存评估器 Skill 文件夹](evaluators.md#暂存评估器-skill-文件夹) | [评估器管理](evaluators.md) |
| `GET` | `projects/{projectId}/evaluation/user-evaluators/skill-imports/{importToken}/files` | [查看暂存 Skill 文件](evaluators.md#查看暂存-skill-文件) | [评估器管理](evaluators.md) |
| `GET` | `projects/{projectId}/evaluation/user-evaluators/{evaluatorId}/skills/{name}/files` | [查看固定版本的 Skill 文件](evaluators.md#查看固定版本的-skill-文件) | [评估器管理](evaluators.md) |
| `POST` | `projects/{projectId}/evaluation/experiments/environment-preparations` | [按本次选择或源实验检查并准备设备环境](environment-preparations.md#按本次选择或源实验检查并准备设备环境) | [评测环境准备](environment-preparations.md) |
| `GET` | `projects/{projectId}/evaluation/experiments/environment-preparations/{taskId}` | [查询当前项目的环境检查任务及需要处理的问题](environment-preparations.md#查询当前项目的环境检查任务及需要处理的问题) | [评测环境准备](environment-preparations.md) |
| `POST` | `projects/{projectId}/evaluation/skills/{name}/benchmark-generate` | [生成召回率和执行效果评测数据](benchmark-generation.md#生成召回率和执行效果评测数据) | [Benchmark 数据生成](benchmark-generation.md) |
| `GET` | `projects/{projectId}/evaluation/benchmark/reliability/catalog` | [读取可靠性评测扰动目录](reliability-catalog.md#读取可靠性评测扰动目录) | [可靠性评测目录](reliability-catalog.md) |
| `GET` | `platform/reliability/fault-modes` | [读取故障模式、子模式与所需参数](reliability-catalog.md#读取故障模式子模式与所需参数) | [可靠性评测目录](reliability-catalog.md) |
| `GET` | `projects/{projectId}/evaluation/benchmark/experiments/{experimentId}` | [查询 Benchmark 实验汇总和用例结果](benchmark-experiments.md#查询-benchmark-实验汇总和用例结果) | [Benchmark 实验结果](benchmark-experiments.md) |
| `POST` | `projects/{projectId}/evaluation/benchmark/runs/{runId}/progress` | [设备上报 Agent 执行阶段](benchmark-runs.md#设备上报-agent-执行阶段) | [Benchmark 执行上报](benchmark-runs.md) |
| `POST` | `projects/{projectId}/evaluation/benchmark/runs/{runId}/complete` | [设备提交执行终态并引用已上传的产物](benchmark-runs.md#设备提交执行终态并引用已上传的产物) | [Benchmark 执行上报](benchmark-runs.md) |
| `POST` | `projects/{projectId}/evaluation/benchmark/evaluations/{evaluationId}/progress` | [执行评测的服务上报评分阶段](benchmark-runs.md#执行评测的服务上报评分阶段) | [Benchmark 执行上报](benchmark-runs.md) |
| `POST` | `projects/{projectId}/evaluation/benchmark/evaluations/{evaluationId}/complete` | [执行评测的服务提交原始评分与证据](benchmark-runs.md#执行评测的服务提交原始评分与证据) | [Benchmark 执行上报](benchmark-runs.md) |
| `POST` | `projects/{projectId}/evaluation/benchmark/artifacts` | [设备上传执行提交物](benchmark-artifacts.md#设备上传执行提交物) | [Benchmark 产物](benchmark-artifacts.md) |
| `POST` | `projects/{projectId}/evaluation/benchmark/evaluations/{evaluationId}/artifacts` | [执行评测的服务上传评分证据](benchmark-artifacts.md#执行评测的服务上传评分证据) | [Benchmark 产物](benchmark-artifacts.md) |
| `GET` | `projects/{projectId}/evaluation/benchmark/artifacts/{artifactId}/content` | [读取执行提交物或已领取的题包](benchmark-artifacts.md#读取执行提交物或已领取的题包) | [Benchmark 产物](benchmark-artifacts.md) |
| `GET` | `projects/{projectId}/evaluation/benchmark/evaluations/{evaluationId}/artifacts/{artifactId}/content` | [用户查看指定评测运行的评分证据](benchmark-artifacts.md#用户查看指定评测运行的评分证据) | [Benchmark 产物](benchmark-artifacts.md) |
| `GET` | `projects/{projectId}/evaluation/benchmark/evaluations/{evaluationId}/submissions/{artifactId}/content` | [评分端下载本次运行提交物](benchmark-artifacts.md#评分端下载本次运行提交物) | [Benchmark 产物](benchmark-artifacts.md) |
| `GET` | `projects/{projectId}/evaluation/evaluations/{evaluationId}` | [读取评测记录关联的 Skill 版本](evaluation-records.md#读取评测记录关联的-skill-版本) | [评测记录](evaluation-records.md) |
| `GET` | `projects/{projectId}/evaluation/agent-versions` | [读取 Agent 评测版本记录](agent-evaluation-versions.md#读取-agent-评测版本记录) | [Agent 评测版本](agent-evaluation-versions.md) |
| `POST` | `projects/{projectId}/evaluation/agent-versions` | [登记外部 Agent 的新评测版本](agent-evaluation-versions.md#登记外部-agent-的新评测版本) | [Agent 评测版本](agent-evaluation-versions.md) |
| `GET` | `projects/{projectId}/evaluation/skills/{name}/versions/{version}/evaluation-summary` | [查询指定 Skill 版本的静态评测摘要](skill-static-evaluation.md#查询指定-skill-版本的静态评测摘要) | [Skill 静态评测](skill-static-evaluation.md) |
| `POST` | `projects/{projectId}/evaluation/skills/{name}/versions/{version}/evaluate` | [执行指定 Skill 版本的静态评测](skill-static-evaluation.md#执行指定-skill-版本的静态评测) | [Skill 静态评测](skill-static-evaluation.md) |
| `GET` | `projects/{projectId}/evaluation/skill-workbench/skills/{name}/versions/{version}/evaluations` | [查看 Skill 静态评测与质量门禁](skill-static-evaluation.md#查看-skill-静态评测与质量门禁) | [Skill 静态评测](skill-static-evaluation.md) |
| `POST` | `projects/{projectId}/evaluation/skill-workbench/skills/{name}/versions/{version}/evaluations` | [启动或重新运行 Skill 静态评测](skill-static-evaluation.md#启动或重新运行-skill-静态评测) | [Skill 静态评测](skill-static-evaluation.md) |
| `GET` | `projects/{projectId}/optimization/skill-opt/sessions/{repairId}` | [查看升级时终止的静态修复任务](skill-workbench.md#查看升级时终止的静态修复任务) | [Skill 评测工作台](skill-workbench.md) |
| `GET` | `projects/{projectId}/evaluation/skill-workbench/skills/{name}/experiments` | [列出正式 Skill 版本的实验及创建选项](skill-workbench.md#列出正式-skill-版本的实验及创建选项) | [Skill 评测工作台](skill-workbench.md) |
| `POST` | `projects/{projectId}/evaluation/skill-workbench/skills/{name}/experiments` | [为正式 Skill 版本创建实验](skill-workbench.md#为正式-skill-版本创建实验) | [Skill 评测工作台](skill-workbench.md) |
| `POST` | `projects/{projectId}/evaluation/skill-workbench/skills/{name}/trigger-datasets` | [生成并保存 Skill 触发分析评测集](skill-workbench.md#生成并保存-skill-触发分析评测集) | [Skill 评测工作台](skill-workbench.md) |
| `GET` | `projects/{projectId}/evaluation/skill-eval/trigger/{skillName}` | [查询触发评测集及历史版本](trigger-evaluation.md#查询触发评测集及历史版本) | [触发评测](trigger-evaluation.md) |
| `POST` | `projects/{projectId}/evaluation/skill-eval/trigger/{skillName}` | [创建或保存最新就绪的触发评测集](trigger-evaluation.md#创建或保存最新就绪的触发评测集) | [触发评测](trigger-evaluation.md) |
| `DELETE` | `projects/{projectId}/evaluation/skill-eval/trigger/{skillName}` | [删除该 Skill 下的所有触发评测集版本](trigger-evaluation.md#删除该-skill-下的所有触发评测集版本) | [触发评测](trigger-evaluation.md) |
| `GET` | `projects/{projectId}/evaluation/skill-eval/trigger/{skillName}/runs` | [按 Skill 版本查询触发评测历史](trigger-evaluation.md#按-skill-版本查询触发评测历史) | [触发评测](trigger-evaluation.md) |
| `POST` | `projects/{projectId}/evaluation/skill-eval/trigger/{skillName}/run` | [启动触发评测](trigger-evaluation.md#启动触发评测) | [触发评测](trigger-evaluation.md) |
| `POST` | `projects/{projectId}/evaluation/skill-eval/trigger/{skillName}/draft` | [起草触发评测集新版本](trigger-evaluation.md#起草触发评测集新版本) | [触发评测](trigger-evaluation.md) |
| `POST` | `projects/{projectId}/evaluation/skill-eval/trigger/{skillName}/upload` | [导入用例为触发评测集新版本](trigger-evaluation.md#导入用例为触发评测集新版本) | [触发评测](trigger-evaluation.md) |
| `POST` | `projects/{projectId}/evaluation/skill-eval/trigger/{skillName}/run/{runId}/cancel` | [终止指定触发评测运行](trigger-evaluation.md#终止指定触发评测运行) | [触发评测](trigger-evaluation.md) |
| `GET` | `projects/{projectId}/diagnosis/debug-tasks` | [查询批量或灰度 A/B 评测任务](grayscale-tasks.md#查询批量或灰度-ab-评测任务) | [A/B 评测任务](grayscale-tasks.md) |
| `GET` | `projects/{projectId}/diagnosis/grayscale-tasks/{taskId}` | [查询指定 A/B 任务及用例结果](grayscale-tasks.md#查询指定-ab-任务及用例结果) | [A/B 评测任务](grayscale-tasks.md) |
| `PATCH` | `projects/{projectId}/diagnosis/grayscale-tasks/{taskId}` | [保存 A/B 任务名称及说明](grayscale-tasks.md#保存-ab-任务名称及说明) | [A/B 评测任务](grayscale-tasks.md) |
| `POST` | `projects/{projectId}/diagnosis/grayscale-tasks/{taskId}` | [启动、评分、终止或重试 A/B 任务](grayscale-tasks.md#启动评分终止或重试-ab-任务) | [A/B 评测任务](grayscale-tasks.md) |
| `POST` | `projects/{projectId}/diagnosis/grayscale-tasks` | [创建 A/B 任务](grayscale-tasks.md#创建-ab-任务) | [A/B 评测任务](grayscale-tasks.md) |
| `POST` | `projects/{projectId}/diagnosis/batch-tasks` | [创建批量评测任务](batch-tasks.md#创建批量评测任务) | [批量评测任务](batch-tasks.md) |
| `GET` | `projects/{projectId}/diagnosis/batch-tasks/{taskId}` | [读取批次与逐用例状态](batch-tasks.md#读取批次与逐用例状态) | [批量评测任务](batch-tasks.md) |
| `PATCH` | `projects/{projectId}/diagnosis/batch-tasks/{taskId}` | [更新批次名称](batch-tasks.md#更新批次名称) | [批量评测任务](batch-tasks.md) |
| `POST` | `projects/{projectId}/diagnosis/batch-tasks/{taskId}` | [提交评测、终止或重试](batch-tasks.md#提交评测终止或重试) | [批量评测任务](batch-tasks.md) |
| `GET` | `projects/{projectId}/evaluation/trajectory/runs` | [读取独立轨迹批次](trajectory-runs.md#读取独立轨迹批次) | [独立轨迹评测](trajectory-runs.md) |
| `DELETE` | `projects/{projectId}/evaluation/trajectory/runs` | [删除独立轨迹批次](trajectory-runs.md#删除独立轨迹批次) | [独立轨迹评测](trajectory-runs.md) |
| `GET` | `projects/{projectId}/evaluation/trajectory/results` | [读取独立轨迹评分结果](trajectory-runs.md#读取独立轨迹评分结果) | [独立轨迹评测](trajectory-runs.md) |
| `DELETE` | `projects/{projectId}/evaluation/trajectory/results` | [移除独立轨迹评分结果](trajectory-runs.md#移除独立轨迹评分结果) | [独立轨迹评测](trajectory-runs.md) |
| `POST` | `projects/{projectId}/evaluation/trajectory/run` | [新建或追加独立轨迹评测](trajectory-runs.md#新建或追加独立轨迹评测) | [独立轨迹评测](trajectory-runs.md) |
| `PATCH` | `projects/{projectId}/evaluation/trajectory/run` | [设置独立批次自动观测](trajectory-runs.md#设置独立批次自动观测) | [独立轨迹评测](trajectory-runs.md) |
| `POST` | `projects/{projectId}/evaluation/terminate-all` | [终止当前操作者运行中的评测](trajectory-runs.md#终止当前操作者运行中的评测) | [独立轨迹评测](trajectory-runs.md) |
| `GET` | `projects/{projectId}/evaluation/trajectory/results/{id}` | [读取独立轨迹评分明细](trajectory-runs.md#读取独立轨迹评分明细) | [独立轨迹评测](trajectory-runs.md) |
| `GET` | `projects/{projectId}/evaluation/experiments/eval-runs` | [读取实验轨迹批次](experiment-trajectories.md#读取实验轨迹批次) | [实验轨迹评分](experiment-trajectories.md) |
| `GET` | `projects/{projectId}/evaluation/experiments/eval-results` | [读取实验轨迹结果](experiment-trajectories.md#读取实验轨迹结果) | [实验轨迹评分](experiment-trajectories.md) |
| `POST` | `projects/{projectId}/evaluation/experiments/eval-traces` | [新建实验或追加已执行 Trace 评分](experiment-trajectories.md#新建实验或追加已执行-trace-评分) | [实验轨迹评分](experiment-trajectories.md) |
| `GET` | `projects/{projectId}/evaluation/config` | [列出评测配置](evaluation-config.md#列出评测配置) | [评测配置](evaluation-config.md) |
| `POST` | `projects/{projectId}/evaluation/config` | [批量替换评测配置](evaluation-config.md#批量替换评测配置) | [评测配置](evaluation-config.md) |
| `POST` | `projects/{projectId}/evaluation/config/create` | [创建并解析评测配置](evaluation-config.md#创建并解析评测配置) | [评测配置](evaluation-config.md) |
| `POST` | `projects/{projectId}/evaluation/config/reparse` | [重新解析已有配置](evaluation-config.md#重新解析已有配置) | [评测配置](evaluation-config.md) |
| `POST` | `projects/{projectId}/evaluation/config/backfill-routing` | [补全路由意图和锚点](evaluation-config.md#补全路由意图和锚点) | [评测配置](evaluation-config.md) |
| `GET` | `projects/{projectId}/evaluation/configs/{configId}/status` | [读取配置详情和解析进度](evaluation-config.md#读取配置详情和解析进度) | [评测配置](evaluation-config.md) |
| `GET` | `projects/{projectId}/evaluation/quality/agents` | [查询质量监控筛选项](quality-insights.md#查询质量监控筛选项) | [质量报告](quality-insights.md) |
| `GET` | `projects/{projectId}/evaluation/quality/report` | [读取选定 Agent 的质量报告](quality-insights.md#读取选定-agent-的质量报告) | [质量报告](quality-insights.md) |
| `GET` | `projects/{projectId}/evaluation/quality/executions` | [读取质量报告的执行明细](quality-insights.md#读取质量报告的执行明细) | [质量报告](quality-insights.md) |
| `GET` | `projects/{projectId}/observation/version-analysis/compare` | [比较 Trace 版本标签](version-analysis.md#比较-trace-版本标签) | [版本分析](version-analysis.md) |
| `GET` | `projects/{projectId}/observation/version-analysis/tags/{tagId}/traces` | [查询版本下的 Trace 明细](version-analysis.md#查询版本下的-trace-明细) | [版本分析](version-analysis.md) |

## 参考

- [评测 API 通用对象](common.md)：下列对象被多个端点引用，统一在这里说明。各资源页遇到这些对象时链接到这里。
- [REST API 通用约定](../conventions.md)：认证、请求体、幂等键、分页、错误体，以及 HTTP 状态码与错误分类的对应关系
