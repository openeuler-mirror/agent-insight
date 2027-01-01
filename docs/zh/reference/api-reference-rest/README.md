# REST 接口参考

各模块的 REST 接口按资源分页：每页先说明对象的属性，再逐个说明端点的参数、返回值和调用示例；每个模块有一个概览页，列出该模块的资源和全部端点。内容整理自 `apps/server/rest-interfaces/` 下的 OpenAPI 契约，与契约不一致时以契约为准。

调用接口前应阅读 [REST API 通用约定](conventions.md)，其中说明认证、基础路径、请求体、幂等键、分页、错误体，以及 HTTP 状态码与错误分类的对应关系。模块登记的错误码汇总在该模块的错误码总表，端点章节不再重复。

| 模块 | 说明 | 资源数 | 端点数 | 错误码 |
| --- | --- | --- | --- | --- |
| [诊断 API](diagnosis/README.md) | 对 Agent 的执行运行分析器，产出带证据引用的诊断报告 | 10 | 25 | [错误码总表](diagnosis/error-codes.md) |
| [评测 API](evaluation/README.md) | 管理 Benchmark、评测集、评估器、实验和各类评测任务，读取评测结果与质量分析 | 30 | 119 | — |
| [基础能力 API](foundation/README.md) | 提供平台基础能力，包括模型配置、文档解析、制品上传、设备与客户端管理、可靠性测试、快速开始引导和用量统计 | 14 | 50 | — |
| [观测 API](observation/README.md) | 采集与查询 Trace、执行记录、标签、协作和诊断历史，并提供 OTLP 与 Langfuse 兼容接入 | 16 | 50 | — |
| [优化 API](optimization/README.md) | 管理 Skill 目录与版本，创建、复测和发布优化候选，并以对话方式生成 Skill | 9 | 42 | — |
| [身份与访问 API](project-auth/README.md) | 本地账号、组织登录和 IDaaS 登录的会话管理，本地账号与密码设置，以及项目身份、权限检查和成员查询 | 5 | 18 | — |

## 诊断 API

| 资源 | 用途 |
| --- | --- |
| [诊断任务](diagnosis/runs.md) | 创建、查询、续接、停止和删除诊断任务，读取任务制品 |
| [诊断候选执行](diagnosis/executions.md) | 按条件列出可作为诊断输入的执行 |
| [用例诊断](diagnosis/case-diagnosis.md) | 预览并确认对某次评分的诊断 |
| [Agent 调试诊断](diagnosis/trace-diagnosis.md) | 对执行做 Agent 调试诊断，读取或删除诊断报告 |
| [Skills 步骤核验](diagnosis/skills-analysis.md) | 核对执行的步骤是否符合 Skill 约定的流程 |
| [流程对齐](diagnosis/analyze-match.md) | 比较 Skill 记录的流程与实际执行的吻合程度 |
| [诊断对话](diagnosis/streams.md) | 以 SSE 对一次执行持续问答 |
| [调试执行](diagnosis/execute.md) | 提交一次调试执行并读取它的状态 |
| [调试记录](diagnosis/history.md) | 保存、列出和删除调试记录 |
| [Skill 评测诊断](diagnosis/skill-library-analysis.md) | 按 Skill 评测结果生成诊断 |

## 评测 API

| 分组 | 资源 | 用途 |
| --- | --- | --- |
| 评测集 | [评测集管理](evaluation/datasets.md) | 创建、编辑、发布、查看和暂存评测集 |
| 评测集 | [评测集生成与清理](evaluation/dataset-generation.md) | 从 Trace 生成评测集和用例草稿，回流用例，删除评测集并查询清理进度 |
| 评测集 | [Benchmark 题集目录](evaluation/benchmark-datasets.md) | 列出支持评测的数据集及其导入状态，并把已配置的题集加入导入队列 |
| 实验 | [实验管理](evaluation/experiments.md) | 创建、查看、重命名、复制和删除实验，处理实验取消 |
| 实验 | [实验运行](evaluation/experiment-runs.md) | 登记实验运行，补扫 Trace，读取运行状态和评分 |
| 实验 | [实验用例](evaluation/experiment-cases.md) | 从 Trace 追加或移除实验用例，并重跑用例 |
| 实验 | [实验结果修正](evaluation/experiment-results.md) | 设置或撤销人工修正，并重跑指定结果的评估器 |
| 实验 | [实验评论](evaluation/experiment-comments.md) | 读取、发表和删除实验、用例或结果的评论 |
| 实验 | [实验执行端](evaluation/execution-targets.md) | 查询可用的实验执行端，以及指定评测集版本可用的设备、Agent、模型和参数模板 |
| 评分作业 | [评分作业](evaluation/jobs.md) | 创建、查询和停止可独立运行的评分作业，并读取评分结果 |
| 评分作业 | [外部评分导入](evaluation/result-imports.md) | 导入外部计算得到的 Skill 分数 |
| 评估器 | [评估器管理](evaluation/evaluators.md) | 查看已注册的评估器，新增、发布和维护自定义评估器及其 Skill 文件 |
| Benchmark 评测 | [评测环境准备](evaluation/environment-preparations.md) | 检查并准备实验的设备环境，查询环境检查任务 |
| Benchmark 评测 | [Benchmark 数据生成](evaluation/benchmark-generation.md) | 为指定 Skill 版本生成召回率和执行效果评测数据 |
| Benchmark 评测 | [可靠性评测目录](evaluation/reliability-catalog.md) | 读取 Harbor 可靠性评测的扰动目录，以及故障模式和所需参数 |
| Benchmark 评测 | [Benchmark 实验结果](evaluation/benchmark-experiments.md) | 查询 Benchmark 实验汇总和用例结果 |
| Benchmark 评测 | [Benchmark 执行上报](evaluation/benchmark-runs.md) | 由设备和评测服务上报执行进度并提交终态 |
| Benchmark 评测 | [Benchmark 产物](evaluation/benchmark-artifacts.md) | 上传并读取执行提交物和评分证据 |
| Benchmark 评测 | [评测记录](evaluation/evaluation-records.md) | 读取评测记录关联的 Skill 版本 |
| Skill 评测 | [Agent 评测版本](evaluation/agent-evaluation-versions.md) | 读取和登记外部 Agent 的评测版本 |
| Skill 评测 | [Skill 静态评测](evaluation/skill-static-evaluation.md) | 执行指定 Skill 版本的静态评测，读取评测摘要和质量门禁 |
| Skill 评测 | [Skill 评测工作台](evaluation/skill-workbench.md) | 为正式 Skill 版本创建实验，生成触发分析评测集，查看静态修复记录 |
| 触发评测 | [触发评测](evaluation/trigger-evaluation.md) | 维护 Skill 的触发评测集，启动、查询和终止触发评测运行 |
| 任务评测 | [A/B 评测任务](evaluation/grayscale-tasks.md) | 创建、查询、更新和操作批量或灰度 A/B 评测任务 |
| 任务评测 | [批量评测任务](evaluation/batch-tasks.md) | 创建批量评测任务，读取状态并提交评测、终止或重试 |
| 轨迹评测 | [独立轨迹评测](evaluation/trajectory-runs.md) | 新建、追加、查询和删除独立轨迹评测，读取评分结果，终止运行中的评测 |
| 轨迹评测 | [实验轨迹评分](evaluation/experiment-trajectories.md) | 读取实验的轨迹批次和结果，新建实验或追加 Trace 评分 |
| 评测配置 | [评测配置](evaluation/evaluation-config.md) | 创建、解析、重新解析和批量替换评测配置，补全路由意图 |
| 质量监控 | [质量报告](evaluation/quality-insights.md) | 查询质量监控筛选项，读取 Agent 质量报告及执行明细 |
| 质量监控 | [版本分析](evaluation/version-analysis.md) | 比较 Trace 的版本标签，查询版本下的 Trace 明细 |

## 基础能力 API

| 分组 | 资源 | 用途 |
| --- | --- | --- |
| Agent 运行时 | [Agent 交互回复与后台任务](foundation/agent-runtime.md) | 回复 Agent 的提问或授权请求，并查询后台任务状态 |
| 通用能力 | [文档解析](foundation/document-parsing.md) | 提取 PDF 或文本文件的正文 |
| 设备管理 | [客户端安装](foundation/client-install.md) | 下载客户端安装脚本和安装资产，生成一次性安装令牌 |
| 设备管理 | [设备注册与状态上报](foundation/device-registration.md) | 设备用安装令牌换取身份，上报心跳并确认配置加载结果 |
| 设备管理 | [设备命令与消息](foundation/device-commands.md) | 登记投递给设备的命令，建立命令 WebSocket，并查询消息状态 |
| 设备管理 | [客户端管理](foundation/client-management.md) | 查询客户端，维护平台级 RAS 配置覆盖并通知设备同步 |
| 设备管理 | [RAS 能力与集中配置](foundation/ras-capabilities.md) | 读取 RAS 能力目录，读取和保存账号的 RAS 集中配置 |
| 故障注入 | [受管测试任务](foundation/fault-injection-tasks.md) | 创建、查询、停止、删除和重跑受管可靠性测试任务 |
| 故障注入 | [故障目录与运行环境](foundation/fault-injection-catalog.md) | 读取故障目录、在线 Worker 的 Agent 和模型、运行证据，并下载 Worker 安装脚本 |
| 模型配置 | [模型配置](foundation/model-config.md) | 查询、注册、编辑和移除模型，设置默认模型与联网搜索，并测试连接 |
| 模型配置 | [模型单价](foundation/model-pricing.md) | 读取模型单价，由管理员批量替换自定义单价 |
| 快速开始 | [个人引导](foundation/quickstart-guide.md) | 读取和更新当前用户的引导进度 |
| 制品存储 | [产物上传](foundation/artifact-upload.md) | 上传已获授权的业务产物 |
| 用量统计 | [平台用量统计](foundation/usage-admin.md) | 读取平台用量统计，并记录客户端的操作事件 |

## 观测 API

| 分组 | 资源 | 用途 |
| --- | --- | --- |
| Trace 数据 | [Trace 查询](observation/traces.md) | 按条件列出 Trace，读取详情、Span 快照和协作关系 |
| Trace 数据 | [Trace 导入与快照](observation/trace-imports.md) | 接收 Trace 数据，按回执查询导入结果，并保存 Trace 版本快照 |
| Trace 数据 | [数据就绪检查](observation/ready.md) | 检查平台的数据依赖是否就绪 |
| 标签 | [执行标签绑定](observation/execution-tags.md) | 读取、绑定、替换和解绑执行的标签 |
| 标签 | [标签管理](observation/trace-tags.md) | 列出、新建、更新和删除项目的标签 |
| Agent 与协作 | [Agent 总览](observation/agents.md) | 查询 Agent 总览，删除用户 Agent 及其关联 Trace |
| Agent 与协作 | [项目指标看板](observation/fleet-metrics.md) | 查询项目级指标趋势、分布、可靠性和单个 Agent 的运行指标 |
| Agent 与协作 | [多 Agent 协作](observation/collaborations.md) | 列出协作，查询协作成员和关系，并重新关联协作事件与 Trace |
| 执行记录 | [执行会话与可靠性](observation/execution-evidence.md) | 查询执行的会话、线程关系和可靠性事件时间线 |
| 执行记录 | [运行记录](observation/observation-records.md) | 读取和删除运行记录，修改业务标注，并读取工作台与任务统计 |
| 执行记录 | [诊断会话](observation/diagnosis-sessions.md) | 创建或读取指定执行已保存的诊断会话 |
| 数据接入 | [OTLP 数据接收](observation/otlp-ingestion.md) | 通过 OTLP/HTTP 接收 Trace、日志和指标 |
| 数据接入 | [Langfuse 兼容接入](observation/langfuse-otlp.md) | 受理 Langfuse SDK 上报的项目 Trace |
| 数据接入 | [协作事件与交互记录上报](observation/collaboration-ingestion.md) | 上报协作事件，绑定协作会话，并归档框架交互记录 |
| 数据接入 | [可靠性事件上报](observation/reliability-events.md) | 上报、查询和删除可靠性事件及运行记录 |
| 数据接入 | [Skill 版本同步](observation/skill-sync.md) | 读取客户端可用的 Skill 版本清单，并把指定版本同步到受管 OpenCode 工作区 |

## 优化 API

| 资源 | 用途 |
| --- | --- |
| [Skill 目录](optimization/skills.md) | 搜索和读取 Skill、版本文件、版本使用统计与运行记录 |
| [Skill 管理](optimization/skill-management.md) | 上传、删除 Skill 和版本，激活版本并更新启用标记 |
| [版本操作](optimization/skill-versions.md) | 登记版本的外部验证结果，下载版本，解析版本流程 |
| [发布与企业同步](optimization/skill-publishing.md) | 把生成会话中的 Skill 发布为版本，同步企业 Skill 库 |
| [优化候选](optimization/candidates.md) | 基于诊断报告创建优化候选并提交复测 |
| [优化记录](optimization/optimization-records.md) | 按 Skill 版本读取优化记录，并对候选执行确认、复测、发布或放弃 |
| [生成会话](optimization/skill-sessions.md) | 创建和管理 Skill 生成会话，以事件流对话生成 Skill 文件 |
| [生成附件](optimization/generator-attachments.md) | 上传、列出和删除生成会话的参考资料 |
| [工作区文件](optimization/generator-files.md) | 浏览、读取、保存和下载生成会话的工作区文件 |

## 身份与访问 API

| 资源 | 用途 |
| --- | --- |
| [登录方式与会话](project-auth/session.md) | 查询部署启用的登录方式，查询或延长账号会话的有效期 |
| [账号登录](project-auth/login.md) | 本地账号登录、组织登录和 IDaaS 登录，建立平台会话 |
| [本地账号管理](project-auth/accounts.md) | 平台管理员列出、创建、批量创建和停用本地账号，重置账号密码 |
| [密码设置](project-auth/password.md) | 当前账号修改密码或完成首次密码设置 |
| [项目身份与访问](project-auth/access.md) | 查询凭据对应的项目身份，检查项目权限，列出项目成员 |
