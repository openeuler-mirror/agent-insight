# master 界面逐项对照与验收计划

**目标**

逐项确认旧版页面在新版的入口、页面元素和交互结果。换用新版 REST 后，用户仍应能完成原来的操作，并看到相同含义的数据、状态和反馈。无法复原的差异要写明原因、影响和结论。

**对照基线**

旧版为本地 `upstream/master` 的 `3aedcc9ad23453e53fb43d6d1b96f902528199c6`。新版为 `refactor/frontend-backend-separation` 的 `f00e87be35462cccb37a45f256e588554f56a819` 加 2026-12-01 对照时的工作树改动。复验时记录两端实际代码版本和工作树状态。历史 [REST 接口评审总表](目标REST接口总表与存量行为覆盖.md) 用于查旧接口的迁移关系，界面覆盖以本清单的固定基线为准。

**覆盖范围**

旧版共 58 个 `page.tsx`，其中 1 个位于 Next.js 私有目录，实际可路由 57 个。48 个旧路由仍有同名页面，其中 7 个仅按直达兼容或预告页核对。另有 9 个旧路由已明确下线。新版共有 56 个 `page.tsx`，其中 8 个为新版独立路由，分别回填到原页面的功能项或标明为新版独立入口。`/callback` 是协议回调，另行核对。侧栏、顶栏、个人菜单、页签、弹窗、抽屉和权限状态另有验收项。

## 状态和记录口径

| 状态 | 使用条件 |
| --- | --- |
| 待双版 | 已定位新版入口和组件。当前仍需用同类样本逐项对照原版和新版。 |
| 已知差异 | 已通过源码或浏览器查到具体差异。记录中应区分发现方式和复验结果。 |
| 拆分待验 | 路由或交互容器调整。需验证原入口到新版目标的参数、返回行为、权限和用户操作是否等价。 |
| 兼容自查 | 仅直达、预告或兼容跳转。验证可达性和原有提示或最终目标。发现真实产品入口时移回常规验收。 |
| 退出范围 | 已有下线决定，或源码处于私有目录且原页面无可达视图。核对入口和合理的旧链接行为。 |
| 已确认一致 / 已批准差异 | 由验收人根据双版证据确认，并写明样本、版本、日期。批准差异还要写明产品决定或无法满足的约束。 |

下表的旧路由对应 `upstream/master:src/app/(main)/<路由>/page.tsx`。`/`、`/login`、`/skill-detail` 位于路由组外。新版路由对应 `apps/web/src/app/<路由>/page.tsx`。每行另给出核心组件路径。REST 列指向新契约，联调时沿页面 API 客户端、Controller 和 Core 方法核对业务语义。预告页检查固定文案和导航。登录、评测或接入依赖环境时单独记录开关、权限和前置条件。

## 第一批 · 观测与版本

| 编号 | 旧路由 | 新版路由及组件 | 页面元素 | 交互与结果 | REST | 初始状态 |
| --- | --- | --- | --- | --- | --- | --- |
| M01 | `/dashboard` | `/dashboard` [FleetTrends](../../../apps/web/src/components/observation/FleetTrends.tsx)、[FleetDrilldown](../../../apps/web/src/components/observation/FleetDrilldown.tsx) | 窗口按钮、走势/可靠性/性能/模型/工具/Agent/编排七页签、指标卡、图形、告警标记 | 切换窗口与页签，过滤 RAS，图形悬浮、选择与下钻，单 Agent 面板与 Trace 跳转，空窗和无权状态 | [O1]、[D2] | 待双版 |
| M02 | `/agents` | `/agents` [AgentOverview](../../../apps/web/src/components/observation/AgentOverview.tsx)、[AgentEvaluationVersions](../../../apps/web/src/components/observation/AgentEvaluationVersions.tsx) | 筛选五项、默认值、条件标签、结果计数，卡片图标/标签/状态/版本及框架/所属主 Agent/指标/操作 | 按平台、时间、主子类型、归属和排序筛选，精准时间、清除，Trace 与诊断下钻，评测版本预览和登记，删 Agent 的授权与确认 | [O2]、[E6] | 已知差异 A01 |
| M03 | `/trace` | `/trace` [TraceSearch](../../../apps/web/src/components/observation/TraceSearch.tsx)、[TraceFilterBar](../../../apps/web/src/components/observation/TraceFilterBar.tsx)、[TraceListTable](../../../apps/web/src/components/observation/TraceListTable.tsx)、[TraceLegacyLink](../../../apps/web/src/components/observation/TraceLegacyLink.tsx)。同页旧详情迁至 N01 | 统计卡、搜索及字段菜单、左侧过滤器、快捷筛选、列设置、每行三个操作、页底分页、导入和回流入口 | 搜索输入/输出/Trace ID，条件合并、清除及回跳恢复，排序、跨页选择、标签、导入、回流，分别验证详情/分析/评测目标和未评测分支 | [O1]、[O3]、[E1]、[E5]、[D1] | 已知差异 A02、A03，详情拆分待验 |
| M04 | `/observe/collaborations` | `/observe/collaborations` [CollaborationExplorer](../../../apps/web/src/components/observation/CollaborationExplorer.tsx)、[CollaborationGraph](../../../apps/web/src/components/observation/CollaborationGraph.tsx) | Trace 页入口、会话/来源信息、关系图、空态和重关联入口 | 选择会话、展开实体关系、浏览证据、跳转协作详情。验证有或无历史 Goal Plus 派生关系时的状态 | [O4] | 待双版 |
| M05 | `/observe/collaborations/[collaborationId]` | `/observe/collaborations/[collaborationId]` [CollaborationExplorer](../../../apps/web/src/components/observation/CollaborationExplorer.tsx) | 图节点、边、关系明细、证据和返回入口 | 按协作 ID 直达、定位关联 Trace 和执行、证据前后跳转、无权限或证据缺失、重关联结果读回 | [O4]、[O1] | 待双版 |
| M06 | `/version-analysis` | `/version-analysis` [VersionAnalysis](../../../apps/web/src/components/evaluation/VersionAnalysis.tsx)、[VersionWorkspaceTabs](../../../apps/web/src/components/observation/VersionWorkspaceTabs.tsx) | 分析/管理入口、Trace 标签与实验资产来源页签、Agent 与标签选择器、对照卡片、差异图表、明细及导出 | 切换 A/B 标签、同名或空标签边界、查看关联 Trace、切换来源及导出实际数据。实验资产按单一变量分组、看评分覆盖率并回到原实验 | [O1]、[O3] | 待双版 |
| M07 | `/version-management` | `/version-management` [VersionManagement](../../../apps/web/src/components/observation/VersionManagement.tsx) | 版本标签、业务标签、分组、表格、增删改弹窗和分析入口 | 创建/改名/着色/删除、重复名与已关联数据、分析跳转及权限，切回后刷新 | [O3] | 待双版 |

## 第二批 · 实验、评测集与评估器

| 编号 | 旧路由 | 新版路由及组件 | 页面元素 | 交互与结果 | REST | 初始状态 |
| --- | --- | --- | --- | --- | --- | --- |
| M08 | `/experiments` | `/experiments` [ExperimentWorkspace](../../../apps/web/src/components/evaluation/ExperimentWorkspace.tsx)、[ExperimentList](../../../apps/web/src/components/evaluation/ExperimentList.tsx) | 普通和 Benchmark 列表、表头、状态、分数、停止待确认、页底分页、新建入口 | 搜索筛选、分页与返回，打开报告、同配置重跑，进行中取消和待确认，确认删除与错误提示 | [E1]、[E2] | 待双版。页底分页已有新版实测 |
| M09 | `/experiments/new` | `/experiments/new` [ExperimentForm](../../../apps/web/src/components/evaluation/ExperimentForm.tsx)、[BenchmarkExperimentForm](../../../apps/web/src/components/evaluation/BenchmarkExperimentForm.tsx) | 四步导航、实验设计、Trace 来源、预期答案、评估器与执行。普通、监听、LLM 对比、Benchmark 逐支核对 | 回退和前进保留合法状态，已有 Trace 与 Span、生成用例、空初始监听、按模型自动配对、参考导入、评估器和设备选择，明确启动才落单 | [E1]、[E2]、[O1]、[E6] | 已知差异 A04。普通主链已有新版实测 |
| M10 | `/experiments/[id]` | `/experiments/[id]` [ExperimentWorkspace](../../../apps/web/src/components/evaluation/ExperimentWorkspace.tsx)、[ExperimentManagement](../../../apps/web/src/components/evaluation/ExperimentManagement.tsx)、[BenchmarkResultView](../../../apps/web/src/components/evaluation/BenchmarkResultView.tsx) | 运行状态、摘要、基线曲线、进度、评分分解、A/B 分组与配对、用例表、评论、Benchmark 产物区 | 改名、同配置、追加、补扫、停止跟踪和取消、重试、跳用例或下载产物，页面刷新与中断恢复 | [E1]、[E2] | 待双版 |
| M11 | `/experiments/[id]/cases/[caseId]` | 同路由 [ExperimentCaseDetail](../../../apps/web/src/components/evaluation/ExperimentCaseDetail.tsx)、[ExperimentCaseScoreCard](../../../apps/web/src/components/evaluation/ExperimentCaseScoreCard.tsx)、[ExperimentCaseDiagnosis](../../../apps/web/src/components/evaluation/ExperimentCaseDiagnosis.tsx) | 输入/实际/预期、逐轮数据、结果/轨迹评分卡、人工调整、评论、诊断历史、Trace/产物链接 | 单评估器重算、用例重跑、人工调分及撤销、评论、诊断预览与启动、返回原报告 | [E1]、[E2]、[D1] | 待双版 |
| M12 | `/dataset` | `/dataset` [DatasetCatalog](../../../apps/web/src/components/evaluation/DatasetCatalog.tsx)，新建和生成见 N02、N03 | 理想输出/轨迹/可靠性/Benchmark 类型筛选、列表、搜索、分页、创建和生成入口 | 类型标签只更新列表，检查分页重置、进入详情、独立创建和生成，区分普通与 Benchmark 数据集 | [E1]、[E2]、[E3] | 待双版。新版类型筛选已修复误跳转 |
| M13 | `/dataset/[id]` | 同路由 [DatasetItems](../../../apps/web/src/components/evaluation/DatasetItems.tsx)、[DatasetItemDialogs](../../../apps/web/src/components/evaluation/DatasetItemDialogs.tsx) | 详情、字段、版本/草稿、Case 表格及编辑弹窗、逐轮规则、目录、故障注入、Benchmark 信息 | 新增/编辑/批导入、草稿发布和放弃、版本检查、弹窗独立滚动，按版本发起实验，引用失效和重复导入 | [E1]、[E2]、[E3]、[D2] | 待双版。新版 Case 弹窗滚动已修复 |
| M14 | `/metrics` | `/metrics` [EvaluatorLibrary](../../../apps/web/src/components/evaluation/EvaluatorLibrary.tsx)、[EvaluatorCatalog](../../../apps/web/src/components/evaluation/EvaluatorCatalog.tsx)。`?taskId` [SingleExecutionMetrics](../../../apps/web/src/components/evaluation/SingleExecutionMetrics.tsx) | 预置/自定义/Benchmark 卡片、分类、列表页底、新建入口。单执行评分、重评和 Trace 信息 | 筛选、搜索、翻页、开始新建、看预置详情，单执行按正确 taskId 读回，评分与重评后刷新。评测配置另见 N04 | [E1]、[E2]、[E4]、[E5] | 待双版。新版分页、新建与 36 个预置有前轮实测 |
| M15 | `/metrics/evaluators/[id]` | 同路由 [EvaluatorDetail](../../../apps/web/src/components/evaluation/EvaluatorDetail.tsx)、[CustomEvaluatorWorkspace](../../../apps/web/src/components/evaluation/CustomEvaluatorWorkspace.tsx) | 预置说明、配置和字段，或自定义详情/版本/编辑弹窗、Skill 导入绑定 | 按 ID 和版本读回，创建、保存、发布和复制，权限、并发编辑冲突，撤销或删除 | [E1]、[E4] | 待双版 |
| M16 | `/evaluation/[id]` | 同路由 [EvaluationRedirect](../../../apps/web/src/components/evaluation/EvaluationRedirect.tsx) → `/skill-eval?view=static` | 跳转中、错误及登录重连反馈，静态评测落点 | 旧评测 ID 的 Skill/版本定位，有效、不存在、无权。验具体静态评测目标，不能以跳转成功代替结果核验 | [E5]、[E7] | 拆分待验 |
| M17 | `/quality` | `/quality` [QualityInsights](../../../apps/web/src/components/evaluation/QualityInsights.tsx) | Agent/时间/Skill 配置，原版总评、维度、问题、趋势、过程及执行六区 | 调整范围，同 Trace 数据核对分母和缺失处理，选时段进入执行表并下钻 Trace，查看低样本和空态 | [E5]、[O1] | 已知差异 A06。部署指南仍有直达操作，计入常规验收 |

## 第三批 · Skill 专项评测、管理与优化

| 编号 | 旧路由 | 新版路由及组件 | 页面元素 | 交互与结果 | REST | 初始状态 |
| --- | --- | --- | --- | --- | --- | --- |
| M18 | `/skill-eval` | `/skill-eval` [SkillEvaluation](../../../apps/web/src/components/evaluation/SkillEvaluation.tsx)、[SkillEvaluationTabs](../../../apps/web/src/components/evaluation/SkillEvaluationTabs.tsx)。`view=trace` → N06，`view=gray` → M19 | Skill 与版本选择、总览、静态合规、用例分析、A/B 入口、结果卡和失败状态 | 沿 Skill/版本下钻，静态启动、停止、历史、查看报告及修复。验证旧 `view`、`taskId`、`caseRunId` 深链 | [E5]、[E7]、[E8]、[S1] | 拆分待验。旧 `view=batch` 明确已从该页面移除 |
| M19 | `/skill-eval/grayscale` | 同路由 [GrayscaleEvaluation](../../../apps/web/src/components/evaluation/GrayscaleEvaluation.tsx) | 两侧版本或对照组、评测集、模型、运行历史、汇总、逐个 Case 对比 | 固定版本选择、创建/启动/停止/重试、不同步完成、独立重跑和 Trace/优化下钻 | [E7]、[E8] | 待双版 |
| M20 | `/skill-eval/trigger/[skillName]` | 同路由 [TriggerEvaluation](../../../apps/web/src/components/evaluation/TriggerEvaluation.tsx) | Skill/版本、触发评测集、案例编辑与导入、AI 草稿、运行和结果 | 修改/导入、目标触发和未触发判定、取消或重试、无有效设备或缺能力时提示 | [E7]、[E8] | 待双版 |
| M21 | `/skills` | `/skills` [SkillLibrary](../../../apps/web/src/components/skills/SkillLibrary.tsx)、[SkillWorkbench](../../../apps/web/src/components/skill-workbench/SkillWorkbench.tsx) | Skill 选择区、搜索/筛选/统计、目录卡片、上传弹窗、Skill 工作区页签 | 搜索和列表切换，创建/上传/企业同步入口，选择 Skill/版本或转工作台。工作台入口和馆藏模式分别比对 | [S1]、[S2] | 待双版 |
| M22 | `/skill-detail` | `/skill-detail` [SkillLibrary](../../../apps/web/src/components/skills/SkillLibrary.tsx)、[SkillVersionInspection](../../../apps/web/src/components/skills/SkillVersionInspection.tsx) | Skill 详情、版本切换、文件预览、旧版路由与执行诊断分区 | 校验 `name`、`version` 等直达参数，切版本，关联 Trace、执行历史、评测、优化、Benchmark 入口 | [S1]、[S3]、[E2] | 待双版。重点核对旧路由诊断区是否完整接入 |
| M23 | `/skill-workbench` | `/skill-workbench` [SkillWorkbench](../../../apps/web/src/components/skill-workbench/SkillWorkbench.tsx)，`/skills` 也可进入同类工作台 | 会话/人机对话区、文件区、详情/评测/实验/优化面板、绑定版本、发布与执行证据 | 创建和恢复会话、Agent 对话、附件和文件、绑定、评测/实验复用、草稿/发布、取消并回读日志或 Trace | [S2]、[S3]、[E8]、[D3] | 待双版 |
| M24 | `/skill-generator` | `/skill-generator` [SkillGenerator](../../../apps/web/src/components/optimization/SkillGenerator.tsx)、[附件](../../../apps/web/src/components/optimization/SkillGeneratorAttachments.tsx)、[文件](../../../apps/web/src/components/optimization/SkillGeneratorFiles.tsx) | 会话列表与聊天、模型/场景与联网选项、附件和文件预览编辑、发布按钮 | 发送、追问和授权提示、停止流、恢复、附件处理、下载、发布为 Skill。真实运行与测试配置分别登记 | [S3]、[S4]、[P4]、[D3] | 待双版 |
| M25 | `/skill-history` | `/skill-history` [SkillHistory](../../../apps/web/src/components/optimization/SkillHistory.tsx)、[SkillExecutionDrawer](../../../apps/web/src/components/optimization/SkillExecutionDrawer.tsx) | Skill/版本范围、历史执行列表、详情或回放抽屉 | 从旧 Skill 诊断链接带参数打开，校验筛选与跨页、打开指定执行、查看 Trace 并原位返回。源码存在旧深链，登记新版发链方 | [S1]、[S3]、[O1] | 待双版 |
| M26 | `/skill-opt` | `/skill-opt` [SkillOptimization](../../../apps/web/src/components/optimization/SkillOptimization.tsx) | 优化目录、Skill/版本选择、状态和问题统计、优化入口 | 由目录、评测或诊断跳转到对应版本，查历史和空态，检查名称编码及返回 | [S1]、[S5] | 待双版 |
| M27 | `/skill-opt/[name]/[version]` | 同路由 [SkillOptimization](../../../apps/web/src/components/optimization/SkillOptimization.tsx)、[SkillOptimizationSessions](../../../apps/web/src/components/optimization/SkillOptimizationSessions.tsx)、[SkillCandidateRecords](../../../apps/web/src/components/optimization/SkillCandidateRecords.tsx) | 文件、优化项、对话/思路、计划/草稿、候选状态、版本差异和验证反馈 | 建立会话、流式回复与停止、采纳计划、候选复测/放弃/发布、外部验证/激活、跳回诊断和基线版本 | [S1]、[S3]、[S5]、[D1] | 待双版 |
| M28 | `/config/skills` | `/config/skills` [SkillLibrary](../../../apps/web/src/components/skills/SkillLibrary.tsx)、[SkillLibraryActions](../../../apps/web/src/components/skills/SkillLibraryActions.tsx) | 管理列表、版本、上传、ZIP、企业同步和删除/激活确认 | 管理权限、过滤与批量上下文、上传/导入、历史版本、激活和删除的作用范围，失败可重试 | [S1] | 待双版 |

## 第四批 · 诊断

| 编号 | 旧路由 | 新版路由及组件 | 页面元素 | 交互与结果 | REST | 初始状态 |
| --- | --- | --- | --- | --- | --- | --- |
| M29 | `/fault` | `/fault` [FaultHistory](../../../apps/web/src/components/diagnosis/FaultHistory.tsx)、[FaultExecutionDetail](../../../apps/web/src/components/diagnosis/FaultExecutionDetail.tsx)。旧 `?runId=` → M30，新建/调试见 N07、N08 | 列表和过滤、可靠性和执行异常、执行详情、智能诊断对话、Trace/节点引用入口 | 解析 `executionId`、`taskId`、`agent` 与 `runId`，展开执行证据、引用节点追问、停止/重跑/读历史，回到原选中和筛选 | [D1]、[D2]、[D3]、[O1] | 拆分待验。链路「分析」进入执行目标已实测一次 |
| M30 | `/diagnosis-runs/[runId]` | 同路由 [DiagnosisRunView](../../../apps/web/src/components/diagnosis/DiagnosisRunView.tsx)、[DiagnosisOptimizationDraft](../../../apps/web/src/components/diagnosis/DiagnosisOptimizationDraft.tsx) | 运行摘要/进度、结论、证据、失败/停止及导向优化入口 | 直接打开报告、轮询和回读、取消/重试、关联 Trace/实验 Case、生成可追溯优化草稿、权限边界 | [D1]、[D3]、[S5] | 待双版 |

## 第五批 · 全站入口、账号与配置

| 编号 | 旧路由 | 新版路由及组件 | 页面元素 | 交互与结果 | REST | 初始状态 |
| --- | --- | --- | --- | --- | --- | --- |
| M31 | `/` | `/` [跳转](../../../apps/web/src/app/page.tsx) | 登录前后首屏、加载和守卫 | 打开首页到 `/trace`，会话未建立时进入登录，登录后有合法目标则回跳，检查刷新及无效会话 | [P1] | 兼容自查，属于正常入口 |
| M32 | `/login` | `/login` [SessionLogin](../../../apps/web/src/components/observation/SessionLogin.tsx) | 账号和密码、登录模式状态、错误、首次设置密码入口，条件部署的组织/IDaaS 或项目接入流程 | 用户要求的本地 HTTP 账号密码，检查密码错误、账号停用、会话/登出、安全回跳、首次设置；组织和 IDaaS 单独验证 X01 | [P1]、[P2] | 待双版。本地账号 HTTP 已在隔离预览用账号验证过 |
| M33 | `/quickstart` | `/quickstart` [QuickstartGuide](../../../apps/web/src/components/platform/QuickstartGuide.tsx) | 引导列表、步骤状态、安装和 Trace 等快捷入口 | 继续/完成/跳过/暂缓/停用/重置，账号维度保存，刷新进度和链接正确性 | [P3] | 待双版 |
| M34 | `/config/accounts` | 同路由 [AccountSettings](../../../apps/web/src/components/platform/AccountSettings.tsx)、[AccountProvisioning](../../../apps/web/src/components/platform/AccountProvisioning.tsx) | 独立账号管理页、列表、新建、批导入、重置和停用确认 | 管理员入口和普通用户拒绝，逐个或批量创建、重复数据、停用、密码重置、首次登录联动 | [P1]、[P2] | 待双版，独立账号管理员 |
| M35 | `/config/password` | 同路由 [AccountSettings](../../../apps/web/src/components/platform/AccountSettings.tsx)、[AccountSettingsShell](../../../apps/web/src/components/platform/AccountSettingsShell.tsx) | 个人菜单入口、旧/新密码、确认和校验提示 | 登录后修改与首次设置分支，错误旧密码、未达要求、提交结果、重新登录与回跳 | [P1]、[P2] | 待双版，独立账号 |
| M36 | `/modelconfig` | `/modelconfig` [跳转](../../../apps/web/src/app/modelconfig/page.tsx) → `/modelconfig/registry` | 旧链接落点、模型配置页签 | 从评估器的模型配置入口和直达地址进入注册页，返回时回原界面 | [P4] | 兼容自查。仍有界面入口 |
| M37 | `/modelconfig/registry` | 同路由 [ModelConfiguration](../../../apps/web/src/components/platform/ModelConfiguration.tsx)、[RegisteredModelEditor](../../../apps/web/src/components/platform/RegisteredModelEditor.tsx)、[ModelPricingEditor](../../../apps/web/src/components/platform/ModelPricingEditor.tsx) | 模型卡片、提供方、协议、连接测试、默认切换、单价与编辑弹窗 | 添加/测试/启用/保存/删除，空密钥、自定义请求头、失败信息与密钥遮挡，确认评测和运行时能使用所选模型 | [P4] | 待双版 |
| M38 | `/modelconfig/web-search` | 同路由 [WebSearchSettings](../../../apps/web/src/components/platform/WebSearchSettings.tsx) | 联网搜索配置、提供方、密钥和开关 | 配置、启停、异常提示、刷新读回，受权限限制，验证在实际调用入口可用 | [P4] | 待双版 |
| M39 | `/accessconfig/install` | 同路由 [ClientInstall](../../../apps/web/src/components/platform/ClientInstall.tsx)、[AccessConfigShell](../../../apps/web/src/components/platform/AccessConfigShell.tsx) | 框架选择、平台和安装方式、安装器与命令、一次性令牌、端点说明、客户端配置入口 | 选择框架和系统、复制命令或令牌、下载正确资产、过期/无资产状态、完成一次 OpenCode 上报并回到 Trace | [P5]、[O5] | 待双版。Goal Plus 安装变体退出范围 |
| M40 | `/accessconfig/client` | 同路由 [ClientInventory](../../../apps/web/src/components/platform/ClientInventory.tsx)、[ClientRasConfiguration](../../../apps/web/src/components/platform/ClientRasConfiguration.tsx) | 设备列表、在线/离线/能力标签、筛选分页、RAS 配置与同步状态 | 登记、刷新、设备切换、配置保存/恢复默认/落地状态，在线、离线、旧客户端与无权场景 | [P5]、[D2] | 待双版 |
| M41 | `/usage` | `/usage` [UsageAccessGate](../../../apps/web/src/components/usage/UsageAccessGate.tsx) | 开关开启后的管理员菜单、用量看板、时间与钻取项，关闭/拒绝页 | 分开验开关关闭、开启管理员、普通用户；验证指标口径、事件与 Trace 关系 | [P6] | 待双版。与已退出的 `/task-insight` 分开 |

## 直达兼容和预告

以下页面在当前核查的常规导航和产品跳转中未发现实际功能入口，且旧源码对应预告或跳转。保留一条直达冒烟记录。若发现仍使用的文档链接、外部嵌入入口或部署承诺，更新对应行并纳入完整验收。

| 编号 | 旧路由 | 新版路由及代码 | 核对项 | 状态 |
| --- | --- | --- | --- | --- |
| M42 | `/accessconfig/channels` | 同路由 [页面](../../../apps/web/src/app/accessconfig/channels/page.tsx) | 渠道预告、标题/壳层、直达，核实安装/配置页有无重新挂载 | 兼容自查 |
| M43 | `/accessconfig/health` | 同路由 [页面](../../../apps/web/src/app/accessconfig/health/page.tsx) | 接入健康预告、空态和直达，核实设备健康功能是否单独有入口 | 兼容自查 |
| M44 | `/accessconfig/webhooks` | 同路由 [页面](../../../apps/web/src/app/accessconfig/webhooks/page.tsx) | Webhook 预告及直达，和实际 webhook 回调接口分开 | 兼容自查 |
| M45 | `/memory` | 同路由 [跳转](../../../apps/web/src/app/memory/page.tsx) → `/` | 最终回首页路径，无跳转循环 | 兼容自查 |
| M46 | `/optapi` | 同路由 [页面](../../../apps/web/src/app/optapi/page.tsx) | 优化 API 预告、内容和直达 | 兼容自查 |
| M47 | `/security` | 同路由 [页面](../../../apps/web/src/app/security/page.tsx) | 安全预告、内容和直达，和账号权限操作分开 | 兼容自查 |
| M48 | `/skill-release` | 同路由 [页面](../../../apps/web/src/app/skill-release/page.tsx) | Skill 发布预告。实际 Skill 发布操作在 M23、M24、M27 验收 | 兼容自查 |

## 已退出范围

| 编号 | 旧路由 | 新版去向 | 原因和验证口径 |
| --- | --- | --- | --- |
| M49 | `/accessconfig` | 入口移除。客户端安装和客户端配置继续独立存在 | 用户明确要求删除重复的「接入配置」入口。旧页是到 `/accessconfig/install` 的跳转。确认新侧栏只出现实际入口 |
| M50 | `/config/agent-runtime` | 管理页退出，已登记的运行时扩展仍由原业务调用 | 本次重构已确认下线 Agent 运行时管理。检查旧视图与导航没有误占用新资源 |
| M51 | `/config/runtimes` | 运行时配置预告退出 | 与 M50 同一批准范围。原页面是预告，验导航与旧入口 |
| M52 | `/goal-plus` | 专用页和接口退出 | 用户明确要求删除。验专用入口和安装变体退役，通用 Trace 和已有协作关系在 M03–M05 验 |
| M53 | `/goal-plus/[goalId]` | 同 M52 | 验旧目标详情地址、专用快照/下钻。实际已归档关系由协作图读回 |
| M54 | `/infra` | 推理基础设施概览退出 | 已明确下线推理基础设施。模型注册等现存入口按 M36–M38 验 |
| M55 | `/infra/sources` | 来源清单退出 | 同 M54，确认导航及旧清单入口 |
| M56 | `/infra/source/[id]` | 来源详情退出 | 同 M54，确认旧详情链接和 API 行为 |
| M57 | `/task-insight` | Token 与任务分析退出 | 已确认下线。授权后的平台用量统计仍按 M41 验 |
| M58 | `/skill-eval/_batch` | 新版独立批评测 N05 另验 | Next.js 私有目录，旧版 `/skill-eval?view=batch` 的视图分支也已删。验证无旧产品入口，不把旧私有文件当页面 |

## 新版独立路由与全站入口

| 编号 | 新版路由及组件 | 原位置 | 需核对的入口与返回 | REST |
| --- | --- | --- | --- | --- |
| N01 | `/trace/[traceId]` [TraceWorkspace](../../../apps/web/src/components/observation/TraceWorkspace.tsx) | M03 同一路由的详情。旧查询参数 `taskId`、`executionId` | 到正确 Trace、根或子 Span；保留列表分页和条件，检查刷新、浏览器前后退、坏链接和无权 | [O1]、[O3]、[E5]、[D1] |
| N02 | `/dataset/new` [DatasetCatalog](../../../apps/web/src/components/evaluation/DatasetCatalog.tsx)、[DatasetDefinitionDialog](../../../apps/web/src/components/evaluation/DatasetDefinitionDialog.tsx) | M12 列表中的创建表单 | 四类数据集要区分筛选与显式创建，校验空名称/字段，取消返回原列表，创建成功进入指定详情 | [E1]、[E2] |
| N03 | `/dataset/generate` [DatasetGeneration](../../../apps/web/src/components/evaluation/DatasetGeneration.tsx) | M12 的生成评测集流程，M03 的选样仍有独立回流对话框 | Trace 来源、范围、资产与草稿，加载进度、取消、恢复，产出校验和重复保存 | [E3]、[O1] |
| N04 | `/metrics/config` [EvaluationConfigWorkspace](../../../apps/web/src/components/evaluation/EvaluationConfigWorkspace.tsx) | 旧评测配置接口 `src/app/api/eval/config/`。固定基线无同名页面 | 配置读写、导入与解析、错误和重试。核对权限及回跳 | [E5]、[P4] |
| N05 | `/skill-eval/batch` [BatchEvaluation](../../../apps/web/src/components/evaluation/BatchEvaluation.tsx) | M58 旧私有路由无页面。按新版独立功能验收 | 评测集执行、直接评分、自动评分、手动重评、批次详情、取消、部分成功 | [E8] |
| N06 | `/skill-eval/trajectory` [TrajectoryEvaluation](../../../apps/web/src/components/evaluation/TrajectoryEvaluation.tsx) | M18 的 `view=trace` 用例分析及轨迹入口 | Skill/版本/任务落点。分别验证独立批次和实验批次的筛选、详情、追加、停止、自动观测和匹配 | [E5]、[E7]、[E8]、[O1] |
| N07 | `/diagnosis-runs/new` [DiagnosisForm](../../../apps/web/src/components/diagnosis/DiagnosisForm.tsx) | M03、M29 等发起诊断的操作。新版提供可直达表单 | 选择 Trace 与证据、授权校验、创建报告、丢失上下文和取消返回 | [D1]、[O1] |
| N08 | `/diagnosis-runs/debug` [DebugWorkbench](../../../apps/web/src/components/diagnosis/DebugWorkbench.tsx)、[AgentDebugPanel](../../../apps/web/src/components/diagnosis/AgentDebugPanel.tsx) | M29 中的执行和 Agent 调试能力 | 指定执行、历史和调试状态、会话原文与故障时间线、Skill 核验和流程匹配，重试和返回 | [D1]、[D2]、[D3] |
| X01 | `/v1/auth/idaas-oauth/callback` [accounts Controller](../../../apps/server/src/controllers/accounts.ts) | OAuth 协议回调 `upstream/master:src/app/callback/route.ts` | 旧地址到新回调的部署兼容、IdP 登记地址、state 失败、登录后回到原界面。见 A05 | [P1] |
| X02 | [WorkspaceShell](../../../apps/web/src/components/shell/WorkspaceShell.tsx)、[侧栏导航](../../../apps/web/src/components/shell/sidebar-navigation.ts)、[Skill 页签](../../../apps/web/src/components/skills/skill-workspace-navigation.ts) | `src/app/(main)/layout.tsx`、`src/components/shell/AppSidebar.tsx`、`sidebar-navigation.ts` 和旧工作区页签 | 侧栏顺序和高亮、默认展开和折叠、用户菜单、语言和主题、管理员入口。验证深链进入正确分组、窄窗口、键盘焦点和登录态 | [P1]、[P2]、[P6] |

## 页面内的分项验收

每个编号单独填结果。以下属于旧路由中单页承载多种界面的重点项目。主表中的其余页面按该行的元素和操作逐项取证。

| 编号 | 界面 | 双版确认项 |
| --- | --- | --- |
| M01.1 | 看板 · 走势 | 同时间窗口，卡片含义与同比、悬浮值、误差空窗、单位、折线图 |
| M01.2 | 看板 · 可靠性 | 框架/Agent 过滤、故障类别与恢复统计，事件/Trace 跳转 |
| M01.3 | 看板 · 性能 | 分位数、模型与非模型耗时、并发或性能细分，有值和无埋点样本 |
| M01.4 | 看板 · 模型 | 分布、模型列表和选中、Token、成本、缓存利用率与无价格提示 |
| M01.5 | 看板 · 工具 | 工具调用/失败分布、准确分母、详情状态 |
| M01.6 | 看板 · Agent | 主 Agent 与 Skill 汇总，点击打开单 Agent 时间视图 |
| M01.7 | 看板 · 编排 | 关系图、缩放/拖动/邻接高亮及空态 |
| M02.1 | Agent 卡片和动作 | 主/子、用户/系统各一张，检查标题、状态、版本/框架、所属主 Agent、指标是否来自同一范围、布局，按钮逐一验证 |
| M02.2 | Agent 筛选 | 默认 OpenCode、1 小时、主 Agent、用户、最近执行优先。逐项变更平台/时间/类型/归属/排序、组合、精确端点、清除标签、重置、空结果 |
| M02.3 | Agent 评测版本 | 展开版本、已有版本与首个版本、预览/登记、版本空态、权限 |
| M03.1 | Trace 搜索和快捷筛选 | 搜索输入/输出/ID，快捷项的顺序、默认或激活样式。状态、可靠性、时间、框架、产品来源、标签、报告用户、Agent 与主子范围 |
| M03.2 | Trace 字段和左侧过滤 | 打开列表、键盘选择/关闭、操作符和多选、候选计数、数值区间、布尔、组合条件、移除和状态恢复 |
| M03.3 | Trace 表格 | 表头与数据对齐、单列排序、列宽/列设置、底部分页、刷新和跨页选择，返回后恢复 |
| M03.4 | Trace 三种操作 | 同行分别点详情、分析、评测，检查实际 Trace/执行/Case ID。已评测样本和未评测样本分别验，子 Agent 操作和权限单验 |
| M03.5 | Trace 标签、导入与回流 | 筛选和编辑系统/业务标签，导入成功或失败，单选/批选进入数据集，取消、成功和重复导入，刷新后读回 |
| N01.1 | Trace 概览、树和时间轴 | 会话概要、执行时间、层级、焦点滚动、展开收起、搜索及节点和时间轴联动 |
| N01.2 | Trace 节点详情 | 主/子 Agent、Task、LLM/Assistant、Tool、Skill、其他 Span 的输入输出、调用顺序、异常和脱敏 |
| N01.3 | Trace 详情动作 | 标签、导出、诊断、数据集与重评。导出比对范围，返回复查筛选和分页 |
| M09.1 | 实验设计 | 名称、Agent、数据集版本和实验类型。单组与 A/B，默认值、必填条件、版本固定，回退保留 |
| M09.2 | 实验 Trace 来源 | 选择或生成、过滤分页、Trace/Span 映射、设备和模型、勾选 Case、空监听、A/B 自动配对说明 |
| M09.3 | 实验预期答案 | 参考覆盖、真实输出、手工编辑/清除/恢复、导入匹配、工具和 Skill 目录、生成模式只读 |
| M09.4 | 实验评估器与执行 | 卡片、来源、搜索、分页、证据限制、执行设置和启动。自定义、参数、上限等缺口按 A04 |
| M09.5 | Benchmark 向导 | 选官方数据集版本和设备，环境准备、状态弹窗、官方评估器和扩展、排队/超时、报告与产物 |
| M10.1 | 普通报告及管理 | 单组、监听和 A/B 的摘要、状态、分解和用例。进行中刷新、取消/截断恢复、复用和评测结果读回 |
| M10.2 | Benchmark 报告 | 摘要、子用例、失败分类、证据/产物。覆盖环境失败和运行成功 |
| M11.1 | Case 详情和人机反馈 | 结果/轨迹评分、参考/实际、人工评分、重跑、评论、诊断预览和历史、返回同一页 |
| M12.1 | 数据集类型、创建和生成 | 筛选按四种类型单独确认。创建、生成和编辑的入口、关弹窗、保存与错误各自确认 |
| M13.1 | 数据集 Case 弹窗 | 普通、轨迹、可靠性、Benchmark 能提供的详情；逐轮规则、批量导入、套用版本、弹窗滚动和保存反馈 |
| M14.1 | 评估器目录 | 预置、自定义、Benchmark 的来源与分类，列表/新建/详情风格，筛选清除和页底分页 |
| M14.2 | 单次执行评分与配置 | 旧 `?taskId=` 保留，重评和模型配置的打开方式、结果更新和返回位置 |
| M18.1 | Skill 评测总览与静态 | Skill 版本选择、总览卡、报告入口、AI 修复、历史与失败状态 |
| N06.1 | 用例分析与独立轨迹 | 结果/轨迹切换、评分信息、选择 Trace、过滤分页、比较和关联优化，验旧 URL 到正确位置 |
| M21.1 | Skill 搜索、上传与详情 | 空目录、筛选、卡片和上传模式、直接打开正确 Skill/version、取消返回 |
| M23.1 | 工作台四区 | 详情、评测、实验、优化四种工作面板分别与旧版比对。发起、取消、报告、文件和状态都确认 |
| M24.1 | Skill 生成会话 | 开始/恢复/停止、模型与场景、上传与下载、编辑与发布，待回复交互与错误处理 |
| M27.1 | 优化会话和候选 | 草稿、版本对比、复测、外部验证、激活/放弃，核查跳转和历史证据 |
| M29.1 | 故障执行与诊断问答 | 列表、执行详情、节点引用对话、再打开历史、错误及取消；分别看故障 Trace 和正常 Trace |
| M32.1 | 登录与首次设置 | 默认账号登录、授权失败、首次改密、退出、受保护路由和安全回跳；部署的外部方式另做 |
| M39.1 | 客户端安装与令牌 | 安装平台、框架 tab、说明/下载/命令、复制和过期反馈。至少一个真实 OpenCode 上报读回 |

## 首轮已知差异

| 编号与影响项 | 可复核的现象 | 原因、处理与确认条件 |
| --- | --- | --- |
| A01 · M02.1/M02.2 | 新版卡片横向元素已调整。2026-12-01 在新版用 OpenCode 的 `build` 卡片验证了 24 小时筛选、秒级精准时间和条件清除。状态、框架/版本、父 Agent、旧筛选计数仍有差异。 | 新 `AgentSummary` 目前主要返回名称、归属、类型、平台、最近执行和计数。旧真实数据也有默认值，部分丰富指标来自旧页面样例。原版时间条件比较 Agent 的最近执行时间，新版读取时间段内执行后再聚合 Agent 和调用数。应先约定指标口径、父级和版本来源，再用「窗口内有执行而最近执行在窗口外」等样本复验。涉及查询或契约时先评审 Core/REST。 |
| A02 · M03.3/M03.4 | 新版已验证「操作」表头和三项按钮右对齐。「详情」和「分析」指向同一 OpenCode Trace 的正确记录。已有普通实验精确匹配 100 分的 Trace `18fb07469be12a8e896a0c481a15fb8f` 点「评测」仍打开重评。 | 当前 [TraceSearch](../../../apps/web/src/components/observation/TraceSearch.tsx) 只向轨迹实验查询评测结果，普通实验的结果在另一套记录中。用户应能下钻到本人可见且关联该 Trace 的最新评测。评测模块负责查找和选择结果，Web 用返回的实验与 Case 标识导航。验普通评测、轨迹评测、无结果、多结果、子执行及越权。接口方案待评审。 |
| A03 · M03.1/M03.2 | 新版浏览器已验证通用字段菜单、耗时区间、空结果和重置。产品来源下拉已移除 `otlp`。旧版侧栏与搜索框还提供候选值、计数及部分枚举多选。 | `otlp` 是上报协议，通用 Trace 数据仍可查询。现有选项接口主要返回框架、产品、Agent、上报用户列表，范围与旧分面统计不同。补齐已确认用户需要的分面前，保持现有真实筛选，并标记缺失交互，计数和权限由观测模块给出。 |
| A04 · M09.4/M09.5 | 普通实验选择已有 Trace、生成只执行所选用例、零 Trace 监听已有新版实测。普通实验最多 3 个评估器。旧版自定义评估器接入、单项配置、超时和重试的执行设置仍有差异。 | 普通实验的现有契约和执行实现负责约束上限及已注册版本。先逐项对照原版设置的实际效果，再评审需要的字段与执行归属。用真实执行结果验证设置，避免孤立恢复界面控件。已确认暂不引入 `EvaluationScheduler`，不把恢复旧组件或调度接口列为通过条件。 |
| A05 · X01 | 旧浏览器回调为 `/callback`，新版实现为 `/v1/auth/idaas-oauth/callback`。 | 接口路径改动需纳入部署验收。核对 IdP 注册地址、代理路由与现有部署中是否仍依赖旧路径；明确可保留的兼容方式。配置相同测试身份，确认进入同一授权页面。 |
| A06 · M17 | 源码对照看到旧版含章节锚点、独立可折叠趋势图与过程面板。当前 `QualityInsights` 以摘要、时间点按钮列表和执行表为主。用户仍可选择时段查执行。 | 看板控件与分区未一一移植。先用同一报表核对趋势及过程指标是否齐全，再恢复旧版章节跳转、图形和展开行为。用低样本与无样本分别验证。 |
| A07 · M02.1–M02.3 | 同一 `build` 卡片，旧版有「空闲」、`v1.0 · Custom` 和「1 / 17」，新版只有当前页 1 个。旧版精准时间默认是 2026-05-06 11:00–12:00，新版预填当前近 1 小时。两版版本面板都能显示 v1，旧版以版本项展示，新版以选择器切换。 | 旧版 `MOCK_NOW`、示例 Agent 和真实卡片回退字段参与页面计数和展示。需要确认真实 Agent 的统计分母、运行状态和实际版本来源。复现旧常量和样例会产生不准确的当前时间与计数。保留旧版交互时，时间按实际时钟验证。 |
| A08 · M03.3 | 旧版管理员可以看到「用户」列，新版表格列定义没有此项。同源 Trace 在旧版显示 OpenCode 会话 ID 和 20:08:26，新版显示 OTLP Trace ID 和 20:06:12。旧版异常值显示「—」，新版显示「无异常」。 | 用户列要以查询身份和权限为前提。需确认 ID 复制、搜索及兼容深链的行为，并为执行时间和异常判断给出明确语义。旧版同源记录晚约两分钟上报，不能据此断言两种时间字段等价。已有 taskId 深链在新版可解析为正确 Trace。 |
| A09 · N01.1/N01.2 | 旧版树节点直接显示「调用工具：read」和最终回答。新版显示模型调用名，工具节点默认折叠。最后一个 LLM 节点旧版 `Input 3`，新版 `Input 1`，两版都显示第 2 次模型调用与同一最终回答。 | 树默认展开和显示摘要可独立对齐。归档 OTLP 原文在最后一个模型 Span 中仅有单个 `input` 字符串。旧版上传器从会话事件重建多条消息。需在 OpenCode 扩展的采集与投影链路补足已有证据，并检查消息可见性与脱敏。 |

差异的最新修复和验证状态见下方执行记录。已批准的产品例外只有上面的退出范围，以及经评审允许的接口替换。需要让用户接受页面差异时，必须另留结论。已知差异以外的路由也要按主表逐项操作。

## 第一批执行记录 · Agent 概览、Trace 列表及详情

**2026-12-01 · 本地双版验收**

旧版固定为 `3aedcc9ad`，使用隔离 SQLite 和本地账号 `admin`。新版使用既有验收 PostgreSQL + ClickHouse 和预览项目会话。两页浏览器视口宽度均为 1280，中文，Asia/Shanghai。真实 OpenCode 2.1.4 执行一次，使用本地固定模型响应，实际调用 `read`，输出「订单 A-1024 已发货。」。同一份会话采集数据经过旧版原生上传器写入 `/api/ingest/upload`，新版通过 OTLP 入库。旧通用 OTLP 接口曾接受该原文，但后台归属检查未让该 `admin` 数据进入执行表，因此双版比对以两端已经可读的记录为准。

- 样本定位。旧版 `taskId=ses_dce80758cffeTcHuivqgmxZ8Ac`，新版 `traceId=ff6de3f9bbf48af864d74e48acc104ef`。用「同源样本」检索时，两边都缩到该记录，Tokens 均为 36。
- 覆盖边界。这一轮未用普通用户和管理员各做一遍访问矩阵。浏览器的真实样本没有子 Agent 和异常操作。用同源样本比较页面、跳转和证据，另用集成测试补充验证观测存取，本轮不据此签收完整观测模块。

| 项目 | 双版实际结果 | 状态与还需实测 |
| --- | --- | --- |
| M02.1 卡片和动作 | 主 Agent `build` 两版均出现。「最近执行」「今日」及评测版本入口均可见。状态、框架/版本和结果计数有差异。 | A01、A07 待处理。待验系统/子 Agent 卡片、父级，以及删除确认与权限。 |
| M02.2 筛选 | 五个默认条件一致。精准时间弹窗预填有差异。应用各自预填时间后，旧版无结果，新版仍显示 `build`。单独清除时间条件后两版恢复卡片。 | 待用同一秒级边界验证实际落窗结果。平台、类型、归属、排序的完整组合未签收。 |
| M02.3 评测版本 | 两版都能打开 `build · 评测版本`，显示 v1 最新版本。版本项和下拉的呈现不同。 | 查看已验证。登记、版本间切换和无权待验。 |
| M03.1 搜索和快捷筛选 | 任务关键词能筛到同一条记录。本次产品来源菜单两版均仅有「全部」。Esc 初次双版测试中，旧版保留搜索词，新版清空。 | 产品来源需另加具备来源标签的样本。Esc 修复后已在浏览器复验，关闭字段菜单时保留搜索词、URL 和结果。其余快捷筛选逐项待验。 |
| M03.2 字段和侧栏 | 两版可打开字段菜单和左侧过滤器。旧版 Skill 显示候选空态，新版显示通用运算符及输入控件。 | A03 待处理。枚举有值样本、范围合并和持久化待双版。 |
| M03.3 列表和分页 | 两版操作列均为「详情 / 分析 / 评测」。新版表头和按钮靠右，旧版在当前浏览器计算布局中表头靠左。用户列、ID、时间值有差异。 | A08 待处理。2026-12-01 再次等待两版列表加载后，确认筛到一条也均显示分页及每页条数。多页、列配置记忆与跨页选择待验。 |
| M03.4 行操作 | 「详情」和「分析」在两版到达同一次执行。未评测样本在旧版点「评测」回到普通详情，新版进入同一 Trace 并打开「结果重评」。 | 未评测回退差异待评审。普通实验已评测场景的问题沿用 A02。 |
| M03.5 标签、导入与回流 | 新版详情能打开标签编辑面板。 | 双版标签保存、导入失败和回流去重未验。 |
| N01.1 树和时间轴 | 两版显示 Agent、用户消息、两次 LLM 和工具，均有时间轴。新版工具默认收起，LLM 树标签走模型调用名。 | A09。树搜索、同步和展开快捷键待完整复验。 |
| N01.2 节点详情 | 点击对应该次 `read` 后，两版都显示相同文件回包。最后一个 LLM 均显示同一模型、输出和调用次序，输入条数旧 3、新 1。 | A09。子 Agent、Skill、错误节点和内容脱敏待单验。 |
| N01.3 详情动作和返回 | 两版均下载有效 `agent-insight.trace-bundle` JSON。旧版为 v1 的执行/会话，新版为 v2 的 Span 包。带关键词进详情再返回，两版均可恢复条件。新版旧 taskId 链接跳到正确 Trace，无效 taskId 有错误和返回按钮。 | 导出已实测。跨版本导入兼容、诊断发起、数据集回流和已评测重评待验。 |

**集成结果**

`npm test` 共 425 项通过，类型检查与 Web 构建通过。显式指定 `OBS_TEST_TRANSACTIONAL=postgresql` 后，`observation-multi-instance` 和 `observation-indexed-no-mock` 两套共 15 项通过。第一次未指定引擎，测试按默认 openGauss 路径在本机迁移阶段失败，未据此产出 openGauss 验收结论。

### 2026-12-01 · 观测页面同步复验

| 页面 | 已处理并复验 | 剩余差异 |
| --- | --- | --- |
| M02 · Agent 概览 | 精准时间改为模态弹窗，打开时焦点进入弹窗，Esc 取消后保留原筛选。反向区间显示校验，正确填写秒级范围可提交并显示该时段的 `build`。 | 卡片状态、实际版本、父 Agent 和计数的读模型仍按 A01、A07 复核。旧版预填使用固定时钟，保留新版按当前时间预填。 |
| M03 · Trace 列表 | 管理员默认显示「用户」，可从列设置隐藏或恢复。使用同一条 OpenCode 记录确认单页都有分页。自定义时间显示本地时区，允许只填一端，秒级时间能提交并恢复。真实样本 20:06:12.108 在 20:06:12–20:06:13 下可查，在 20:06:12–20:06:12 下排除。无评测样本点「评测」直接进入普通 Trace 详情。 | 当前 OpenCode 样本的 `traceUser` 为空，列显示「—」，上报归属字段仍需单验；普通用户的浏览器角色对照待补。已有普通实验评分的 Trace 反查（A02）、字段候选计数（A03）、多页和时间/ID 口径（A08）仍待处理。 |
| N01 · Trace 详情 | 主 Agent 和下一层 Agent 的事件分支按旧版展开。真实样本默认显示「调用工具：read」与最终回答。收起后工具行隐藏，再展开可打开工具详情。 | A09 的 LLM 请求历史条数差异仍存在，旧记录没有上报的输入无法从页面恢复。更深层 Agent 分支有单测，现场真实子 Agent 待验。 |
| M04–M05 · 协作图 | 两版 Trace 顶部入口进入同一协作页，已恢复旧版「协作图」入口名称和空态文案，浏览器确认目标路由与旧版相同。 | 有事件的关系图、证据定位、无权和重关联待验。 |
| M06 · 版本分析 | 已恢复 Trace 标签分析在空结果时导出。两版均实际下载到合法 JSON，版本、问题列表为空，无选中版本详情。 | 主表补记「实验资产」。旧版通过 `GET /api/evaluation-assets/experiments` 提供实验版本趋势，新版缺少页签和等价查询。需要评测侧按调用者可见范围提供已固定的 Agent、Skill、评估器和评测集版本、有效分数与覆盖率，保留未记录版本的历史实验并分组复验。 |
| M07 · 版本管理 | 两版都进入版本管理，空库的版本标签、业务标签和各自新建入口一致。 | 用有已关联 Trace 的标签验证编辑、删除、重复名和回到分析。 |

自定义时间参数在 Web 适配。浏览器保存用户输入的时刻，日期范围以现有 REST 的毫秒级排他结束点查询，直接接口调用的比较语义不变。用户列由现有筛选选项是否返回 `users` 控制，沿用服务端权限。普通实验评测反查和实验资产分析未发现可直接复用的等价接口，按重构原则在评测模块内提供查询后再接回页面。本轮中英文页面抽测、Web 构建及 428 项单测通过。

### 2026-12-01 · 按模块继续修复

| 编号 | 本轮处理与证据 | 仍需核对 |
| --- | --- | --- |
| M01 · 仪表盘 | 旧版「Agent 可靠性」表有查看按钮和右侧抽屉。新版复用单 Agent 报表接口恢复该操作与「查看 Trace」。同一 OpenCode 样本实际验证 `build` 右侧抽屉、Esc 关闭、打开后按 Agent、平台和当前窗口过滤的列表。抽屉沿用现有同名跨平台汇总接口，页面提示聚合范围。无故障时恢复率按旧版显示为「—」。 | 各指标口径、不同时间窗与故障/恢复样本逐项核对。当前旧仪表盘 P95 对样本显示 78s，旧版本分析显示 78ms，新版版本分析显示 0.079s。先区分单位和采集时间口径。恢复分布及编排样式有待继续逐项核对。 |
| M02 · Agent 概览 | 沿用上轮精准时间窗口的浏览器结果。核对旧卡片版本和状态来源。 | 真正运行状态、版本/框架、父 Agent 与计数见决策项。 |
| M03 · Trace 列表 | 框架和产品来源字段可搜索、勾选现有 REST 候选。真实样本检查点选 `opencode` 并手输额外候选、条件标签、URL 提交与 REST 查询，单测验证值内逗号保真。没有候选数据的字段仍可输入。 | 旧版每候选的计数、Skill 与子 Agent 类型候选缺查询；普通实验已评分回链、报告用户口径见决策项。 |
| N01 · Trace 详情 | 同源真实 OpenCode 最后一次模型调用显示 Input 3。历史两项为同 Agent 业务过程中的系统提示与用户问题，当前新增为已完成的上一步 `read`。两版可看到这三种证据。新版注明由已采集 Span 还原。专项回归验证结构化原文优先、未完成工具和其他 Agent 的证据不混入。原生上报会合并相同内容的提示；存在多个匹配的系统提示时无法确认实际来源，页面不按最近时间猜测。 | 原始模型请求逐字核验仍依赖实际请求采集。复验真实多层子 Agent、系统提示切换和跨来源脱敏。 |
| M04–M05 · 协作图 | 沿用双版入口与空态证据，旧动态页和列表共用旧组件，新版显式接收协作 ID。 | 正反样本图谱边、候选锚点、缺原文、越权和可重关联的业务结果。不得以空库页面替代真实协作验证。 |
| M06–M07 · 版本分析和管理 | 同名验证标签 `parity-openCode-20261201` 在两版实际创建，绑定到同源 Trace 后刷新保留，报表各聚合 1 条、36 Tokens。新版改色已保存。最终预览复验创建按钮文案及首个输入框焦点。 | 标签删除与权限需用于可丢弃数据并单验。实验资产页签、A/B 对照与带人工分样本验证见决策和待实测记录。 |
| M08 · 实验列表 | 固定旧版实际没有搜索筛选控件。普通报告及列表恢复零样本监听与无数据集 A/B 的真实目标 Agent。 | 20 条以上翻页，取消和停止确认。「监听中」依赖列表实况，计划中的监听参数不能代表当前状态。 |
| M09 · 创建实验 | 双版在浏览器走通零 Trace 监听的四步导航，复核已有 Trace/Span、选定生成用例和模型配对记录。界面仍有差异：第 1 步旧版预填名称、要求选择 Agent，新版普通评分可留空 Agent；第 2 步日期和标签筛选控件样式不同；第 3 步零样本监听时旧版展示导入和存为数据集入口，新版只显示说明；第 4 步新版监听默认选中任务完成度和轨迹质量。 | 普通实验生成 Trace 的运行参数、多轮策略，以及评估器单项配置、超时和重试仍有差异，见 A04。Benchmark 仍需真实支持的设备与镜像。 |
| M10–M11 · 实验报告与用例详情 | 普通报告恢复 10 条/页、旧 `casePageSize`，用例登录重连保留原链接和分页。当前报告以原游标回跳。用已执行的 OpenCode 报告验证选择 10 条、进入用例、返回仍为 10 条。 | 对同源对比样本实测配对/缺一边、已人工调分、失败重试与权限，旧任意数字页仍不能按游标直接定位。 |
| M12–M13 · 数据集和 Case | 源码核对类型标签只过滤，类型改变复位页码。普通和 Benchmark 数据集有分开的创建/详情路径。普通用例有草稿与发布，回流和历史只读使用已有 REST。 | 13 条以上混合类型筛分页；按普通、轨迹、可靠性、Benchmark 分别验证草稿、批导入与版本；保留此前滚动修复。 |
| M14–M15 · 评估器 | 单执行评分页恢复按原 taskId 的调测入口与既有 Trace 重评链接，浏览器使用同源样本已确认两个入口。预置库、版本详情及自定义评估器与 Skill 绑定已查源。 | 真实 taskId 重评后读回和失败。编辑历史版本、并发发布冲突、真实 Skill 或代码执行。 |
| M16 · 旧评估跳转 | 登录重连保留原评测 ID。旧版和新版都定位到同 Skill 版本的静态评测。 | 在同一评测证据下验证有效、无记录和无权旧 ID 的最终选中结果。 |
| M17 · 质量监控 | 复用现有报告数据恢复六区锚点，趋势、过程、执行区折叠，趋势图可选时段并回看对应执行。定向验证真实零值和空桶区别。浏览器使用 build 的 5 条真实 Trace 展开趋势，点 12 月 1 日后显示 5 个 Trace 链接。 | 同源非空、低样本、缺费用、异常输入分别比较曲线和分母。 |
| N02–N04 · 数据集创建、生成和评测配置 | 逐组件核对独立入口。手工创建返回列表或目标详情，生成具有保存和恢复入口，评测配置保留上传、解析、重试和回填。 | 真实样本的取消、重开、幂等保存、管理员与普通账号分开验证。 |

### Skill、诊断、全站配置与兼容入口

未注明浏览器实测的行以固定 master 和新版源码为对照。局部改动已接到现有 REST。

| 编号 | 本轮处理或核对 | 仍需实测或决策 |
| --- | --- | --- |
| M18 · Skill 评测 | 指定 Skill 可跨当前目录页按名字读取。Skill、版本和静态视图回写 URL。旧用例入口继续映射 N06。 | 静态评分成功/失败，旧报告读回。当前静态页没有原关闭与历史列表的完整数据契约。 |
| M19 · 灰度评测 | 两侧版本、样本、启停、按侧重试和 Trace 入口已查源。 | 同一评测集两边不同步完成、汇总结果和优化跳转。 |
| M20 · 触发评测 | 指定版本、模型、JSON 导入、AI 草稿、启动、停止、历史。 | 真执行的应触发/不应触发、无设备、单用例重试。当前再次运行创建新批次。 |
| M21 · Skill 目录 | 搜索、上传和同步入口已查源。旧 `openSkillId` 以内部 UUID 按版本打开工作区，新版按名称读取。 | 旧 UUID 映射待决策。测试真实管理权限和带参数直达。 |
| M22 · Skill 详情 | 补指定版本到评测以及按名称进入执行历史的入口。已上传验证 Skill `parity-order-status` v1，浏览器从详情进入后选中 v1，历史页正确显示该 Skill。文件、Trace 与 Benchmark 的现有路径已核对。 | 旧诊断的预期/实际版本、归因计数与命中 Skill 信息需要业务数据。 |
| M23 · 工作台 | 会话、文件、草稿、绑定、发布、评测和实验分区接现有服务。 | 真 Agent 附件、流式停止、会话刷新恢复及证据。 |
| M24 · Skill 生成 | 模型、联网、附件、文件整理、预览和发布路径已查源。 | 旧「清空当前对话并保留历史」缺独立能力，不能用删除代替。真提供方和发布验证。 |
| M25 · 执行历史 | 通过现有接口按 Skill 与执行 ID/任务 ID 定位并打开详情；返回评测带回 Skill。 | 同一 taskId 出现多执行、跨页读回和权限。旧入口所带的 Skill 版本在两版历史页都未参与查询。 |
| M26–M27 · Skill 优化 | 目录、版本、优化对话、计划、草稿、候选复验、发布、外部验证和激活已查源。 | 真实运行时、历史候选与优化/诊断返回、不同权限；外部验证和激活状态。 |
| M28 · Skill 管理 | 详情「返回管理」及删完整 Skill 后回 `/config/skills`。管理卡、过滤、ZIP、同步与激活路径已查源。 | 管理/普通角色视图和失败后重试；有历史版本的操作范围。 |
| N05–N06 · 批量与轨迹评测 | 独立批量工作区保留启停、继续评分、按失败阶段重试。轨迹批次可跨首屏定位，无法打开指定批次时保留错误，切换来源保留任务。 | 两来源的已评分、无权、混合成功和自动观测实测。 |
| M29、N08 · 故障与调试 | 列表详情链接保留原过滤、页码及执行定位。恢复最近 3 小时和 30 天。真实执行详情可展开 Agent 调试、Skill 核验和流程匹配。浏览器验证同源 Trace 打开调试区，确认 3 小时/30 天选项。 | 用真实异常及正常 Trace 各做一次分析、调试、复跑。 |
| M30、N07 · 诊断报告与新建 | 旧 runId 入口、创建、报告和返回携带可信站内返回目标。浏览器确认同源 Trace 发起诊断后回链仍包含原 executionId。Case 报告可在核验原评分结果 ID 和证据摘要后重跑。 | 证据变化、报告恢复、优化下钻、操作权限。独立 Trace 报告仍无取消/重跑契约。 |
| M31–M32 · 首屏和登录 | 首页分流及账号/密码、回跳、会话重置源码已核对。新版的本地 HTTP 登录已有独立预览验收。 | 匿名入口的自动登录守卫、公开页和部署模式见决策项。 |
| M33 · 快速开始 | 切换步骤等待状态写入，保存失败回到服务端已保存的步骤。浏览器验证切到运行观测、刷新保留，再切回原步骤。 | 刷新后进度、跳过、暂缓、关闭与恢复。 |
| M34–M35 · 账号管理和首次设置 | 创建、初始密码、停用、重置和权限按现有账号服务。 | 在独立测试账号核对首次设置、停用、失效会话与返回。 |
| M36–M38 · 模型和联网 | 模型配置旧入口跳注册；模型与联网现有的读取、测试、保存及权限接线已查源。 | 有效及无效密钥、不可达提供方、会话内实际调用和密钥遮挡。 |
| M39 · 客户端安装 | RAS 登记令牌到期自动清空并禁用复制，可重新生成。OpenCode 配置由页面输出模板，已有真实 OTLP 上报。 | 分平台实际安装和资产下载。账号个人长期采集 Key 待决策。 |
| M40 · 客户端配置 | 现有分页、在线状态、RAS 保存/恢复/同步已查源。 | 在线、离线、旧设备以及无权状态的真实同步读回。 |
| M41 · 用量统计 | 开关、管理员入口、趋势和功能钻取代码已核对。与已退出的 Token 与任务分析保持独立。 | 开启与关闭、管理员与普通角色及实际事件总量。 |
| M42–M48 · 兼容和预告 | 按预告与兼容入口核对源码。包含渠道、健康、Webhook、优化 API、安全与发布预告，`/memory` 仍回首页。 | 可达性与预告文字抽验，保留个别部署的直达链接。 |
| M49–M58 · 退出范围 | 沿用用户确认的删除和兼容边界。未把退役视图混回本批。 | 仍使用旧深链的部署单独过一遍，不签收已退役的用户功能。 |
| X01–X02 · 回调与全局导航 | 校对侧栏、高亮、账号菜单、主题和语言。IDaaS 的申请与交换使用新回调，Cookie 也按新路径限制。 | 真实 IdP 注册、防重放与回跳，以及侧栏窄窗口和键盘焦点。 |

### 本轮验证结果

- 最终工作树 `npm test` 446 项通过，契约类型检查及 Web 生产构建通过。浏览器使用最终预览验证同源 Trace 的三项输入、组合筛选与看板下钻，以及实验用例分页、质量时间桶、Skill 深链、诊断回链和快速开始。
- PostgreSQL + ClickHouse 下启用本机 OpenCode 2.0.32，`experiment-multi-instance` 17 项通过、无跳过，含真实进程执行、选定用例、断点恢复、A/B、设备归档和评分。观测多实例和普通实验监听通过。观测索引测试与另外两套并行时曾失败，单套重跑通过。评测集、故障与 Skill 三套集成测试共 3 项通过。
- 新版静态地址抽查 54 个。46 个现行入口返回成功或预期重定向，8 个退役或私有静态地址返回 404。另有动态路由、账号权限与真实设备验证项，以各行记录为准。

### 待统一决策

| 对应项 | 当前边界 | 需要统一确定的内容 |
| --- | --- | --- |
| M02、M01 · Agent 与仪表盘 | 旧卡的部分复杂状态、版本和总数含默认/示例数据。旧看板与版本分析对同样本存在时延单位或聚合差异。 | 真实运行状态、实际版本、所属主 Agent、计数分母、持续时长及单位的唯一数据口径。 |
| M03、M39 · 上报用户和凭据 | 账号会话可把上报归给本地账号；共享项目令牌映射服务身份。同源样本两批为 `observation-api`。Trace 显示字段和上报批次身份仍分开。 | 管理员用户列是否优先展示归属身份，项目/设备账号的展示方式，是否提供个人上报凭据及其范围、到期和撤销。 |
| M03 · 字段候选 | 现有接口仅提供部分候选，不提供旧版候选计数、Skill 与子 Agent 类型分面。 | 候选需按什么筛选范围统计，与高级条件相交还是全局，权限、刷新和分页。 |
| M03、M06、M08、M10 · 评测读回 | 普通实验存在评分但暂不能按 Trace 反查最新用例。现有列表不含当前监听状态；旧数字页无法直接对应新版游标。新版版本分析没有「实验资产」来源查询。 | 在评测侧提供可见结果定位、真实监听状态与资产分析汇总；需支持旧数字深链时确定分页定位方式。 |
| M09、M19 · 实验执行 | 普通执行已有 3 个评估器上限、固定资产、限时和重试行为。旧自定义参数、多轮运行和分支的支持范围尚不等价。 | 是否恢复额外配置项和高阶运行语义，沿用既有评测及设备边界。 |
| M18、M21–M25 · Skill | 静态取消/历史、旧 UUID、诊断细节读模型、生成清空与历史版本过滤还缺数据或独立行为。 | 兼容旧数据所需映射与字段，空历史、会话和降级口径。 |
| M30 · 诊断生命周期 | Case 已能对同一证据重新创建一次诊断。独立 Trace 报告无相应取消/重跑契约。 | 是否需要独立取消、重跑及新旧报告血缘。 |
| M31–M32、X01 · 登录入口与回调 | 旧版在无有效会话时自动跳登录。新版目前在部分页面显示 401 和显式登录链接。新 IdP 回调已改地址。 | 哪些入口需自动回跳、部署模式与公开路由例外，旧域名/路径如何在实际 IdP 或代理兼容。 |

## 2026-12-02 · 剩余差异复核

沿用 12 月 1 日的 master 基线 `3aedcc9ad`。以下更新覆盖历史记录中的同项状态。旧安装页按固定基线源码核对，新安装页在本地 HTTP 预览复验。

| 范围 | 已复验 | 尚需对齐或实测 |
| --- | --- | --- |
| M39 · 客户端安装 | 独立账号的 OpenCode 默认选中。校验账号后直接展示 Linux/macOS/WSL 与 Windows PowerShell 命令，右栏个人上报 Key 默认遮挡，可查看及复制。真实 OpenCode 已通过个人 Key 上报并完成一次实验评分。 | 多框架和自动选择安装、各系统产物与注册链路、旧版 LangChain/LangGraph 和 LlamaIndex 区块顺序、右栏连接与按框架上报状态。当前预览中，自动安装和 OpenCode + Claude 联合安装下载均返回 `INSTALL_ARTIFACT_NOT_AVAILABLE`。Windows 本次核对展示，仍需在对应系统执行。 |
| M01–M07、N01 · 观测与版本 | 保留 12 月 1 日同源 OpenCode、精准时间、标签与看板下钻的证据。个人 Key 采集的 Trace 已显示账号。 | Agent 卡的真实状态、版本、父 Agent 与计数，仪表盘时延与聚合口径，Trace 枚举候选计数及 Skill/子 Agent 类型，已评测用例回链，协作图真实边与重关联，版本分析的实验资产来源，详情多层子 Agent 与原始模型输入逐字核对。 |
| M08–M17、N02–N04 · 实验、数据集、评估器 | 四步向导、已有 Trace/选定用例、普通 A/B 配对、零样本监听和已记录分页结果继续有效。 | 实验列表实际监听状态，旧报告的任意数字页定位，自定义执行参数和多轮策略，Benchmark 真机与镜像，数据集四类在混合分页下的编辑/批导入/版本，以及评估器重评读回、并发版本、真实 Skill 或代码执行。 |
| M18–M28、N05–N06 · Skill 与专项评测 | 保留同源 Skill 深链接的浏览器证据。 | 静态评测关闭/历史、旧 Skill UUID 深链、详情诊断字段、生成对话清空并保留历史，以及工作台附件/流式停止/会话恢复、灰度/触发/轨迹和真实运行时。 |
| M29–M30、N07–N08 · 诊断 | Case 诊断重跑和 Trace 回链沿用已有复验。 | 独立 Trace 诊断取消/重跑、报告恢复与优化跳转，真实正常和异常样本的调试与权限。 |
| M31–M38、M40–M41、X01–X02 · 登录与配置 | 独立账号 HTTP 登录、匿名 Trace 跳登录、登录后返回原 Trace 和 Span 已浏览器验证。 | 其余受保护页面的匿名回跳、真实组织/IDaaS 与旧回调、账号首次设置和停用、模型及搜索真实调用、设备在线/离线及 RAS 同步、用量开关与权限，以及导航窄窗口/键盘操作。 |

M42–M48 只有兼容和预告页的直达抽验待完成。M49–M58 沿用已确认的退出范围。

### M39 · 客户端安装专项

| 核对项 | 最新结果 |
| --- | --- |
| 布局与区块顺序 | 对照 master 恢复顶部接入类型说明、左侧的框架与双平台命令、LangChain / LangGraph、LlamaIndex、AutoGen 及页尾提示。右侧为「你的 API Key」和「接入信息」。新版的资产下载、设备安装和手动配置在页尾折叠区。 |
| 账号与项目 | 独立账号自动获取个人 Key 及安装产物状态。右栏显示当前账号、平台地址和所选框架的上报通道。REST 使用固定 `default`。Trace、由 Logs 生成的 Trace 和框架会话快照沿用签名 Key 的账号归属。个人 Key 可写入快照和协作数据，读取 Trace 和协作图需要账号会话。 |
| 多框架一键安装 | 19 个框架均有至少一种系统的个人账号安装入口。Linux/WSL 18 个、macOS 16 个、Windows 6 个。Linux 和 macOS 通用命令按目标终端选择脚本，终端菜单过滤不可用框架。构建使用 `node deploy/collectors/build-client-install.mjs <新产物目录>`。 |
| 实际客户端验证 | 本地预览执行 OpenCode + Claude Code 联合安装，真实 OpenCode 2.1.4 上报 Trace `5aa34f9a6caacc5362130066fe414885`，包含 `read` 工具调用及系统提示，归属 `preview-admin`。真实 Pi 0.82.1 使用预览下载的安装包完成任务，上报 Trace `cc4be36434642d72f90802c4eafc9d88`，归属 `preview-admin`。真实 Qwen Code 0.29.1 发送 Trace 和 Logs，首批收到 503 后原生补发成功。真实 DeepSeek Harness 0.1.0-rc.8 向隔离接收端发送脱敏日志。真实 Codex CLI 与 app-server 分别发送 Trace，JiuwenSwarm 镜像的 ExtensionManager 加载扩展并发出 Bearer OTLP Protobuf，真实 OpenClaw Gateway 在 macOS 发出原生 OTLP。 |
| 安装与采集夹具 | 浏览器复验布局、右栏、混合框架、系统筛选和终端选择。验证实际 AutoGen wheel 下载、Claude 配置和 LlamaIndex 注册。Qoder CN CLI、Hermes、xiaoO、QwenPaw 的已安装真实采集代码处理测试事件。Trae CN 真实 CLI 安装 VSIX，注册的 Hook 上传会话快照。MCTS 真代理处理隔离 HTTP/SSE 并发送 Trace、会话绑定和协作边。模拟 Windows 文件证明 WorkBuddy 重启可补发。AcTrail、CodeAgent 使用替身验证配置、失败回滚和原生日志环境。 |
| 与旧版存在差异 | Windows 上的 Pi Agent、Qwen Code、QwenPaw、Trae 等脚本尚未发布，已有 Windows 产物需原生执行验收。Trae GUI 用户需启用本地自动 Hook。Codex 保留原生 Hook 审查，VSIX 单独安装。DeepSeek Harness 的旧上下文原文依赖独立过期策略，暂不上传这类原文。Pi Agent 不安装已退役的 Goal Plus 观测器，旧凭据的待发文件保留在原目录。WorkBuddy macOS 维持手动文件导入。 |
| 仍待目标环境验证 | Qoder Desktop VSIX 已生成，JetBrains 包通过 PyCharm SDK 实际编译。两者仍需 IDE 内运行验收。Dify 客户环境 Compose、Claude Code 实际 Agent 运行、其他已列明的厂商进程及 OpenClaw Linux 也需目标环境验证。LangChain / LangGraph 沿用部署的 HTTPS 接入要求。 |

M04–M05 使用实际安装后的 MCTS 本地代理和模拟上游。协作 `mcts.30bcc3f7efc85e73c2831936c95c3930ac86ec66a1cadb76` 在预览有两个会话和一条协作边。浏览器点选关系事件后，证据侧栏显示两个原始 Trace 链接，点击已跳转到 `e15c918f77a95ecebfa7e55c2ce89657`。账号会话可调用重关联 API，个人上报 Key 无法读取该图。Trae 及 Logs 的归属分别由预览 Trace `1b68c7d690e5d33b6d3106772103dc00` 和 `6f640fd34f309fe78b562ac3760ff9ac` 验证。

### 2026-12-02 · 按旧版源码恢复交互

以 `3aedcc9ad` 的页面源码为基线。表中只记录本轮改动及对应验证。浏览器中的模拟数据分别标注，页面其余分支仍按上文验收。

| 编号 | 恢复的页面行为 | 本轮验证与边界 |
| --- | --- | --- |
| M01、M02、M03、M07 | 恢复仪表盘故障处置分布、Agent 平台名称与归属提示、Trace 列表 Agent 下方的产品入口标识，以及版本管理分类新建、同前缀新建和保存、删除反馈。 | 预览实测 Agent 平台与归属提示、故障分布空态及 OTLP 技术来源隐藏。模拟 REST 验证了有故障分布、CLI 来源、同前缀和标签反馈。Agent 状态和版本、Trace 评测回链及标签创建时间仍依赖后端字段。 |
| M09.1–M09.4 | 恢复默认实验名称、必选 Agent、旧版区块顺序、默认过去 7 天、时间浮层与标签菜单。监听的预期答案区恢复导入和保存入口，用户在末步选择评估器。 | 生产构建的 Chrome 走通零初始 Trace 的四步，检查默认值、评估器手动选择及启动按钮状态。通过向导选真实 OpenCode Trace `bc211df31f7b9465d9c41ccb80a201cd`，以实际输出预填参考答案，提交实验 `5eb00bc3-adfe-46c8-9539-8786a19293d2`，报告读回 1 条完全精确匹配评分 100。监听仍无数据集绑定。普通生成运行参数、多轮和评估器单项设置见 A04，Benchmark 真机仍待验证。 |
| M13、M14 | 恢复 Case 深链滚动定位及短暂高亮。评估器切换页签保留搜索、筛选、分页和列表布局，自建搜索匹配描述和模型。 | 生产构建的 Chrome 通过页签状态、定位高亮和描述、模型搜索检查。Case 和自建搜索使用模拟 REST 样本。历史数据集版本 UUID 仍缺映射。 |
| M25、M36–M37、M40 | 恢复执行历史的 Agent 徽标、默认模型地址和模型计数。单模型检测保留其他模型结果。设备关键词输入时即时筛选并回到第一页。 | 使用现有 REST 契约的中英文 Chrome 测试夹具通过，真实模型和设备检查仍待执行。旧版模型容量和设备服务状态需由后端提供。 |
| M42–M48 | 核对六个保留预告页及 `/memory` 直达。 | 中英文预告文案与规划项通过 HTTP 核对，`/memory` 回首页后转 Trace，无跳转循环。优化 API 预告使用能力描述。 |

### M09 · 普通实验设备执行

本地预览通过普通实验向注册设备下发 OpenCode 用例。设备在配置工作目录新开会话，主 Agent 委派 `explore`，子 Agent 读取本机文件。实验 `923e60c1-5664-4e43-b4a9-bc763db7414f` 的用例 `local-evidence` 读回 100 分，从报告的「查看 Trace」进入 `305aec5b85fe73f998f5a510b7281a07`，其中 11 个 Span 保留主 Agent、委派、子 Agent、模型和读取工具的父子关系。使用真实 OpenCode 进程和本地固定模型响应验证。普通实验的多轮执行与 Benchmark 另按对应场景验收。

本地预览的 WebSocket 复验从注册设备接收完整命令。用例 `local-evidence` 在实验 `6efe880c-fb66-4875-ac45-00379918f15b` 得分 100，报告链接核对 Trace `27aa3ffdb118b9ecbb3912b5b25ed663` 中的 11 个 Span。通过预览网关实际验证握手和空闲心跳。另在两实例的隔离环境核对了已提交命令跨实例推送、未确认时断线重发、旧尝试确认拒绝、当前尝试确认和完成后重放。

## 2026-12-02 · 从现存前端文件反查

以新版 **56 个 `page.tsx`** 为分母。从每个入口顺着组件、状态与 REST 客户端追到旧代码。48 个与固定 `master` 同路径，8 个是拆分或新增路径。下表的旧代码基线为 `3aedcc9ad`。拆分位置沿用原页面功能，确无旧页面的入口按新版功能验收。

浏览器直达检查覆盖 56 个新版入口和 48 个同路径旧版入口。旧诊断详情按原行为跳转到故障页。动态路由包含已有样本和坏 ID 样本，覆盖各自的直达或错误路径。界面内容和完整交互仍以逐项双版结果为准。全站 `layout.tsx`、导航、主题和个人菜单通过 X02 核对，协议回调通过 X01 核对。

本轮生产构建已用 Chrome 复跑 56 个新版入口。模拟观测 REST 返回 401 后，从 Trace 列表和详情点击登录、提交本地账号，再验证列表筛选、页码和每页条数，以及详情的子 Span 与返回条件。预置及自定义评估器的 401 入口均保留页面和版本。浏览器对照 Skill 筛选和版本状态使用固定测试数据。全量单测 499 项通过，1 项 Qoder JetBrains 打包验证跳过。

| 编号 | 新版页面源文件 | master 页面源文件或旧功能位置 | 组件、行为及待验项 |
| --- | --- | --- | --- |
| M31 | [/](../../../apps/web/src/app/page.tsx) | `src/app/page.tsx` | 两边 `app/page.tsx`。都服务端跳 `/trace`，未登录由 Trace 守卫转登录。匿名与已登录链路按会话验收。 |
| M42 | [/accessconfig/channels](../../../apps/web/src/app/accessconfig/channels/page.tsx) | `src/app/(main)/accessconfig/channels/page.tsx` | `ComingSoon` → `FeaturePreviewPage`。直达预告，钉钉/企业微信、Slack 与通用 API 卡片对应，无渠道写入操作。 |
| M40 | [/accessconfig/client](../../../apps/web/src/app/accessconfig/client/page.tsx) | `src/app/(main)/accessconfig/client/page.tsx` | `accessconfig/client/page.tsx` → `ClientInventory`、`ClientRasConfiguration`。设备搜索、在线/离线/解绑状态、翻页、平台标签、RAS 配置保存/恢复/同步均已查源。旧版设备守护进程与恢复/故障注入卡、IP 搜索缺 REST 字段；真机同步与各权限状态待验。 |
| M43 | [/accessconfig/health](../../../apps/web/src/app/accessconfig/health/page.tsx) | `src/app/(main)/accessconfig/health/page.tsx` | `ComingSoon` → `FeaturePreviewPage`。直达预告，连通探测、延迟失败率、可用性历史三卡对应。设备健康在客户端页单独核对。 |
| M39 | [/accessconfig/install](../../../apps/web/src/app/accessconfig/install/page.tsx) | `src/app/(main)/accessconfig/install/page.tsx` | `accessconfig/install/page.tsx` 与 `AutoGenInstallCard` → `ClientInstall`、`AccessConfigShell`。对照框架与系统选择、安装命令、复制、多种接入说明、右栏密钥及状态；新版端点和产物来自安装 REST。不同系统/框架的下载、令牌过期和右栏真实联动仍需双版，不以同一 shell 认定安装成功。 |
| M44 | [/accessconfig/webhooks](../../../apps/web/src/app/accessconfig/webhooks/page.tsx) | `src/app/(main)/accessconfig/webhooks/page.tsx` | `ComingSoon` → `FeaturePreviewPage`。直达预告，签名、路由、重试与限流三卡对应，无 Webhook 编辑流程。 |
| M02 | [/agents](../../../apps/web/src/app/agents/page.tsx) | `src/app/(main)/agents/page.tsx` | 旧页 AgentCard → `AgentOverview`。平台、时间、Agent 归属、父子类型、排序及条件标签逐项查源。旧页有示例或回退状态及版本，真实状态、版本及父 Agent 展示仍有数据口径差异。 |
| M34 | [/config/accounts](../../../apps/web/src/app/config/accounts/page.tsx) | `src/app/(main)/config/accounts/page.tsx` | `config/accounts/page.tsx` → `AccountManagement`、`AccountProvisioning`。用户名/状态/创建时间、批量导入与下载模板、审批提示、重置与停用使用新版管理员 REST。旧应用用弹窗，新版重置/停用为行后操作区；旧页本身未发现搜索框，计划中的搜索不宜算缺项。真实账号权限与写入需在隔离账号验。 |
| M35 | [/config/password](../../../apps/web/src/app/config/password/page.tsx) | `src/app/(main)/config/password/page.tsx` | `config/password/page.tsx` → `PasswordSettings`、`PasswordForm`。区分首次/重置设置与正常改密，恢复旧版标题与解释，保留新版密码接口和回跳校验。中英文 Chrome 模拟 REST 验证指引、正常模式旧密码字段和设置模式无旧密码字段。提交策略、外部身份和窄屏仍待双版。 |
| M28 | [/config/skills](../../../apps/web/src/app/config/skills/page.tsx) | `src/app/(main)/config/skills/page.tsx` | 旧入口重导出 `/skills` 的管理模式，`SkillRegistry` 提供上传/生成/同步模式。`SkillLibraryCatalog` / `SkillLibraryActions` 经 Skill 库 REST 提供筛选、上传、ZIP、版本、激活及删除，企业同步由现有开关决定。分类当前自由文本，旧版是候选筛选。后端当前结果不足以确定全量分类，版本细节及真实角色需同源验证。 |
| M01 | [/dashboard](../../../apps/web/src/app/dashboard/page.tsx) | `src/app/(main)/dashboard/page.tsx` | 旧版看板 → `FleetTrends`、`FleetDrilldown`。默认周窗口、趋势与钻取页签、可靠性过滤、故障处置图和 Agent 抽屉都有对应组件。时延和聚合口径仍按同一真实故障样本核对。 |
| M12 | [/dataset](../../../apps/web/src/app/dataset/page.tsx) | `src/app/(main)/dataset/page.tsx` | `AgentDatasetCenter` → `DatasetCatalog`。同类筛选仅更新列表，支持搜索、JSON/CSV/JSONL 入口、行内编辑和 Trace 草稿恢复。筛选后的列表分页与删除恢复均有对应代码，仍缺四类同源数据实测。`evaluation/datasets`、生成及删除 REST。 |
| M13 | [/dataset/[id]](../../../apps/web/src/app/dataset/[id]/page.tsx) | `src/app/(main)/dataset/[id]/page.tsx` | `DatasetItemsPage` / CSS → `DatasetItems` / `DatasetItemDialogs` / CSS。字段、用例表、导入、新增、草稿与只读版本、故障模式对应。新工作区支持 `revision` 和 `case`。旧 `version=<UUID>` 缺版本 ID 映射，已有数值版本和 Case 定位有单独证据。数据集版本、草稿、发布及故障模式 REST。 |
| N03 | [/dataset/generate](../../../apps/web/src/app/dataset/generate/page.tsx) | `src/app/(main)/dataset/page.tsx` 内原功能 | `AgentDatasetCenter` 的 `TraceDatasetFlow` → `DatasetGeneration`。列表仍可在模态框启动。直达页保留返回列表，支持 `datasetId` 恢复、失败处理和归档跳转。待同源 Trace 跑完整生成与取消分支。数据集 `generations`、进度及归档 REST。 |
| N02 | [/dataset/new](../../../apps/web/src/app/dataset/new/page.tsx) | `src/app/(main)/dataset/page.tsx` 内原功能 | `AgentDatasetCenter` 的定义弹窗 → `DatasetWorkspace mode=create` / `DatasetDefinitionDialog`。拆分路由自动打开定义对话框，关闭返回列表，保存进入用例页。业务类型、必填定义和仅列表筛选相互独立，待双版核对键盘退出及错误。`evaluation/datasets`。 |
| M30 | [/diagnosis-runs/[runId]](../../../apps/web/src/app/diagnosis-runs/[runId]/page.tsx) | `src/app/(main)/diagnosis-runs/[runId]/page.tsx` | 旧页跳 `/fault?runId=` 后渲染 `DiagnosisRunPanel` → `DiagnosisRunView`。进度、错误重查、Case/Trace 证据入口及优化草稿。恢复报告 401 时登录后回原 runId、筛选和原执行；中英文模拟 REST 的 Chrome 检查通过。新版仅 Case 快照支持重新发起，独立报告的取消/重跑缺现有契约。 |
| N08 | [/diagnosis-runs/debug](../../../apps/web/src/app/diagnosis-runs/debug/page.tsx) | `src/app/(main)/fault/page.tsx` 内原功能 | `/fault` 内嵌 `AgentDebugCard` → `DebugWorkbench`，执行详情另有 `AgentDebugPanel`。新版独立页支持单次/灰度、Skill 版本、任务状态和历史，执行详情保留核验和流程证据。拆分入口的回跳、历史持久化、真实任务和错误路径仍需浏览器验收。 |
| N07 | [/diagnosis-runs/new](../../../apps/web/src/app/diagnosis-runs/new/page.tsx) | `src/app/(main)/trace/page.tsx` 内原功能 | 旧 Trace 和 `/fault` 行内诊断操作 → `DiagnosisForm`。独立页保留预选 Trace、证据类型、创建后跳报告、空态和 401 返回目标。表单布局与旧行内流程存在拆分差异，未操作真实创建与异常恢复。 |
| M16 | [/evaluation/[id]](../../../apps/web/src/app/evaluation/[id]/page.tsx) | `src/app/(main)/evaluation/[id]/page.tsx` | 同名旧入口 → `EvaluationRedirect`。旧按评估单定位 Skill/版本；新版读取对应版本后替换至 `/skill-eval?...&view=static`，保留登录回跳及缺少关联反馈。有效/无权/坏 ID 还未同源逐种点击。`evaluation/...` 详情 API。 |
| M08 | [/experiments](../../../apps/web/src/app/experiments/page.tsx) | `src/app/(main)/experiments/page.tsx` | `src/app/(main)/experiments/page.tsx` → `ExperimentWorkspace` / `ExperimentList`。9 列、新建、空态、行内改名及页底分页已在源码对应。旧版实时监听标记依赖 `watch_active`，新版实验列表摘要没有相同状态。真实翻页边界和运行中取消仍分开验。现有 `evaluation/experiments` 列表和实验管理 REST。 |
| M10 | [/experiments/[id]](../../../apps/web/src/app/experiments/[id]/page.tsx) | `src/app/(main)/experiments/[id]/page.tsx` | `eval/ExperimentDetail` → `ExperimentWorkspace` / `ExperimentManagement` / `BenchmarkResultView`。汇总、评分拆分、A/B 组、评论、停止和追加用例组件存在。新版用例独立 REST 通过游标推进，旧版数字页深链无法直接对应。Benchmark 运行进度和产物在同类数据未双跑。普通报告、管理、基线与 Benchmark REST。 |
| M11 | [/experiments/[id]/cases/[caseId]](../../../apps/web/src/app/experiments/[id]/cases/[caseId]/page.tsx) | `src/app/(main)/experiments/[id]/cases/[caseId]/page.tsx` | `eval/ExperimentCaseDetail` → `ExperimentCaseDetail` / `ExperimentCaseScoreCard` / `ExperimentCaseDiagnosis`。返回报告保留 `casePageSize`，401 保留选中 Case 的回跳，结果、人工分、诊断、Trace 入口和回退源码已核。真实异常重评、诊断和 Benchmark 分支仍待双版。用例明细、反馈、重试、诊断 REST。 |
| M09 | [/experiments/new](../../../apps/web/src/app/experiments/new/page.tsx) | `src/app/(main)/experiments/new/page.tsx` | `eval/ExperimentWizard` → `ExperimentForm` / `BenchmarkExperimentForm`。`datasetId/reuseFrom` 入口、四阶段、默认名称、必选 Agent、7 天时间及标签、手选评估器均已核对。普通真实设备用例有已保存联调证据。单项评估器执行设置、多轮及真实 Benchmark 仍有差异或待实测。`evaluation/execution-targets`、datasets、experiments 及 Benchmark。 |
| M29 | [/fault](../../../apps/web/src/app/fault/page.tsx) | `src/app/(main)/fault/page.tsx` | `fault/page.tsx` 内列表、`AgentDebugCard` 与对话 → `FaultHistory`、`FaultExecutionDetail`。个人/异常默认值、Agent/Skill/框架/时间筛选、数字分页、链路树、节点引用和对话历史已对照。新版沿现有 REST 读取执行、Trace 和诊断会话。列表/详情的登录提示仍可能丢失筛选或执行定位，模型对话、能否停止以及窄屏未双版实测。 |
| M32 | [/login](../../../apps/web/src/app/login/page.tsx) | `src/app/login/page.tsx` | `login/page.tsx` → `SessionLogin`。对照账号密码、组织/IDaaS、错误、首次设置和安全回跳；新版模式由 REST 返回且会话凭据使用 Cookie，旧版依赖客户端 AuthContext。外部登录和已停用账号需真实部署验。 |
| M45 | [/memory](../../../apps/web/src/app/memory/page.tsx) | `src/app/(main)/memory/page.tsx` | 旧客户端 `router.replace('/')` → 新版 `redirect('/')`。两边最终回首页及 `/trace`，重定向从浏览器移到服务端。 |
| M14 | [/metrics](../../../apps/web/src/app/metrics/page.tsx) | `src/app/(main)/metrics/page.tsx` | `MetricsPageClient` / `EvaluatorsCenter` / 旧 `SingleExecutionMetrics` → `EvaluatorLibrary` / 预置、自建及 `SingleExecutionMetrics`。`taskId` 继续选择单执行评分页，常规页保留两侧页签与筛选状态。新页从存档读取量化指标和评分回执，旧自由文本判定的全部字段未能逐项确认。评估器注册、评估结果、历史执行 REST。 |
| N04 | [/metrics/config](../../../apps/web/src/app/metrics/config/page.tsx) | 旧评测配置位于 `src/app/api/eval/config/`，固定基线无同名页面 | 固定基线有 `src/app/api/eval/config/*` 旧接口，未发现同名实体页 → `EvaluationConfigWorkspace`。新版独立入口包括上传、配置状态、失败重解析、路由回填。记录为新增界面，按功能契约核对，不能按不存在的旧页面验像素。`evaluation/config` 和配置状态 REST。 |
| M15 | [/metrics/evaluators/[id]](../../../apps/web/src/app/metrics/evaluators/[id]/page.tsx) | `src/app/(main)/metrics/evaluators/[id]/page.tsx` | 同名入口 `AssetVersionPicker` 与代码/LLM 编辑区 → `EvaluatorDetail` / `CustomEvaluatorDetail`。恢复旧版独立顶栏和 401 登录回跳语义，保留对应预置/自定义和选定版本。旧版自建版本与配置编辑有对应新 REST。预置版本独立详情当前以注册描述/元信息为主，历史版本或内置配置可编辑性仍是具体差异。预置注册列表与自建 `user-evaluators/{id}/versions`。 |
| M36 | [/modelconfig](../../../apps/web/src/app/modelconfig/page.tsx) | `src/app/(main)/modelconfig/page.tsx` | 两边 `modelconfig/page.tsx`。同样服务端转 `/modelconfig/registry`；真正的配置和保存见 M37、M38。 |
| M37 | [/modelconfig/registry](../../../apps/web/src/app/modelconfig/registry/page.tsx) | `src/app/(main)/modelconfig/registry/page.tsx` | `ModelConfigManager`、`ModelPricingManager` → `ModelRegistry`、`RegisteredModelEditor`、`ModelPricingEditor`。已对照模型卡、提供方选项、默认地址/数量、单项/全量连接检测和单价。旧版 32 项上限没有对应契约，显示实际数量；外部模型连接、定价和权限需实际验。 |
| M38 | [/modelconfig/web-search](../../../apps/web/src/app/modelconfig/web-search/page.tsx) | `src/app/(main)/modelconfig/web-search/page.tsx` | `WebSearchConfig` → `WebSearchSettings`。对照启停、提供方、Tavily 密钥、当前状态和工具说明；新版只读取密钥配置标记，并用现有模型设置 REST 保存。真实密钥与联网调用需实测。 |
| M04 | [/observe/collaborations](../../../apps/web/src/app/observe/collaborations/page.tsx) | `src/app/(main)/observe/collaborations/page.tsx` | 旧 `CollaborationExplorer` → 新 `CollaborationExplorer`。列表、游标更多、刷新、原生 Trace 参数和空态组件已查源。真实协作权限与不同来源数据分开验证。 |
| M05 | [/observe/collaborations/[collaborationId]](../../../apps/web/src/app/observe/collaborations/[collaborationId]/page.tsx) | `src/app/(main)/observe/collaborations/[collaborationId]/page.tsx` | 同用旧 `CollaborationExplorer` → 新 `CollaborationExplorer`、`CollaborationGraph`。缩放、重置、事件与节点选择、证据与原文及返回列表已对应。已有真实 MCTS 协作图点击证据，缺原文、权限和重关联分支仍待逐项实测。 |
| M46 | [/optapi](../../../apps/web/src/app/optapi/page.tsx) | `src/app/(main)/optapi/page.tsx` | `ComingSoon` → `FeaturePreviewPage`。直达预告。旧第一卡是拟议 `GET /api/v1/optimal-paths` 的静态文案，新版显示能力名称。路径不是在用接口，保留为已知文案差异。 |
| M17 | [/quality](../../../apps/web/src/app/quality/page.tsx) | `src/app/(main)/quality/page.tsx` | 同名旧页 `/components/quality/` → `QualityInsights` / `QualityTrendChart`。总评、分析、问题、趋势、过程、执行 6 个区域锚点俱在。时间桶可切到对应执行并进入 Trace，缺值、低样本和时窗边界仍需同源数据验证。`evaluation/quality` REST。 |
| M33 | [/quickstart](../../../apps/web/src/app/quickstart/page.tsx) | `src/app/(main)/quickstart/page.tsx` | `quickstart/page.tsx` → `QuickstartGuide`。五阶段标签、左右栏建议和能力卡布局对应；旧页仅保存临时选中阶段，新版共享 `/v1/platform/guide` 钩子保存步骤/完成状态。失效会话、保存失败、账号切换与布局仍待双版。 |
| M47 | [/security](../../../apps/web/src/app/security/page.tsx) | `src/app/(main)/security/page.tsx` | `ComingSoon` → `FeaturePreviewPage`。风险评估、注入防护、策略管理预告和说明对应，无策略编辑入口。 |
| M22 | [/skill-detail](../../../apps/web/src/app/skill-detail/page.tsx) | `src/app/skill-detail/page.tsx` | `src/app/skill-detail/page.tsx` 内联版本、配置、诊断、Trace 和命中证据。`SkillLibraryDetail` / `SkillVersionInspection` 经 Skill 库按名和版本读文件、日志、版本统计及现有诊断链接。已有版号和历史入口。旧预期/实际版本、归因计数和命中 Skill 的细项不可用旧数据契约直接补齐。 |
| M18 | [/skill-eval](../../../apps/web/src/app/skill-eval/page.tsx) | `src/app/(main)/skill-eval/page.tsx` | `src/app/(main)/skill-eval/page.tsx` 内联 Skill/版本选择、总览、静态结果、用例分析/A/B 视图。`SkillEvaluation`、`SkillEvaluationOverview`、`StaticEvaluationPanel` 使用 Skill 库、专项静态结果及评测资产 REST。有效 `skill/version/view=static` 保留，`view=gray` 及 `view=trace` 分别转独立路由。旧静态报告历史和关闭动作缺完整契约。真实同源报告、错误历史 ID 尚需复验。 |
| N05 | [/skill-eval/batch](../../../apps/web/src/app/skill-eval/batch/page.tsx) | 新版独立入口，固定基线无可达旧页面 | 旧 `/skill-eval/_batch/page.tsx` 的 `BatchEvaluation` 在私有目录，旧 `view=batch` 已移除。新 `BatchEvaluation` / 评测批量 REST，选择记录或数据集执行、编辑任务、启停、结果、继续评分。属独立新入口。与旧私有工具的混合条目及权限仍需分别验证。 |
| M19 | [/skill-eval/grayscale](../../../apps/web/src/app/skill-eval/grayscale/page.tsx) | `src/app/(main)/skill-eval/grayscale/page.tsx` | `src/app/(main)/skill-eval/grayscale/page.tsx` → `components/eval/GrayscaleEvaluation`，数据集、评估器、对照版本、历史抽屉和单 Case 结果。`GrayscaleEvaluation` / `GrayscaleSetup` 接专项 REST，保留版本和样本、运行命令、结果与 Trace 链接。新历史是任务选择框，旧版抽屉有编辑中的未保存草稿语义、历史选择及更详细的分组图。真实性能和异步完成未验证。 |
| N06 | [/skill-eval/trajectory](../../../apps/web/src/app/skill-eval/trajectory/page.tsx) | `src/app/(main)/skill-eval/page.tsx` 内原功能 | 旧 `/skill-eval?page=…&view=trace` 的用例分析及任务历史，使用 `ExecutionRecordsTable` 和 `EvalTaskPicker`。新 `TrajectoryEvaluation` 经轨迹批次、实验管理、观测和分析匹配 REST，旧 `taskId/caseRunId` 由 M18 入口转换为新 `taskId/runId`。已核对两种来源、出现错误、启停、追加、重跑入口。自动观测及旧深链同源确认仍待实测。 |
| M20 | [/skill-eval/trigger/[skillName]](../../../apps/web/src/app/skill-eval/trigger/[skillName]/page.tsx) | 旧入口内联 Skill、版本联动选择，合法 URL 版本优先，否则用该 Skill 的活动版本。按版本展示运行历史。`TriggerEvaluation` 接触发集草拟、导入、编辑、运行和结果 REST；存在库按名读取 Skill 真实版本的接口。已恢复从实际版本选择；有效 URL 版、活动版、非法版回退、切换后历史请求与 URL 同步，以及刷新后的版本保留，均经 Chromium 固定数据回归验证。当前 REST 只接受正版本号；旧跨 Skill 切换、折叠区和执行诊断仍有差异。 |
| M24 | [/skill-generator](../../../apps/web/src/app/skill-generator/page.tsx) | `src/app/(main)/skill-generator/page.tsx` | 旧页面内联会话抽屉、Monaco、可调尺寸三栏，模型、场景、联网按钮及清空当前对话。`SkillGenerator` / `SkillGeneratorAttachments` / `SkillGeneratorFiles` 复用会话、流式执行和文件 REST，保留模型、场景、联网、编辑和发布。当前会话选择表现为下拉。清空当前对话并保留历史缺独立契约，编辑器、栏宽保存和真实模型联动仍需对比。 |
| M25 | [/skill-history](../../../apps/web/src/app/skill-history/page.tsx) | `src/app/(main)/skill-history/page.tsx` | 旧页面按 Skill 名取观测数据，时间倒序、八列表格，点击行开启 TraceDrawer。`SkillHistory` / `SkillExecutionDrawer` 通过执行历史 REST 按 Skill、executionId/taskId 定位，保留状态、分数及 Agent 状态徽标。新 REST 为游标页，原页头计数是已返回数，翻页时新版显示当页条数。旧版缺耗时等字段时表现需同源确认。 |
| M26 | [/skill-opt](../../../apps/web/src/app/skill-opt/page.tsx) | `src/app/(main)/skill-opt/page.tsx` | 旧页面及 `_FilePreview`，左侧搜索、选定 Skill、版本和右侧预览独立保留。`SkillOptimizationCatalog` / `SkillOptimizationFilePreview` 走优化 REST 读目录、选中版本和懒加载文件。筛选目录时保留已选优化目标和版本，已用 Chromium 固定数据复验。分页为新版游标。 |
| M27 | [/skill-opt/[name]/[version]](../../../apps/web/src/app/skill-opt/[name]/[version]/page.tsx) | `src/app/(main)/skill-opt/[name]/[version]/page.tsx` | 旧页面与 `_FileDiff`，按名与版进入、选文件、问题/对话及候选对比。`SkillOptimizationWorkspace` / `SkillOptimizationSessions` / `SkillCandidateRecords` 经优化 REST 处理版本、预览、方案、重测和发布。新版预览可收起，候选和外部验证字段已查。运行时绑定、历史候选、真实发布和返回未做本轮实测。 |
| M48 | [/skill-release](../../../apps/web/src/app/skill-release/page.tsx) | `src/app/(main)/skill-release/page.tsx` | 旧 `ComingSoon` 的发布预告与规划文字。`FeaturePreviewPage feature="skill-release"` 预告，无业务 REST。旧发布预告对应，前轮验证双语入口。真实发布继续从生成/优化/工作台。 |
| M23 | [/skill-workbench](../../../apps/web/src/app/skill-workbench/page.tsx) | `src/app/(main)/skill-workbench/page.tsx` | `src/app/(main)/skill-workbench/page.tsx` → `SkillWorkbenchShell`，会话深链、绑定来源、左右工作区、调试评测。`SkillWorkbench` 经工作台/Skill 库 REST 管会话、上传文件、正式资产绑定、发布、视图和任务记录。已查 `sessionId` 选择及嵌入视图，真 Agent 挂附件、保存/恢复流、证据回读仍待同样样本实测。 |
| M21 | [/skills](../../../apps/web/src/app/skills/page.tsx) | `src/app/(main)/skills/page.tsx` | `src/app/(main)/skills/page.tsx` → `SkillWorkbenchShell` 或管理模式 `SkillRegistry`。默认 `SkillWorkbench`，`openSkillId` 查询进入 `SkillLibraryCatalog`。工作台/目录各走现有 REST。旧 UUID 可打开对应管理资产，新仅开启目录。新版 REST 以名称寻址，此轮无法稳定解析旧 UUID。 |
| M03 | [/trace](../../../apps/web/src/app/trace/page.tsx) | `src/app/(main)/trace/page.tsx` | 旧版页内列表及 `TraceFilterBar` → `TraceSearch`、`TraceFilterBar`、`TraceListTable`。统计、快捷和高级筛选、列宽与列显隐、底部分页、三项操作都有对应代码。会话中途失效的重登入口已补列表筛选和页码，详情见 N01。候选计数和普通实验评分回链仍缺对应 REST 字段。 |
| N01 | [/trace/[traceId]](../../../apps/web/src/app/trace/[traceId]/page.tsx) | `src/app/(main)/trace/page.tsx` 内原功能 | 旧 `/trace` 页内会话详情 → `TraceWorkspace`、`TraceTimeline`、`TraceSpanDetails`。运行中刷新、父子链路、标签、导出及回流入口已查源。会话中途失效后保留子 Span 和返回列表筛选。已有真实 OpenCode 父子 Trace 联调证据，原始输入逐字段比对仍依赖同源采集。 |
| M41 | [/usage](../../../apps/web/src/app/usage/page.tsx) | `src/app/(main)/usage/page.tsx` | `UsageOverview`、`UsageFeatureDrawer` → `UsageAccessGate`、`UsageOverview`、`UsageFeatureDrawer`。管理开关、时间窗、用量趋势、排序、功能明细下钻已对照，走管理员用量 REST；需以相同事件验证统计口径、非管理员和关闭开关。 |
| M06 | [/version-analysis](../../../apps/web/src/app/version-analysis/page.tsx) | `src/app/(main)/version-analysis/page.tsx` | 旧版页内 Trace 标签和实验资产两个来源 → `VersionAnalysis`、`VersionWorkspaceTabs`。Trace 标签筛选、版本对比—详情—Trace 下钻、摘要和导出已查源。旧实验资产来源缺相应查询，覆盖率与分数口径需同样本比较。 |
| M07 | [/version-management](../../../apps/web/src/app/version-management/page.tsx) | `src/app/(main)/version-management/page.tsx` | 旧版版本、业务标签两个分组 → `VersionManagement`。同前缀新增、编辑、删除反馈和使用次数已对应。旧创建时间缺字段，仍需核对已关联标签与权限限制。 |


## 2026-12-02 · 双版交互和统一回归

旧版继续固定在 `3aedcc9ad`。同源 Skill 使用相同正文和嵌套文件分别登记；普通实验、账号、诊断和用量按实际可用样本验收。涉及写入时使用独立验收资产或隔离数据库。

| 分项 | 实际结果 | 剩余差异及条件 |
| --- | --- | --- |
| M01–M07、N01 · 观测与版本 | 新版实际读取 29 条 Trace，切换每页 20/50，第二页读取 9 条，进详情后返回第 2 页并保留范围，分析跳到原执行。数值区间筛选、无数据与重置、父子 Trace 打开已实测。精确时间弹窗用 Escape 退出后保持筛选，仪表盘可选七个分区，实测绑定版本标签并从版本分析找到本轮 OpenCode Trace。旧版用同源 Trace 验证工具和返回。新版 Agent 概览、看板、版本管理和协作图的 401 回跳已修，最终构建用模拟 REST 401 校验六种入口，含按协作 ID 和按 Trace ID 的图。 | 普通实验评分的 Trace 回链、动态筛选候选及计数、Agent 实际状态及版本来源、版本分析的「实验资产」缺少现有查询支持。仪表盘统计和 Trace 采集字段仍需同源逐值核对。 |
| M08–M17、N02–N04 · 实验、数据集与评估器 | 双版普通实验走到第四步，新版用真实 OpenCode 父子 Trace 创建评分实验 `1e6b9cb7-86a3-493e-bb17-347f76a76829`，读回 100 分。两版四类数据集筛选均留在列表，新建菜单已恢复旧中文文案。新版 Case 弹窗用实际滚轮验证只滚弹窗，已有可滚动背景在容器触底后仍保持原位。实验、预置、自建评估器分页实际位于窗口底部，自建分页用隔离数据。修复报告在删除末页唯一 Case 时滞留空页，以 21 条隔离用例复现失败并通过修复后回前一页的检查。 | 列表缺实时监听状态，普通评估器缺部分执行参数与动态分值策略。旧报告数字页、旧评测集版本 UUID 缺映射。保留旧报告入口后，尚未覆盖真实 Benchmark 设备环境及历史数据集版本、导入和生成的双版样本。 |
| M18–M28、N05–N06 · Skill | 双版各完成 8 组浏览器操作。相同资产在优化目录选同版本、打开嵌套文件，筛选和空结果均保留当前目标。验证触发版本与历史、目录搜索与取消、工作台创建并绑定、重开历史会话和错误深链。 | 旧 Skill UUID 在旧版打开抽屉，新版仅进目录，缺旧 ID 映射。旧静态空态展示六项分析标准，新版主要展示提示。新版工作台绑定前需先预览。真实静态评测输出、优化发布和关联执行历史仍需对应运行样本。 |
| M29–M41、N07–N08、X02 · 诊断与平台 | 修复故障历史、执行详情和会话历史的登录回跳。实际归档异常 Trace、创建诊断报告、返回原执行并重登恢复报告。真实隔离账号验证本机 HTTP 登录、初次设置密码、本人改密、普通用户权限，以及本机 HTTPS 上的管理操作。模型表单、Web Search 保存和停用、用量明细实际操作。双版均检查 390px 下 13 页的导航、语言和主题。 | 旧版同宽侧栏仍占 220px，新版默认收起。账号重置和停用的旧版弹窗与新版页内区块不同。外部身份提供方、真实第三方模型与搜索、真实设备 Debug 和 RAS 同步未在本机统一验收。 |

统一构建的 Chrome 直达检查覆盖 56 个新版入口。旧版 48 个同路径入口沿用已复验的直达清单。生产构建及 `npm run check:types` 通过，`npm test` 为 499 项通过、1 项 Qoder JetBrains 打包跳过。双实例隔离系统测试覆盖 14 项 Trace 写入与恢复，真实 PostgreSQL / ClickHouse 的观测搜索、标签和看板统计单独复验通过。零样本监听、Benchmark 注册设备和产物归档夹具，以及双实例设备命令租约、收件及终态去重也通过。本机曾出现启动或请求超时，改为串行重跑后观测索引套件通过。 完整普通实验双实例套件用 `node --import tsx --test` 和真实 OpenCode 二进制复跑 18 项全过，覆盖已完成用例的断点恢复、WebSocket 跨实例补发、收件确认，以及重复任务不再次调用模型或工具。

在统一构建中重新注册本机设备，通过 WebSocket 派发一次真实 OpenCode 普通实验。运行使用本地固定模型应答，进程实际从本机目录由 `explore` 子 Agent 调用 `read`。报告 `7e95312f-fe55-43ed-a284-a6e960f38e92` 得 100 分，Chrome 从报告跳到 Trace `d83070840eef3f2f7d24d82f5f13acdb`，归档的 11 个 Span 包含委派、子 Agent 和工具。通过使用另一台独立注册身份，确认网关升级后可以收到空闲心跳。


### 同一用例从评测到 Skill 复测

在双实例隔离环境，给已登记的 `order-status` v2 构造一条带失败 Skill Span、版本内容摘要和实际输出的 Trace。用例 `order` 的初始评分为 0。对这条评分发起用例诊断，报告同时引用原评分、原 Trace 和可校验的 Skill 版本。选中该发现后生成优化草案，候选保留同一个来源实验，通过 OpenCode 执行复测，基线 0 分、候选 100 分。复测使用本地固定模型应答。Chrome 使用新版生产页面和隔离 REST，从同一用例点击「用例诊断」，预览后发起诊断，在报告生成并打开优化草案，验证来源实验一致，再点「复测」并读到 0 分和 100 分。原预览的 100 分父子 Agent 样本记录的是 Agent 和工具调用，用于评测和 Trace 验收。



### 继续对齐的实现与复验

- **评测集。** 双版分别导入同结构的两条多轮 JSONL 样本，均拒绝错误文件。实际查看旧版 UUID 和新版数值修订对应的只读历史。新版从 14 条候选 Trace 中发布 2 条用例，刷新进度仍可恢复。生成表单按旧版顺序展示平台、Agent、时间范围与上限，并拦截空名称和非 1–500 的整数上限。最终预览使用原失败任务复验，直接返回列表保留任务，主动清理时调用已有 DELETE，回配置保留名称和上限。
- **Skill 评测。** 静态评测页恢复旧版六项分析标准及开始扫描、重扫、进入同版本优化页。最终预览中英文和窄屏实测通过，两次静态扫描返回结构与安全分数、保留两条历史。另四项标明超出当前扫描范围。
- **账号管理。** 重置密码和停用恢复模态确认。390px 宽度的候选生产页经隔离 HTTPS 测试，验证初始焦点、Escape、取消、接口拒绝、提交期间保持弹窗和成功后刷新。已有真实账号管理操作沿用上轮隔离 REST 证据。
- **OpenCode 调试和 RAS。** 实际 OpenCode 单次与 A/B 完成，可在另一实例读回对比历史。空结果按失败处理，执行记录内诊断跨实例取消后迟到结果不入报告。RAS 配置实际经 CLI 在 macOS 写入，在 Linux arm64 的隔离容器验证重复快照与校验和错误；跨实例 `written`、协议层 `loaded` 和禁止状态倒退均通过。
- **统一复验。** 更新后的生产构建浏览器复跑 56 个现存入口。类型检查和组织登录/OIDC 的本地 TLS 集成验证通过。全量单测 499 项通过，1 项 Qoder JetBrains 打包用例跳过。

### 继续对齐的边界

官方 Benchmark 真机只影响该环境的验收。普通评测、诊断和 Skill 优化已有同一用例的闭环证据，下列事项可继续独立处理。

| 剩余项 | 已确认的依赖或方案 |
| --- | --- |
| 实验列表实时监听 | 已恢复。列表摘要和报告页使用相同的 `watchMode` 语义。详情见 2026-12-03 复验。 |
| 普通实验执行设置 | master 普通向导可设 Agent 并发与超时，LLM 评估器可按全局或逐项配置单次超时与重试，部分确定性评估器还有匹配选项。当前计划固定默认执行超时，评估器引用只有 `key` 与 `version`。需要先评审可选计划字段、已有实验默认值和实际执行归属。普通向导未观察到单独的「动态分值／最大分值」控件。 |
| Trace 的普通评测结果回链、版本分析的实验资产 | Trace 页目前只能从轨迹评测结果定位。这两项需要评测模块提供有权限的结果查询及版本聚合。需确认同一 Trace 多次评分时的选取规则，以及报告中的 Agent、版本、用例和覆盖率口径。 |
| 旧评测集和 Skill UUID 深链 | 需要旧库中实际 UUID 与新版数据集修订号、Skill 名称的对应关系。保留旧链接要确定哪些部署存在历史资产、映射生成与升级策略。新版数值修订和 Skill 名称深链可用。 |
| Debug 元数据和 RAS 自动加载 | 独立 Debug 已恢复 Session ID。当前 OpenCode CLI 输出中尚未找到可靠的 Token 用量来源，调试结果仍缺 Trace 回链。RAS 已确认实际设备 CLI 写文件，当前已登记的客户端没有运行时自动加载及发送 `loaded` 回执的接线，需按各支持运行时实测。 |
| 外部部署验收 | 本地 TLS 的组织账号及 OIDC 授权、跨实例回调和一次性状态复验通过。对接真实企业 IdP、远端模型或搜索供应商，需要对应测试租户、可用端点及授权。 |


### 2026-12-03 · 实验列表监听复验

普通实验列表在执行状态旁恢复「监听中」。现有列表 REST 的 `listSummary.watchMode` 使用报告页同一数据库谓词。列表一次查询读取当页的监听状态，并复用列表已有的五秒刷新。草稿、结束监听的实验和旁观账号各保持正确状态。

双实例隔离测试先复现列表缺少该字段，再验证草稿、零 Trace 启动、读回评分后继续监听、另一账号看不到原实验、以及停止后标记清除。生产构建的 Chrome 使用独立的零 Trace 实验，验证页面保留打开时标记自动出现、初始作业结束仍保持，并在停止后自动消失。组件复验覆盖可重试 503 后继续读取，停止监听后撤下徽标，以及不可重试 401 后结束轮询。新增的是现有列表响应字段，使用原监听存储。

### 2026-12-03 · OpenCode 调试会话标识

OpenCode 适配器通过 Core 可选字段返回已校验的 `sessionId`。调试工作台沿已有 REST 字段展示单次和 A/B 结果，并从保存的对比历史读回。无需迁移数据库。

隔离双实例测试使用真实 OpenCode v2.0.32 和本地模型响应夹具。单次与 A/B 的三次执行分别返回不同的 Session ID，另一实例读回结果，保存的对比历史保留服务端的两个 Session ID。用量探针确认模型响应包含非零用量，但同版 CLI 的 JSON 输出未暴露该数据。本轮不据此填充 Token 数或推导 Trace ID。

## 执行安排

1. **固定旧版样本。** 用独立源码目录运行基线。旧版在基线目录使用其 `scripts/develop_start.sh`。新版按[模块联调说明](../../../docs/zh/how-to/platform/refactor-module-boundaries.md)使用隔离 PostgreSQL 和 ClickHouse，前后端用独立端口。为两版准备相同业务样本、角色、语言、时区及浏览器尺寸，记录开关、模型和设备状态。`2026-12-01` 的新版预览结果可当回归样本，不能代替旧版证据。
2. **按批次逐项验。** 第一批先做 M02、M03、N01，再做 M01 和 M04–M07。其后按第二至第五批执行，再核查直达兼容、退出范围、全站导航和回调。每个入口至少验证一条正常路径和一个关键边界。对动态路由另测错误 ID 或越权。对精确时间、页码、标签、账号或保存操作检查刷新和返回。
3. **分别记录界面和行为。** 同样的窗口看首屏、展开状态、表格工具栏、表单和弹窗。操作后核对数据、状态、落点和反馈。旧链接需检查参数、页面及返回位置。API 字段名、路由和内部组织可以不同，资源身份、权限、成功条件、错误及重试语义要能对应。
4. **联调真实数据。** 用 OpenCode 在两套隔离环境生成同类 Trace。准备主 Agent/子 Agent、成功/失败、两种来源、已评测/未评测等可区分的样本。评测用固定数据集版本，验证已有 Trace 评分和勾选用例执行。真机 Benchmark、外部登录、企业同步等按部署实际能力执行。使用测试替身的项标记数据来源和覆盖边界。
5. **先评审影响接口的差异，再实现修复。** 同一批先指出可原样修复的界面问题、需要补接口或真实数据的缺口、需要产品决定的交互差异。先复用已有模块契约，按[主方案](Agent-Insight前后端重构方案.md#3-模块接口怎么设计)校验模块归属。新增路由、数据模型及跨模块改动按仓库评审流程处理。每次修复后回到原页面和原样本复验。
6. **模块签收。** 只有该批页面和子界面全部有结果，且差异有修复验证或批准依据，才结案。界面验收记录和 REST/Core 验收记录可相互引用，浏览器能打开、构建通过、单测通过各自仅代表那一层通过。

### 验证入口

| 检查 | 命令或入口 | 签收证据 |
| --- | --- | --- |
| 原版路由盘点 | `git ls-tree -r --name-only 3aedcc9ad23453e53fb43d6d1b96f902528199c6 src/app` | 每个 `page.tsx` 恰好一条 M 记录，私有目录单列，回调单列。用旧侧栏、页签、相邻页面及文档核对入口。 |
| 新版路由与路径 | `rg --files apps/web/src/app`，筛出 `page.tsx` | M 表有效映射和 N 表合计覆盖当前新版全部 56 个页面文件。能点到相关组件和新契约。 |
| 代码和契约 | `npm test`、`npm run check:types`、`npm --prefix apps/web run build` | 测试/类型/生产构建结果。记录真实失败或环境限制。 |
| 观测集成 | `node --import tsx --test test/ST/observation-multi-instance.test.mjs test/ST/observation-indexed-no-mock.test.mjs` | 真写入及读回、主子 Trace、跨实例、筛选/权限。浏览器仍需核对用户看到的页面。 |
| 实验和评测集 | `node --import tsx --test test/ST/experiment-multi-instance.test.mjs test/ST/ordinary-experiment-watch.test.mjs test/ST/dataset-multi-instance.test.mjs` | 真实 Trace 评分、监听和数据集版本。给实验测试配置 `EXPERIMENT_TEST_OPENCODE_BINARY` 并检查被跳过项，再记录真实 OpenCode 执行。Benchmark 用单独的 [benchmark-native](../../../test/ST/benchmark-native.test.mjs)，实际部署额外核对设备和镜像。 |
| 诊断、Skill 和账号 | [诊断](../../../test/ST/agent-debug-native.test.mjs)、[故障](../../../test/ST/fault-lifecycle-native.test.mjs)、[Skill 目录](../../../test/ST/skill-catalog-multi-instance.test.mjs)、[工作台](../../../test/ST/workbench-repair-native.test.mjs)、[本地账号](../../../test/ST/platform-local-accounts.test.mjs)、[外部登录](../../../test/ST/platform-external-identity.test.mjs) | 按对应模块选择真实用例，记录角色、请求目标和可回读的结果。 |

### 每项结果记录

| 编号 | 双版版本和环境 | 样本/角色/入口 | 原版元素与操作结果 | 新版元素与操作结果 | 新 REST/Controller/Core 方法 | 状态/原因 | 证据/复核人/日期 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| M02.2 | 待填写 | 同一个主 Agent，设定明确的时间边界 | 待填写 | 待填写 | 待填写 | 待双版 | 待填写 |

## 新 REST 契约索引

| 标记 | 契约 |
| --- | --- |
| O1–O2 | [Trace 导入/详情/导出][O1]、[观测查询、任务统计和仪表盘](../../../apps/server/rest-interfaces/observation-records.openapi.json)、[Agent 和看板分项][O2]。M03 当前列表请求使用 `GET /v1/projects/{projectId}/observation/observation-data`，控制器同时接收 `/observation/data`。M02 使用 `GET /v1/projects/{projectId}/observation/agents`。 |
| O3–O5 | [标签][O3]、[执行标签](../../../apps/server/rest-interfaces/execution-tags.openapi.json)、[协作][O4]、[遥测接收][O5]。版本分析用 [观测对比接口][E5]。 |
| E1–E4 | [普通实验、数据集、评估器][E1]、[实验管理](../../../apps/server/rest-interfaces/experiment-management.openapi.json)、[Benchmark][E2]、[数据集生成][E3]、[自定义评估器][E4]。 |
| E5–E6 | [质量与版本分析][E5]、[评测配置](../../../apps/server/rest-interfaces/evaluation-config.openapi.json)、[旧评测记录](../../../apps/server/rest-interfaces/evaluation-record.openapi.json)、[重评](../../../apps/server/rest-interfaces/evaluation-requests.openapi.json)、[Agent 评测版本][E6]。 |
| E7–E8 | [专项评测][E7]、[轨迹与轨迹实验][E8]、[批评测](../../../apps/server/rest-interfaces/evaluation-batches.openapi.json)、[工作台评测](../../../apps/server/rest-interfaces/workbench-evaluation.openapi.json)。 |
| D1–D3 | [诊断运行][D1]、[用例诊断](../../../apps/server/rest-interfaces/experiment-case-diagnosis.openapi.json)、[故障记录][D2]、[故障注入](../../../apps/server/rest-interfaces/fault-injection.openapi.json)、[会话对话][D3]、[Agent 调试](../../../apps/server/rest-interfaces/execution-agent-debug.openapi.json)。 |
| S1–S5 | [Skill 库][S1]、[库写入](../../../apps/server/rest-interfaces/skill-library-writes.openapi.json)、[工作台][S2]、[Skill 工作流][S3]、[生成附件][S4]、[优化会话][S5]、[候选](../../../apps/server/rest-interfaces/skill-candidates.openapi.json)。 |
| P1–P6 | [登录][P1]、[账号][P2]、[引导][P3]、[模型配置][P4]、[客户端安装][P5]、[设备](../../../apps/server/rest-interfaces/platform-clients.openapi.json)、[用量][P6]。 |

[O1]: ../../../apps/server/rest-interfaces/observation.openapi.json
[O2]: ../../../apps/server/rest-interfaces/agent-overview.openapi.json
[O3]: ../../../apps/server/rest-interfaces/trace-tags.openapi.json
[O4]: ../../../apps/server/rest-interfaces/collaborations.openapi.json
[O5]: ../../../apps/server/rest-interfaces/observation-ingestion.openapi.json
[E1]: ../../../apps/server/rest-interfaces/evaluation.openapi.json
[E2]: ../../../apps/server/rest-interfaces/benchmark.openapi.json
[E3]: ../../../apps/server/rest-interfaces/dataset-generation.openapi.json
[E4]: ../../../apps/server/rest-interfaces/custom-evaluators.openapi.json
[E5]: ../../../apps/server/rest-interfaces/evaluation-insights.openapi.json
[E6]: ../../../apps/server/rest-interfaces/agent-evaluation-versions.openapi.json
[E7]: ../../../apps/server/rest-interfaces/specialized-evaluation.openapi.json
[E8]: ../../../apps/server/rest-interfaces/trajectory-evaluation.openapi.json
[D1]: ../../../apps/server/rest-interfaces/diagnosis.openapi.json
[D2]: ../../../apps/server/rest-interfaces/fault-history.openapi.json
[D3]: ../../../apps/server/rest-interfaces/diagnosis-conversation.openapi.json
[S1]: ../../../apps/server/rest-interfaces/skill-library.openapi.json
[S2]: ../../../apps/server/rest-interfaces/skill-workbench.openapi.json
[S3]: ../../../apps/server/rest-interfaces/skill-workflows.openapi.json
[S4]: ../../../apps/server/rest-interfaces/skill-generator-assets.openapi.json
[S5]: ../../../apps/server/rest-interfaces/skill-optimization-session.openapi.json
[P1]: ../../../apps/server/rest-interfaces/login.openapi.json
[P2]: ../../../apps/server/rest-interfaces/account-settings.openapi.json
[P3]: ../../../apps/server/rest-interfaces/quickstart-guide.openapi.json
[P4]: ../../../apps/server/rest-interfaces/model-config.openapi.json
[P5]: ../../../apps/server/rest-interfaces/client-install.openapi.json
[P6]: ../../../apps/server/rest-interfaces/usage-admin.openapi.json
