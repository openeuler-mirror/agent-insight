# master 界面逐项对照与验收计划

**适用范围与目标**

此清单仅用于前后端分离首版迁移的验收。后续产品迭代按各次需求及验收标准执行。

Web 组件和辅助文件的相对链接已随目录迁移更新。已下线的诊断实现链接到移除前的提交 `c3f8b424a`，保留首版验收时的功能说明。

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
| M01 | `/dashboard` | `/dashboard` [FleetTrends](../../../apps/web/src/components/modules/observation/FleetTrends.tsx)、[FleetDrilldown](../../../apps/web/src/components/modules/observation/FleetDrilldown.tsx) | 窗口按钮、走势/可靠性/性能/模型/工具/Agent/编排七页签、指标卡、图形、告警标记 | 切换窗口与页签，过滤 RAS，图形悬浮、选择与下钻，单 Agent 面板与 Trace 跳转，空窗和无权状态 | [O1]、[D2] | 待双版 |
| M02 | `/agents` | `/agents` [AgentOverview](../../../apps/web/src/components/modules/observation/AgentOverview.tsx)、[AgentEvaluationVersions](../../../apps/web/src/components/modules/observation/AgentEvaluationVersions.tsx) | 筛选五项、默认值、条件标签、结果计数，卡片图标/标签/状态/版本及框架/所属主 Agent/指标/操作 | 按平台、时间、主子类型、归属和排序筛选，精准时间、清除，Trace 与诊断下钻，评测版本预览和登记，删 Agent 的授权与确认 | [O2]、[E6] | 已知差异 A01 |
| M03 | `/trace` | `/trace` [TraceSearch](../../../apps/web/src/components/modules/observation/TraceSearch.tsx)、[TraceFilterBar](../../../apps/web/src/components/modules/observation/TraceFilterBar.tsx)、[TraceListTable](../../../apps/web/src/components/modules/observation/TraceListTable.tsx)、[TraceLegacyLink](../../../apps/web/src/components/modules/observation/TraceLegacyLink.tsx)。同页旧详情迁至 N01 | 统计卡、搜索及字段菜单、左侧过滤器、快捷筛选、列设置、每行三个操作、页底分页、导入和回流入口 | 搜索输入/输出/Trace ID，条件合并、清除及回跳恢复，排序、跨页选择、标签、导入、回流，分别验证详情/分析/评测目标和未评测分支 | [O1]、[O3]、[E1]、[E5]、[D1] | 已知差异 A02、A03，详情拆分待验 |
| M04 | `/observe/collaborations` | `/observe/collaborations` [CollaborationExplorer](../../../apps/web/src/components/modules/observation/CollaborationExplorer.tsx)、[CollaborationGraph](../../../apps/web/src/components/modules/observation/CollaborationGraph.tsx) | Trace 页入口、会话/来源信息、关系图、空态和重关联入口 | 选择会话、展开实体关系、浏览证据、跳转协作详情。验证有或无历史 Goal Plus 派生关系时的状态 | [O4] | 待双版 |
| M05 | `/observe/collaborations/[collaborationId]` | `/observe/collaborations/[collaborationId]` [CollaborationExplorer](../../../apps/web/src/components/modules/observation/CollaborationExplorer.tsx) | 图节点、边、关系明细、证据和返回入口 | 按协作 ID 直达、定位关联 Trace 和执行、证据前后跳转、无权限或证据缺失、重关联结果读回 | [O4]、[O1] | 待双版 |
| M06 | `/version-analysis` | `/version-analysis` [VersionAnalysis](../../../apps/web/src/components/modules/evaluation/VersionAnalysis.tsx)、[VersionWorkspaceTabs](../../../apps/web/src/components/modules/observation/VersionWorkspaceTabs.tsx) | 分析/管理入口、Trace 标签与实验资产来源页签、Agent 与标签选择器、对照卡片、差异图表、明细及导出 | 切换 A/B 标签、同名或空标签边界、查看关联 Trace、切换来源及导出实际数据。实验资产按单一变量分组、看评分覆盖率并回到原实验 | [O1]、[O3] | 待双版 |
| M07 | `/version-management` | `/version-management` [VersionManagement](../../../apps/web/src/components/modules/observation/VersionManagement.tsx) | 版本标签、业务标签、分组、表格、增删改弹窗和分析入口 | 创建/改名/着色/删除、重复名与已关联数据、分析跳转及权限，切回后刷新 | [O3] | 待双版 |

## 第二批 · 实验、评测集与评估器

| 编号 | 旧路由 | 新版路由及组件 | 页面元素 | 交互与结果 | REST | 初始状态 |
| --- | --- | --- | --- | --- | --- | --- |
| M08 | `/experiments` | `/experiments` [ExperimentWorkspace](../../../apps/web/src/components/modules/evaluation/ExperimentWorkspace.tsx)、[ExperimentList](../../../apps/web/src/components/modules/evaluation/ExperimentList.tsx) | 普通和 Benchmark 列表、表头、状态、分数、停止待确认、页底分页、新建入口 | 搜索筛选、分页与返回，打开报告、同配置重跑，进行中取消和待确认，确认删除与错误提示 | [E1]、[E2] | 待双版。页底分页已有新版实测 |
| M09 | `/experiments/new` | `/experiments/new` [ExperimentForm](../../../apps/web/src/components/modules/evaluation/ExperimentForm.tsx)、[BenchmarkExperimentForm](../../../apps/web/src/components/modules/evaluation/BenchmarkExperimentForm.tsx) | 四步导航、实验设计、Trace 来源、预期答案、评估器与执行。普通、监听、LLM 对比、Benchmark 逐支核对 | 回退和前进保留合法状态，已有 Trace 与 Span、生成用例、空初始监听、按模型自动配对、参考导入、评估器和设备选择，明确启动才落单 | [E1]、[E2]、[O1]、[E6] | 已知差异 A04。普通主链已有新版实测 |
| M10 | `/experiments/[id]` | `/experiments/[id]` [ExperimentWorkspace](../../../apps/web/src/components/modules/evaluation/ExperimentWorkspace.tsx)、[ExperimentManagement](../../../apps/web/src/components/modules/evaluation/ExperimentManagement.tsx)、[BenchmarkResultView](../../../apps/web/src/components/modules/evaluation/BenchmarkResultView.tsx) | 运行状态、摘要、基线曲线、进度、评分分解、A/B 分组与配对、用例表、评论、Benchmark 产物区 | 改名、同配置、追加、补扫、停止跟踪和取消、重试、跳用例或下载产物，页面刷新与中断恢复 | [E1]、[E2] | 待双版 |
| M11 | `/experiments/[id]/cases/[caseId]` | 同路由 [ExperimentCaseDetail](../../../apps/web/src/components/modules/evaluation/ExperimentCaseDetail.tsx)、[ExperimentCaseScoreCard](../../../apps/web/src/components/modules/evaluation/ExperimentCaseScoreCard.tsx)、[ExperimentCaseDiagnosis](../../../apps/web/src/components/modules/evaluation/ExperimentCaseDiagnosis.tsx) | 输入/实际/预期、逐轮数据、结果/轨迹评分卡、人工调整、评论、诊断历史、Trace/产物链接 | 单评估器重算、用例重跑、人工调分及撤销、评论、诊断预览与启动、返回原报告 | [E1]、[E2]、[D1] | 待双版 |
| M12 | `/dataset` | `/dataset` [DatasetCatalog](../../../apps/web/src/components/modules/evaluation/DatasetCatalog.tsx)，新建和生成见 N02、N03 | 理想输出/轨迹/可靠性/Benchmark 类型筛选、列表、搜索、分页、创建和生成入口 | 类型标签只更新列表，检查分页重置、进入详情、独立创建和生成，区分普通与 Benchmark 数据集 | [E1]、[E2]、[E3] | 待双版。新版类型筛选已修复误跳转 |
| M13 | `/dataset/[id]` | 同路由 [DatasetItems](../../../apps/web/src/components/modules/evaluation/DatasetItems.tsx)、[DatasetItemDialogs](../../../apps/web/src/components/modules/evaluation/DatasetItemDialogs.tsx) | 详情、字段、版本/草稿、Case 表格及编辑弹窗、逐轮规则、目录、故障注入、Benchmark 信息 | 新增/编辑/批导入、草稿发布和放弃、版本检查、弹窗独立滚动，按版本发起实验，引用失效和重复导入 | [E1]、[E2]、[E3]、[D2] | 待双版。新版 Case 弹窗滚动已修复 |
| M14 | `/metrics` | `/metrics` [EvaluatorLibrary](../../../apps/web/src/components/modules/evaluation/EvaluatorLibrary.tsx)、[EvaluatorCatalog](../../../apps/web/src/components/modules/evaluation/EvaluatorCatalog.tsx)。`?taskId` [SingleExecutionMetrics](../../../apps/web/src/components/modules/evaluation/SingleExecutionMetrics.tsx) | 预置/自定义/Benchmark 卡片、分类、列表页底、新建入口。单执行评分、重评和 Trace 信息 | 筛选、搜索、翻页、开始新建、看预置详情，单执行按正确 taskId 读回，评分与重评后刷新。评测配置另见 N04 | [E1]、[E2]、[E4]、[E5] | 待双版。新版分页、新建与 36 个预置有前轮实测 |
| M15 | `/metrics/evaluators/[id]` | 同路由 [EvaluatorDetail](../../../apps/web/src/components/modules/evaluation/EvaluatorDetail.tsx)、[CustomEvaluatorWorkspace](../../../apps/web/src/components/modules/evaluation/CustomEvaluatorWorkspace.tsx) | 预置说明、配置和字段，或自定义详情/版本/编辑弹窗、Skill 导入绑定 | 按 ID 和版本读回，创建、保存、发布和复制，权限、并发编辑冲突，撤销或删除 | [E1]、[E4] | 待双版 |
| M16 | `/evaluation/[id]` | 同路由 [EvaluationRedirect](../../../apps/web/src/components/modules/evaluation/EvaluationRedirect.tsx) → `/skill-eval?view=static` | 跳转中、错误及登录重连反馈，静态评测落点 | 旧评测 ID 的 Skill/版本定位，有效、不存在、无权。验具体静态评测目标，不能以跳转成功代替结果核验 | [E5]、[E7] | 拆分待验 |
| M17 | `/quality` | `/quality` [QualityInsights](../../../apps/web/src/components/modules/evaluation/QualityInsights.tsx) | Agent/时间/Skill 配置，原版总评、维度、问题、趋势、过程及执行六区 | 调整范围，同 Trace 数据核对分母和缺失处理，选时段进入执行表并下钻 Trace，查看低样本和空态 | [E5]、[O1] | 已知差异 A06。部署指南仍有直达操作，计入常规验收 |

## 第三批 · Skill 专项评测、管理与优化

| 编号 | 旧路由 | 新版路由及组件 | 页面元素 | 交互与结果 | REST | 初始状态 |
| --- | --- | --- | --- | --- | --- | --- |
| M18 | `/skill-eval` | `/skill-eval` [SkillEvaluation](../../../apps/web/src/components/modules/evaluation/SkillEvaluation.tsx)、[SkillEvaluationTabs](../../../apps/web/src/components/modules/evaluation/SkillEvaluationTabs.tsx)。`view=trace` → N06，`view=gray` → M19 | Skill 与版本选择、总览、静态合规、用例分析、A/B 入口、结果卡和失败状态 | 沿 Skill/版本下钻，静态启动、停止、历史、查看报告及修复。验证旧 `view`、`taskId`、`caseRunId` 深链 | [E5]、[E7]、[E8]、[S1] | 拆分待验。旧 `view=batch` 明确已从该页面移除 |
| M19 | `/skill-eval/grayscale` | 同路由 [GrayscaleEvaluation](../../../apps/web/src/components/modules/evaluation/GrayscaleEvaluation.tsx) | 两侧版本或对照组、评测集、模型、运行历史、汇总、逐个 Case 对比 | 固定版本选择、创建/启动/停止/重试、不同步完成、独立重跑和 Trace/优化下钻 | [E7]、[E8] | 待双版 |
| M20 | `/skill-eval/trigger/[skillName]` | 同路由 [TriggerEvaluation](../../../apps/web/src/components/modules/evaluation/TriggerEvaluation.tsx) | Skill/版本、触发评测集、案例编辑与导入、AI 草稿、运行和结果 | 修改/导入、目标触发和未触发判定、取消或重试、无有效设备或缺能力时提示 | [E7]、[E8] | 待双版 |
| M21 | `/skills` | `/skills` [SkillLibrary](../../../apps/web/src/components/modules/optimization/library/SkillLibrary.tsx)、[SkillWorkbench](../../../apps/web/src/components/modules/optimization/workbench/SkillWorkbench.tsx) | Skill 选择区、搜索/筛选/统计、目录卡片、上传弹窗、Skill 工作区页签 | 搜索和列表切换，创建/上传/企业同步入口，选择 Skill/版本或转工作台。工作台入口和馆藏模式分别比对 | [S1]、[S2] | 待双版 |
| M22 | `/skill-detail` | `/skill-detail` [SkillLibrary](../../../apps/web/src/components/modules/optimization/library/SkillLibrary.tsx)、[SkillVersionInspection](../../../apps/web/src/components/modules/optimization/library/SkillVersionInspection.tsx) | Skill 详情、版本切换、文件预览、旧版路由与执行诊断分区 | 校验 `name`、`version` 等直达参数，切版本，关联 Trace、执行历史、评测、优化、Benchmark 入口 | [S1]、[S3]、[E2] | 待双版。重点核对旧路由诊断区是否完整接入 |
| M23 | `/skill-workbench` | `/skill-workbench` [SkillWorkbench](../../../apps/web/src/components/modules/optimization/workbench/SkillWorkbench.tsx)，`/skills` 也可进入同类工作台 | 会话/人机对话区、文件区、详情/评测/实验/优化面板、绑定版本、发布与执行证据 | 创建和恢复会话、Agent 对话、附件和文件、绑定、评测/实验复用、草稿/发布、取消并回读日志或 Trace | [S2]、[S3]、[E8]、[D3] | 待双版 |
| M24 | `/skill-generator` | `/skill-generator` [SkillGenerator](../../../apps/web/src/components/modules/optimization/SkillGenerator.tsx)、[附件](../../../apps/web/src/components/modules/optimization/SkillGeneratorAttachments.tsx)、[文件](../../../apps/web/src/components/modules/optimization/SkillGeneratorFiles.tsx) | 会话列表与聊天、模型/场景与联网选项、附件和文件预览编辑、发布按钮 | 发送、追问和授权提示、停止流、恢复、附件处理、下载、发布为 Skill。真实运行与测试配置分别登记 | [S3]、[S4]、[P4]、[D3] | 待双版 |
| M25 | `/skill-history` | `/skill-history` [SkillHistory](../../../apps/web/src/components/modules/optimization/SkillHistory.tsx)、[SkillExecutionDrawer](../../../apps/web/src/components/modules/optimization/SkillExecutionDrawer.tsx) | Skill/版本范围、历史执行列表、详情或回放抽屉 | 从旧 Skill 诊断链接带参数打开，校验筛选与跨页、打开指定执行、查看 Trace 并原位返回。源码存在旧深链，登记新版发链方 | [S1]、[S3]、[O1] | 待双版 |
| M26 | `/skill-opt` | `/skill-opt` [SkillOptimization](../../../apps/web/src/components/modules/optimization/SkillOptimization.tsx) | 优化目录、Skill/版本选择、状态和问题统计、优化入口 | 由目录、评测或诊断跳转到对应版本，查历史和空态，检查名称编码及返回 | [S1]、[S5] | 待双版 |
| M27 | `/skill-opt/[name]/[version]` | 同路由 [SkillOptimization](../../../apps/web/src/components/modules/optimization/SkillOptimization.tsx)、[SkillOptimizationSessions](../../../apps/web/src/components/modules/optimization/SkillOptimizationSessions.tsx)、[SkillCandidateRecords](../../../apps/web/src/components/modules/optimization/SkillCandidateRecords.tsx) | 文件、优化项、对话/思路、计划/草稿、候选状态、版本差异和验证反馈 | 建立会话、流式回复与停止、采纳计划、候选复测/放弃/发布、外部验证/激活、跳回诊断和基线版本 | [S1]、[S3]、[S5]、[D1] | 待双版 |
| M28 | `/config/skills` | `/config/skills` [SkillLibrary](../../../apps/web/src/components/modules/optimization/library/SkillLibrary.tsx)、[SkillLibraryActions](../../../apps/web/src/components/modules/optimization/library/SkillLibraryActions.tsx) | 管理列表、版本、上传、ZIP、企业同步和删除/激活确认 | 管理权限、过滤与批量上下文、上传/导入、历史版本、激活和删除的作用范围，失败可重试 | [S1] | 待双版 |

## 第四批 · 诊断

| 编号 | 旧路由 | 新版路由及组件 | 页面元素 | 交互与结果 | REST | 初始状态 |
| --- | --- | --- | --- | --- | --- | --- |
| M29 | `/fault` | `/fault` [FaultHistory](https://gitcode.com/openeuler/agent-insight/blob/c3f8b424a45cc808e67284647147f72ab3e1ca66/apps/web/src/components/diagnosis/FaultHistory.tsx)、[FaultExecutionDetail](https://gitcode.com/openeuler/agent-insight/blob/c3f8b424a45cc808e67284647147f72ab3e1ca66/apps/web/src/components/diagnosis/FaultExecutionDetail.tsx)。旧 `?runId=` → M30，新建/调试见 N07、N08 | 列表和过滤、可靠性和执行异常、执行详情、智能诊断对话、Trace/节点引用入口 | 解析 `executionId`、`taskId`、`agent` 与 `runId`，展开执行证据、引用节点追问、停止/重跑/读历史，回到原选中和筛选 | [D1]、[D2]、[D3]、[O1] | 拆分待验。链路「分析」进入执行目标已实测一次 |
| M30 | `/diagnosis-runs/[runId]` | 同路由 [DiagnosisRunView](../../../apps/web/src/components/modules/diagnosis/DiagnosisRunView.tsx)、[DiagnosisOptimizationDraft](../../../apps/web/src/components/modules/diagnosis/DiagnosisOptimizationDraft.tsx) | 运行摘要/进度、结论、证据、失败/停止及导向优化入口 | 直接打开报告、轮询和回读、取消/重试、关联 Trace/实验 Case、生成可追溯优化草稿、权限边界 | [D1]、[D3]、[S5] | 待双版 |

## 第五批 · 全站入口、账号与配置

| 编号 | 旧路由 | 新版路由及组件 | 页面元素 | 交互与结果 | REST | 初始状态 |
| --- | --- | --- | --- | --- | --- | --- |
| M31 | `/` | `/` [跳转](../../../apps/web/src/app/page.tsx) | 登录前后首屏、加载和守卫 | 打开首页到 `/trace`，会话未建立时进入登录，登录后有合法目标则回跳，检查刷新及无效会话 | [P1] | 兼容自查，属于正常入口 |
| M32 | `/login` | `/login` [SessionLogin](../../../apps/web/src/components/modules/platform/SessionLogin.tsx) | 账号和密码、登录模式状态、错误、首次设置密码入口，条件部署的组织/IDaaS 或项目接入流程 | 用户要求的本地 HTTP 账号密码，检查密码错误、账号停用、会话/登出、安全回跳、首次设置；组织和 IDaaS 单独验证 X01 | [P1]、[P2] | 部署模式分支分别验收 |
| M33 | `/quickstart` | `/quickstart` [QuickstartGuide](../../../apps/web/src/components/modules/platform/QuickstartGuide.tsx) | 引导列表、步骤状态、安装和 Trace 等快捷入口 | 继续/完成/跳过/暂缓/停用/重置，账号维度保存，刷新进度和链接正确性 | [P3] | 待双版 |
| M34 | `/config/accounts` | 同路由 [AccountSettings](../../../apps/web/src/components/modules/platform/AccountSettings.tsx)、[AccountProvisioning](../../../apps/web/src/components/modules/platform/AccountProvisioning.tsx) | 独立账号管理页、列表、新建、批导入、重置和停用确认 | 管理员入口和普通用户拒绝，逐个或批量创建、重复数据、停用、密码重置、首次登录联动 | [P1]、[P2] | 待双版，独立账号管理员 |
| M35 | `/config/password` | 同路由 [PasswordSettings](../../../apps/web/src/components/modules/platform/PasswordSettings.tsx) | 个人菜单入口、旧/新密码、确认和校验提示 | 登录后修改与首次设置分支，错误旧密码、未达要求、提交结果、重新登录与回跳 | [P1]、[P2] | 独立账号双版记录见下文 |
| M36 | `/modelconfig` | `/modelconfig` [跳转](../../../apps/web/src/app/(main)/(platform)/modelconfig/page.tsx) → `/modelconfig/registry` | 旧链接落点、模型配置页签 | 从评估器的模型配置入口和直达地址进入注册页，返回时回原界面 | [P4] | 兼容自查。仍有界面入口 |
| M37 | `/modelconfig/registry` | 同路由 [ModelConfiguration](../../../apps/web/src/components/modules/platform/ModelConfiguration.tsx)、[RegisteredModelEditor](../../../apps/web/src/components/modules/platform/RegisteredModelEditor.tsx)、[ModelPricingEditor](../../../apps/web/src/components/modules/platform/ModelPricingEditor.tsx) | 模型卡片、提供方、协议、连接测试、默认切换、单价与编辑弹窗 | 添加/测试/启用/保存/删除，空密钥、自定义请求头、失败信息与密钥遮挡，确认评测和运行时能使用所选模型 | [P4] | 待双版 |
| M38 | `/modelconfig/web-search` | 同路由 [WebSearchSettings](../../../apps/web/src/components/modules/platform/WebSearchSettings.tsx) | 联网搜索配置、提供方、密钥和开关 | 配置、启停、异常提示、刷新读回，受权限限制，验证在实际调用入口可用 | [P4] | 待双版 |
| M39 | `/accessconfig/install` | 同路由 [ClientInstall](../../../apps/web/src/components/modules/platform/ClientInstall.tsx)、[AccessConfigShell](../../../apps/web/src/components/modules/platform/AccessConfigShell.tsx) | 框架选择、平台和安装方式、安装器与命令、一次性令牌、端点说明、客户端配置入口 | 选择框架和系统、复制命令或令牌、下载正确资产、过期/无资产状态、完成一次 OpenCode 上报并回到 Trace | [P5]、[O5] | 待双版。Goal Plus 安装变体退出范围 |
| M40 | `/accessconfig/client` | 同路由 [ClientInventory](../../../apps/web/src/components/modules/platform/ClientInventory.tsx)、[ClientRasConfiguration](../../../apps/web/src/components/modules/platform/ClientRasConfiguration.tsx) | 设备列表、在线/离线/能力标签、筛选分页、RAS 配置与同步状态 | 登记、刷新、设备切换、配置保存/恢复默认/落地状态，在线、离线、旧客户端与无权场景 | [P5]、[D2] | 待双版 |
| M41 | `/usage` | `/usage` [UsageAccessGate](../../../apps/web/src/components/modules/platform/UsageAccessGate.tsx) | 开关开启后的管理员菜单、用量看板、时间与钻取项，关闭/拒绝页 | 分开验开关关闭、开启管理员、普通用户；验证指标口径、事件与 Trace 关系 | [P6] | 待双版。与已退出的 `/task-insight` 分开 |

## 直达兼容和预告

以下页面在当前核查的常规导航和产品跳转中未发现实际功能入口，且旧源码对应预告或跳转。保留一条直达冒烟记录。若发现仍使用的文档链接、外部嵌入入口或部署承诺，更新对应行并纳入完整验收。

| 编号 | 旧路由 | 新版路由及代码 | 核对项 | 状态 |
| --- | --- | --- | --- | --- |
| M42 | `/accessconfig/channels` | 同路由 [页面](../../../apps/web/src/app/(main)/(platform)/accessconfig/channels/page.tsx) | 渠道预告、标题/壳层、直达，核实安装/配置页有无重新挂载 | 兼容自查 |
| M43 | `/accessconfig/health` | 同路由 [页面](../../../apps/web/src/app/(main)/(platform)/accessconfig/health/page.tsx) | 接入健康预告、空态和直达，核实设备健康功能是否单独有入口 | 兼容自查 |
| M44 | `/accessconfig/webhooks` | 同路由 [页面](../../../apps/web/src/app/(main)/(platform)/accessconfig/webhooks/page.tsx) | Webhook 预告及直达，和实际 webhook 回调接口分开 | 兼容自查 |
| M45 | `/memory` | 同路由 [跳转](../../../apps/web/src/app/(main)/(platform)/memory/page.tsx) → `/` | 最终回首页路径，无跳转循环 | 兼容自查 |
| M46 | `/optapi` | 同路由 [页面](../../../apps/web/src/app/(main)/(optimization)/optapi/page.tsx) | 优化 API 预告、内容和直达 | 兼容自查 |
| M47 | `/security` | 同路由 [页面](../../../apps/web/src/app/(main)/(platform)/security/page.tsx) | 安全预告、内容和直达，和账号权限操作分开 | 兼容自查 |
| M48 | `/skill-release` | 同路由 [页面](../../../apps/web/src/app/(main)/(optimization)/skill-release/page.tsx) | Skill 发布预告。实际 Skill 发布操作在 M23、M24、M27 验收 | 兼容自查 |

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
| N01 | `/trace/[traceId]` [TraceWorkspace](../../../apps/web/src/components/modules/observation/TraceWorkspace.tsx) | M03 同一路由的详情。旧查询参数 `taskId`、`executionId` | 到正确 Trace、根或子 Span；保留列表分页和条件，检查刷新、浏览器前后退、坏链接和无权 | [O1]、[O3]、[E5]、[D1] |
| N02 | `/dataset/new` [DatasetCatalog](../../../apps/web/src/components/modules/evaluation/DatasetCatalog.tsx)、[DatasetDefinitionDialog](../../../apps/web/src/components/modules/evaluation/DatasetDefinitionDialog.tsx) | M12 列表中的创建表单 | 四类数据集要区分筛选与显式创建，校验空名称/字段，取消返回原列表，创建成功进入指定详情 | [E1]、[E2] |
| N03 | `/dataset/generate` [DatasetGeneration](../../../apps/web/src/components/modules/evaluation/DatasetGeneration.tsx) | M12 的生成评测集流程，M03 的选样仍有独立回流对话框 | Trace 来源、范围、资产与草稿，加载进度、取消、恢复，产出校验和重复保存 | [E3]、[O1] |
| N04 | `/metrics/config` [EvaluationConfigWorkspace](../../../apps/web/src/components/modules/evaluation/EvaluationConfigWorkspace.tsx) | 旧评测配置接口 `src/app/api/eval/config/`。固定基线无同名页面 | 配置读写、导入与解析、错误和重试。核对权限及回跳 | [E5]、[P4] |
| N05 | `/skill-eval/batch` [BatchEvaluation](../../../apps/web/src/components/modules/evaluation/BatchEvaluation.tsx) | M58 旧私有路由无页面。按新版独立功能验收 | 评测集执行、直接评分、自动评分、手动重评、批次详情、取消、部分成功 | [E8] |
| N06 | `/skill-eval/trajectory` [TrajectoryEvaluation](../../../apps/web/src/components/modules/evaluation/TrajectoryEvaluation.tsx) | M18 的 `view=trace` 用例分析及轨迹入口 | Skill/版本/任务落点。分别验证独立批次和实验批次的筛选、详情、追加、停止、自动观测和匹配 | [E5]、[E7]、[E8]、[O1] |
| N07 | `/diagnosis-runs/new` [DiagnosisForm](https://gitcode.com/openeuler/agent-insight/blob/c3f8b424a45cc808e67284647147f72ab3e1ca66/apps/web/src/components/diagnosis/DiagnosisForm.tsx) | M03、M29 等发起诊断的操作。新版提供可直达表单 | 选择 Trace 与证据、授权校验、创建报告、丢失上下文和取消返回 | [D1]、[O1] |
| N08 | `/diagnosis-runs/debug` [DebugWorkbench](../../../apps/web/src/components/modules/diagnosis/DebugWorkbench.tsx)、[AgentDebugPanel](https://gitcode.com/openeuler/agent-insight/blob/c3f8b424a45cc808e67284647147f72ab3e1ca66/apps/web/src/components/diagnosis/AgentDebugPanel.tsx) | M29 中的执行和 Agent 调试能力 | 指定执行、历史和调试状态、会话原文与故障时间线、Skill 核验和流程匹配，重试和返回 | [D1]、[D2]、[D3] |
| X01 | `/v1/auth/idaas-oauth/callback` [accounts Controller](../../../apps/server/src/controllers/project-auth/accounts.ts) | OAuth 协议回调 `upstream/master:src/app/callback/route.ts` | 旧地址到新回调的部署兼容、IdP 登记地址、state 失败、登录后回到原界面。见 A05 | [P1] |
| X02 | [WorkspaceShell](../../../apps/web/src/components/shared/layout/WorkspaceShell.tsx)、[侧栏导航](../../../apps/web/src/components/shared/layout/sidebar-navigation.ts)、[Skill 页签](../../../apps/web/src/components/shared/layout/skill-workspace-navigation.ts) | `src/app/(main)/layout.tsx`、`src/components/shell/AppSidebar.tsx`、`sidebar-navigation.ts` 和旧工作区页签 | 侧栏顺序和高亮、默认展开和折叠、用户菜单、语言和主题、管理员入口。验证深链进入正确分组、窄窗口、键盘焦点和登录态 | [P1]、[P2]、[P6] |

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
| A02 · M03.3/M03.4 | 新版已验证「操作」表头和三项按钮右对齐。「详情」和「分析」指向同一 OpenCode Trace 的正确记录。轨迹实验已按执行编号校验并打开对应 Case。只有普通实验评分时仍回到原 Trace，例如已有 100 分的 Trace `18fb07469be12a8e896a0c481a15fb8f`。 | 当前 [TraceSearch](../../../apps/web/src/components/modules/observation/TraceSearch.tsx) 只向轨迹实验查询评测结果，普通实验的结果在另一套记录中。用户应能下钻到本人可见且关联该 Trace 的最新评测。评测模块负责查找和选择结果，Web 用返回的实验与 Case 标识导航。验普通评测、轨迹评测、无结果、多结果、子执行及越权。接口方案待评审。 |
| A03 · M03.1/M03.2 | 新版浏览器已验证通用字段菜单、耗时区间、空结果和重置。产品来源下拉已移除 `otlp`。旧版侧栏与搜索框还提供候选值、计数及部分枚举多选。 | `otlp` 是上报协议，通用 Trace 数据仍可查询。现有选项接口主要返回框架、产品、Agent、上报用户列表，范围与旧分面统计不同。补齐已确认用户需要的分面前，保持现有真实筛选，并标记缺失交互，计数和权限由观测模块给出。 |
| A04 · M09.4/M09.5 | 普通实验选择已有 Trace、生成只执行所选用例、零 Trace 监听已有新版实测。普通实验支持同时选择多个兼容评估器，保存 LLM 统一配置与逐项覆盖。代码匹配器保留匹配选项。 | 普通实验的现有契约和执行实现负责校验已注册版本与前置条件。先逐项对照原版设置的实际效果，再评审需要的字段与执行归属。用真实执行结果验证设置，避免孤立恢复界面控件。已确认暂不引入 `EvaluationScheduler`，不把恢复旧组件或调度接口列为通过条件。 |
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

`npm test` 共 425 项通过，类型检查与 Web 构建通过。显式指定 `TEST_TRANSACTIONAL=postgresql` 后，`observation-multi-instance` 和 `observation-indexed-no-mock` 两套共 15 项通过。第一次未指定引擎，测试按默认 openGauss 路径在本机迁移阶段失败，未据此产出 openGauss 验收结论。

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
| M09、M19 · 实验执行 | 普通执行支持多评估器、固定资产、LLM 统一及逐项限时和重试。旧自定义参数、多轮运行和分支的支持范围尚不等价。 | 是否恢复额外配置项和高阶运行语义，沿用既有评测及设备边界。 |
| M18、M21–M25 · Skill | 静态取消/历史、旧 UUID、诊断细节读模型、生成清空与历史版本过滤还缺数据或独立行为。 | 兼容旧数据所需映射与字段，空历史、会话和降级口径。 |
| M30 · 诊断生命周期 | 两版均有 Case 诊断重跑。固定 master 的独立 Trace 报告无取消或重跑入口。 | 独立 Trace 报告的取消、重跑和报告血缘属于后续扩展。 |
| M31–M32、X01 · 登录入口与回调 | 旧版在无有效会话时自动跳登录。新版目前在部分页面显示 401 和显式登录链接。新 IdP 回调已改地址。 | 哪些入口需自动回跳、部署模式与公开路由例外，旧域名/路径如何在实际 IdP 或代理兼容。 |

## 2026-12-02 · 剩余差异复核

沿用 12 月 1 日的 master 基线 `3aedcc9ad`。以下更新覆盖历史记录中的同项状态。旧安装页按固定基线源码核对，新安装页在本地 HTTP 预览复验。

| 范围 | 已复验 | 尚需对齐或实测 |
| --- | --- | --- |
| M39 · 客户端安装 | 独立账号的 OpenCode 默认选中。校验账号后直接展示 Linux/macOS/WSL 与 Windows PowerShell 命令，右栏个人上报 Key 默认遮挡，可查看及复制。真实 OpenCode 已通过个人 Key 上报并完成一次实验评分。 | 多框架和自动选择安装、各系统产物与注册链路、旧版 LangChain/LangGraph 和 LlamaIndex 区块顺序、右栏连接与按框架上报状态。当前预览中，自动安装和 OpenCode + Claude 联合安装下载均返回 `INSTALL_ARTIFACT_NOT_AVAILABLE`。Windows 本次核对展示，仍需在对应系统执行。 |
| M01–M07、N01 · 观测与版本 | 保留 12 月 1 日同源 OpenCode、精准时间、标签与看板下钻的证据。个人 Key 采集的 Trace 已显示账号。 | Agent 卡的真实状态、版本、父 Agent 与计数，仪表盘时延与聚合口径，Trace 枚举候选计数及 Skill/子 Agent 类型，已评测用例回链，协作图真实边与重关联，版本分析的实验资产来源，详情多层子 Agent 与原始模型输入逐字核对。 |
| M08–M17、N02–N04 · 实验、数据集、评估器 | 四步向导、已有 Trace/选定用例、普通 A/B 配对、零样本监听和已记录分页结果继续有效。 | 实验列表实际监听状态，旧报告的任意数字页定位，自定义执行参数和多轮策略，Benchmark 真机与镜像，数据集四类在混合分页下的编辑/批导入/版本，以及评估器重评读回、并发版本、真实 Skill 或代码执行。 |
| M18–M28、N05–N06 · Skill 与专项评测 | 保留同源 Skill 深链接的浏览器证据。 | 静态评测关闭/历史、旧 Skill UUID 深链、详情诊断字段、生成对话清空并保留历史，以及工作台附件/流式停止/会话恢复、灰度/触发/轨迹和真实运行时。 |
| M29–M30、N07–N08 · 诊断 | Case 诊断重跑和 Trace 回链沿用已有复验。 | 报告恢复与优化跳转，真实正常和异常样本的调试与权限。 |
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

### M09.2–M09.3 · 生成 Trace 的用例选择与参考答案

对照固定 master 的生成分支恢复「数据集 Case」区块、选择计数、全选和取消全选、整行勾选及列表滚动。空选时停在 Trace 来源，返回上一步保留已选 Case。预期答案表按所选 Case 展示，恢复旧版表头和输入、答案的摘要长度。可靠性 Case 优先使用已保存的故障名称、小类和方式，缺失时用现有故障目录解析已知标识。提交仍沿用固定数据集版本和 `plan.caseIds`。

生产构建已发布到 43953，通过登录和实验入口的 HTTP 检查。独立的双实例 OpenCode 验证使用两条用例，只执行所选的一条并读回 100 分。双版浏览器逐步核对并入最终统一验收。运行参数和执行设置见 A04。

### M09.3、M10.1 · 逐轮规则与报告操作

按 master 的 `ConversationRulesPreview` 恢复锚定浮层，展示快照中的逐轮输入、预期输出、业务规则和评测集编辑入口。沿用新版本 `values.turns`，元数据缺失时省略入口，结构无效时提示修正。规则预览与多轮执行的能力边界见 A04。

按 master 的 `AddExperimentCasesDialog` 恢复报告「新增 Case」弹窗、8 条/页 Trace 表格、跨页多选、逐条展开标注、固定版本链接、批量提交反馈、重试中状态和人工评分标记。新版追加接口要求固定 Trace 版本和输出 Span。固定评测集 Case 按首轮输入精确匹配，同输入有多个时需要明确选择。普通评分实验缺少持久化 Agent 时使用弹窗 Agent 筛选，已绑定时按绑定 Agent 限定。排队、运行中、已取消或生成 Trace 的实验由现有 REST/Core 拒绝追加，页面不提供无效入口。最终浏览器验收覆盖跨页保留、重复 Case、指定 Span、显式清空预期输出、失败后的同批重试。

普通报告逐用例展示调度、Agent 执行、设备 Trace 入库、执行评测与结果就绪。普通运行与重试按各自租约保存当前阶段、起始和更新时间、Trace 及评估器状态。已有 Trace 跳过前三阶段。历史用例根据已有评分展示可确认的阶段，缺少事件时省略耗时并标注无阶段记录。

恢复 master 的冻结资产版本区、设备执行摘要、监听横幅顺序和停止确认，以及已有 Trace 的「查看原答案」浮层。报告读取 REST 已持久化的评分，运行中显示已有用例评分和评估器分解，实验结束后才显示整体均分。监听开启时间、完整执行参数和逐项阶段仍缺当前报告字段。最终复验从一次已完成用例后取消的 OpenCode 实验读回汇总，并检查监听确认的取消和提交、预期答案覆盖和恢复。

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
| M42 | [/accessconfig/channels](../../../apps/web/src/app/(main)/(platform)/accessconfig/channels/page.tsx) | `src/app/(main)/accessconfig/channels/page.tsx` | `ComingSoon` → `FeaturePreviewPage`。直达预告，钉钉/企业微信、Slack 与通用 API 卡片对应，无渠道写入操作。 |
| M40 | [/accessconfig/client](../../../apps/web/src/app/(main)/(platform)/accessconfig/client/page.tsx) | `src/app/(main)/accessconfig/client/page.tsx` | `accessconfig/client/page.tsx` → `ClientInventory`、`ClientRasConfiguration`。设备搜索、在线/离线/解绑状态、翻页、平台标签、RAS 配置保存/恢复/同步均已查源。旧版设备守护进程与恢复/故障注入卡、IP 搜索缺 REST 字段；真机同步与各权限状态待验。 |
| M43 | [/accessconfig/health](../../../apps/web/src/app/(main)/(platform)/accessconfig/health/page.tsx) | `src/app/(main)/accessconfig/health/page.tsx` | `ComingSoon` → `FeaturePreviewPage`。直达预告，连通探测、延迟失败率、可用性历史三卡对应。设备健康在客户端页单独核对。 |
| M39 | [/accessconfig/install](../../../apps/web/src/app/(main)/(platform)/accessconfig/install/page.tsx) | `src/app/(main)/accessconfig/install/page.tsx` | `accessconfig/install/page.tsx` 与 `AutoGenInstallCard` → `ClientInstall`、`AccessConfigShell`。对照框架与系统选择、安装命令、复制、多种接入说明、右栏密钥及状态；新版端点和产物来自安装 REST。不同系统/框架的下载、令牌过期和右栏真实联动仍需双版，不以同一 shell 认定安装成功。 |
| M44 | [/accessconfig/webhooks](../../../apps/web/src/app/(main)/(platform)/accessconfig/webhooks/page.tsx) | `src/app/(main)/accessconfig/webhooks/page.tsx` | `ComingSoon` → `FeaturePreviewPage`。直达预告，签名、路由、重试与限流三卡对应，无 Webhook 编辑流程。 |
| M02 | [/agents](../../../apps/web/src/app/(main)/(observation)/agents/page.tsx) | `src/app/(main)/agents/page.tsx` | 旧页 AgentCard → `AgentOverview`。平台、时间、Agent 归属、父子类型、排序及条件标签逐项查源。旧页有示例或回退状态及版本，真实状态、版本及父 Agent 展示仍有数据口径差异。 |
| M34 | [/config/accounts](../../../apps/web/src/app/(main)/(platform)/config/accounts/page.tsx) | `src/app/(main)/config/accounts/page.tsx` | `config/accounts/page.tsx` → `AccountManagement`、`AccountProvisioning`。用户名/状态/创建时间、批量导入与下载模板、审批提示、重置与停用使用新版管理员 REST。旧应用用弹窗，新版重置/停用为行后操作区；旧页本身未发现搜索框，计划中的搜索不宜算缺项。真实账号权限与写入需在隔离账号验。 |
| M35 | [/config/password](../../../apps/web/src/app/(main)/(platform)/config/password/page.tsx) | `src/app/(main)/config/password/page.tsx` | `config/password/page.tsx` → `PasswordSettings`。沿用旧版标题、说明、带边框的单列表单和「保存」，区分首次／重置设置与正常改密。错误显示在表单内，用户可以在原内容上修改后重试。新版沿用 REST 错误编号和安全回跳。外部身份部署单独验收。 |
| M28 | [/config/skills](../../../apps/web/src/app/(main)/(optimization)/config/skills/page.tsx) | `src/app/(main)/config/skills/page.tsx` | 旧入口重导出 `/skills` 的管理模式，`SkillRegistry` 提供上传/生成/同步模式。`SkillLibraryCatalog` / `SkillLibraryActions` 经 Skill 库 REST 提供筛选、上传、ZIP、版本、激活及删除，企业同步由现有开关决定。分类当前自由文本，旧版是候选筛选。后端当前结果不足以确定全量分类，版本细节及真实角色需同源验证。 |
| M01 | [/dashboard](../../../apps/web/src/app/(main)/(platform)/dashboard/page.tsx) | `src/app/(main)/dashboard/page.tsx` | 旧版看板 → `FleetTrends`、`FleetDrilldown`。默认周窗口、趋势与钻取页签、可靠性过滤、故障处置图和 Agent 抽屉都有对应组件。时延和聚合口径仍按同一真实故障样本核对。 |
| M12 | [/dataset](../../../apps/web/src/app/(main)/(evaluation)/dataset/page.tsx) | `src/app/(main)/dataset/page.tsx` | `AgentDatasetCenter` → `DatasetCatalog`。同类筛选仅更新列表，支持搜索、JSON/CSV/JSONL 入口、行内编辑和 Trace 草稿恢复。筛选后的列表分页与删除恢复均有对应代码，仍缺四类同源数据实测。`evaluation/datasets`、生成及删除 REST。 |
| M13 | [/dataset/[id]](../../../apps/web/src/app/(main)/(evaluation)/dataset/[id]/page.tsx) | `src/app/(main)/dataset/[id]/page.tsx` | `DatasetItemsPage` / CSS → `DatasetItems` / `DatasetItemDialogs` / CSS。字段、用例表、导入、新增、草稿与只读版本、故障模式对应。新工作区支持 `revision` 和 `case`。旧 `version=<UUID>` 缺版本 ID 映射，已有数值版本和 Case 定位有单独证据。数据集版本、草稿、发布及故障模式 REST。 |
| N03 | [/dataset/generate](../../../apps/web/src/app/(main)/(evaluation)/dataset/generate/page.tsx) | `src/app/(main)/dataset/page.tsx` 内原功能 | `AgentDatasetCenter` 的 `TraceDatasetFlow` → `DatasetGeneration`。列表仍可在模态框启动。直达页保留返回列表，支持 `datasetId` 恢复、失败处理和归档跳转。待同源 Trace 跑完整生成与取消分支。数据集 `generations`、进度及归档 REST。 |
| N02 | [/dataset/new](../../../apps/web/src/app/(main)/(evaluation)/dataset/new/page.tsx) | `src/app/(main)/dataset/page.tsx` 内原功能 | `AgentDatasetCenter` 的定义弹窗 → `DatasetWorkspace mode=create` / `DatasetDefinitionDialog`。拆分路由自动打开定义对话框，关闭返回列表，保存进入用例页。业务类型、必填定义和仅列表筛选相互独立，待双版核对键盘退出及错误。`evaluation/datasets`。 |
| M30 | [/diagnosis-runs/[runId]](../../../apps/web/src/app/(main)/(diagnosis)/diagnosis-runs/[runId]/page.tsx) | `src/app/(main)/diagnosis-runs/[runId]/page.tsx` | 旧页跳 `/fault?runId=` 后渲染 `DiagnosisRunPanel` → `DiagnosisRunView`。进度、错误重查、Case/Trace 证据入口及优化草稿。恢复报告 401 时登录后回原 runId、筛选和原执行；中英文模拟 REST 的 Chrome 检查通过。新版仅 Case 快照支持重新发起，独立报告的取消/重跑缺现有契约。 |
| N08 | [/diagnosis-runs/debug](../../../apps/web/src/app/(main)/(diagnosis)/diagnosis-runs/debug/page.tsx) | `src/app/(main)/fault/page.tsx` 内原功能 | `/fault` 内嵌 `AgentDebugCard` → `DebugWorkbench`，执行详情另有 `AgentDebugPanel`。新版独立页支持单次/灰度、Skill 版本、任务状态和历史，执行详情保留核验和流程证据。拆分入口的回跳、历史持久化、真实任务和错误路径仍需浏览器验收。 |
| N07 | [/diagnosis-runs/new](../../../apps/web/src/app/(main)/(diagnosis)/diagnosis-runs/new/page.tsx) | `src/app/(main)/trace/page.tsx` 内原功能 | 旧 Trace 和 `/fault` 行内诊断操作 → `DiagnosisForm`。独立页保留预选 Trace、证据类型、创建后跳报告、空态和 401 返回目标。表单布局与旧行内流程存在拆分差异，未操作真实创建与异常恢复。 |
| M16 | [/evaluation/[id]](../../../apps/web/src/app/(main)/(evaluation)/evaluation/[id]/page.tsx) | `src/app/(main)/evaluation/[id]/page.tsx` | 同名旧入口 → `EvaluationRedirect`。旧按评估单定位 Skill/版本；新版读取对应版本后替换至 `/skill-eval?...&view=static`，保留登录回跳及缺少关联反馈。有效/无权/坏 ID 还未同源逐种点击。`evaluation/...` 详情 API。 |
| M08 | [/experiments](../../../apps/web/src/app/(main)/(evaluation)/experiments/page.tsx) | `src/app/(main)/experiments/page.tsx` | `src/app/(main)/experiments/page.tsx` → `ExperimentWorkspace` / `ExperimentList`。9 列、新建、空态、行内改名及页底分页已在源码对应。旧版实时监听标记依赖 `watch_active`，新版实验列表摘要没有相同状态。真实翻页边界和运行中取消仍分开验。现有 `evaluation/experiments` 列表和实验管理 REST。 |
| M10 | [/experiments/[id]](../../../apps/web/src/app/(main)/(evaluation)/experiments/[id]/page.tsx) | `src/app/(main)/experiments/[id]/page.tsx` | `eval/ExperimentDetail` → `ExperimentWorkspace` / `ExperimentManagement` / `BenchmarkResultView`。汇总、评分拆分、A/B 组、评论、停止和追加用例组件存在。新版用例 REST 支持页码和游标，旧 `casePage`、`casePageSize` 及用例定位可以读回。Benchmark 运行进度和产物在同类数据未双跑。普通报告、管理、基线与 Benchmark REST。 |
| M11 | [/experiments/[id]/cases/[caseId]](../../../apps/web/src/app/(main)/(evaluation)/experiments/[id]/cases/[caseId]/page.tsx) | `src/app/(main)/experiments/[id]/cases/[caseId]/page.tsx` | `eval/ExperimentCaseDetail` → `ExperimentCaseDetail` / `ExperimentCaseScoreCard` / `ExperimentCaseDiagnosis`。返回报告保留 `casePageSize`，401 保留选中 Case 的回跳，结果、人工分、诊断、Trace 入口和回退源码已核。真实异常重评、诊断和 Benchmark 分支仍待双版。用例明细、反馈、重试、诊断 REST。 |
| M09 | [/experiments/new](../../../apps/web/src/app/(main)/(evaluation)/experiments/new/page.tsx) | `src/app/(main)/experiments/new/page.tsx` | `eval/ExperimentWizard` → `ExperimentForm` / `BenchmarkExperimentForm`。`datasetId/reuseFrom` 入口、四阶段、默认名称、必选 Agent、7 天时间及标签、手选评估器均已核对。普通真实设备用例有已保存联调证据。单项评估器执行设置、多轮及真实 Benchmark 仍有差异或待实测。`evaluation/execution-targets`、datasets、experiments 及 Benchmark。 |
| M29 | [/fault](../../../apps/web/src/app/(main)/(diagnosis)/fault/page.tsx) | `src/app/(main)/fault/page.tsx` | `fault/page.tsx` 内列表、`AgentDebugCard` 与对话 → `FaultHistory`、`FaultExecutionDetail`。个人/异常默认值、Agent/Skill/框架/时间筛选、数字分页、链路树、节点引用和对话历史已对照。新版沿现有 REST 读取执行、Trace 和诊断会话。列表/详情的登录提示仍可能丢失筛选或执行定位，模型对话、能否停止以及窄屏未双版实测。 |
| M32 | [/login](../../../apps/web/src/app/login/page.tsx) | `src/app/login/page.tsx` | `login/page.tsx` → `SessionLogin`。对照账号密码、组织/IDaaS、错误、首次设置和安全回跳；新版模式由 REST 返回且会话凭据使用 Cookie，旧版依赖客户端 AuthContext。外部登录和已停用账号需真实部署验。 |
| M45 | [/memory](../../../apps/web/src/app/(main)/(platform)/memory/page.tsx) | `src/app/(main)/memory/page.tsx` | 旧客户端 `router.replace('/')` → 新版 `redirect('/')`。两边最终回首页及 `/trace`，重定向从浏览器移到服务端。 |
| M14 | [/metrics](../../../apps/web/src/app/(main)/(evaluation)/metrics/page.tsx) | `src/app/(main)/metrics/page.tsx` | `MetricsPageClient` / `EvaluatorsCenter` / 旧 `SingleExecutionMetrics` → `EvaluatorLibrary` / 预置、自建及 `SingleExecutionMetrics`。`taskId` 继续选择单执行评分页，常规页保留两侧页签与筛选状态。新页从存档读取量化指标和评分回执，旧自由文本判定的全部字段未能逐项确认。评估器注册、评估结果、历史执行 REST。 |
| N04 | [/metrics/config](../../../apps/web/src/app/(main)/(evaluation)/metrics/config/page.tsx) | 旧评测配置位于 `src/app/api/eval/config/`，固定基线无同名页面 | 固定基线有 `src/app/api/eval/config/*` 旧接口，未发现同名实体页 → `EvaluationConfigWorkspace`。新版独立入口包括上传、配置状态、失败重解析、路由回填。记录为新增界面，按功能契约核对，不能按不存在的旧页面验像素。`evaluation/config` 和配置状态 REST。 |
| M15 | [/metrics/evaluators/[id]](../../../apps/web/src/app/(main)/(evaluation)/metrics/evaluators/[id]/page.tsx) | `src/app/(main)/metrics/evaluators/[id]/page.tsx` | 同名入口 `AssetVersionPicker` 与代码/LLM 编辑区 → `EvaluatorDetail` / `CustomEvaluatorDetail`。恢复旧版独立顶栏和 401 登录回跳语义，保留对应预置/自定义和选定版本。旧版自建版本与配置编辑有对应新 REST。预置版本独立详情当前以注册描述/元信息为主，历史版本或内置配置可编辑性仍是具体差异。预置注册列表与自建 `user-evaluators/{id}/versions`。 |
| M36 | [/modelconfig](../../../apps/web/src/app/(main)/(platform)/modelconfig/page.tsx) | `src/app/(main)/modelconfig/page.tsx` | 两边 `modelconfig/page.tsx`。同样服务端转 `/modelconfig/registry`；真正的配置和保存见 M37、M38。 |
| M37 | [/modelconfig/registry](../../../apps/web/src/app/(main)/(platform)/modelconfig/registry/page.tsx) | `src/app/(main)/modelconfig/registry/page.tsx` | `ModelConfigManager`、`ModelPricingManager` → `ModelRegistry`、`RegisteredModelEditor`、`ModelPricingEditor`。已对照模型卡、提供方选项、默认地址/数量、单项/全量连接检测和单价。旧版 32 项上限没有对应契约，显示实际数量；外部模型连接、定价和权限需实际验。 |
| M38 | [/modelconfig/web-search](../../../apps/web/src/app/(main)/(platform)/modelconfig/web-search/page.tsx) | `src/app/(main)/modelconfig/web-search/page.tsx` | `WebSearchConfig` → `WebSearchSettings`。对照启停、提供方、Tavily 密钥、当前状态和工具说明；新版只读取密钥配置标记，并用现有模型设置 REST 保存。真实密钥与联网调用需实测。 |
| M04 | [/observe/collaborations](../../../apps/web/src/app/(main)/(observation)/observe/collaborations/page.tsx) | `src/app/(main)/observe/collaborations/page.tsx` | 旧 `CollaborationExplorer` → 新 `CollaborationExplorer`。列表、游标更多、刷新、原生 Trace 参数和空态组件已查源。真实协作权限与不同来源数据分开验证。 |
| M05 | [/observe/collaborations/[collaborationId]](../../../apps/web/src/app/(main)/(observation)/observe/collaborations/[collaborationId]/page.tsx) | `src/app/(main)/observe/collaborations/[collaborationId]/page.tsx` | 同用旧 `CollaborationExplorer` → 新 `CollaborationExplorer`、`CollaborationGraph`。缩放、重置、事件与节点选择、证据与原文及返回列表已对应。已有真实 MCTS 协作图点击证据，缺原文、权限和重关联分支仍待逐项实测。 |
| M46 | [/optapi](../../../apps/web/src/app/(main)/(optimization)/optapi/page.tsx) | `src/app/(main)/optapi/page.tsx` | `ComingSoon` → `FeaturePreviewPage`。直达预告。旧第一卡是拟议 `GET /api/v1/optimal-paths` 的静态文案，新版显示能力名称。路径不是在用接口，保留为已知文案差异。 |
| M17 | [/quality](../../../apps/web/src/app/(main)/(evaluation)/quality/page.tsx) | `src/app/(main)/quality/page.tsx` | 同名旧页 `/components/quality/` → `QualityInsights` / `QualityTrendChart`。总评、分析、问题、趋势、过程、执行 6 个区域锚点俱在。时间桶可切到对应执行并进入 Trace，缺值、低样本和时窗边界仍需同源数据验证。`evaluation/quality` REST。 |
| M33 | [/quickstart](../../../apps/web/src/app/(main)/(platform)/quickstart/page.tsx) | `src/app/(main)/quickstart/page.tsx` | `quickstart/page.tsx` → `QuickstartGuide`。五阶段标签、左右栏建议和能力卡布局对应；旧页仅保存临时选中阶段，新版共享 `/v1/platform/guide` 钩子保存步骤/完成状态。失效会话、保存失败、账号切换与布局仍待双版。 |
| M47 | [/security](../../../apps/web/src/app/(main)/(platform)/security/page.tsx) | `src/app/(main)/security/page.tsx` | `ComingSoon` → `FeaturePreviewPage`。风险评估、注入防护、策略管理预告和说明对应，无策略编辑入口。 |
| M22 | [/skill-detail](../../../apps/web/src/app/(main)/(optimization)/skill-detail/page.tsx) | `src/app/skill-detail/page.tsx` | `src/app/skill-detail/page.tsx` 内联版本、配置、诊断、Trace 和命中证据。`SkillLibraryDetail` / `SkillVersionInspection` 经 Skill 库按名和版本读文件、日志、版本统计及现有诊断链接。已有版号和历史入口。旧预期/实际版本、归因计数和命中 Skill 的细项不可用旧数据契约直接补齐。 |
| M18 | [/skill-eval](../../../apps/web/src/app/(main)/(evaluation)/skill-eval/page.tsx) | `src/app/(main)/skill-eval/page.tsx` | `src/app/(main)/skill-eval/page.tsx` 内联 Skill/版本选择、总览、静态结果、用例分析/A/B 视图。`SkillEvaluation`、`SkillEvaluationOverview`、`StaticEvaluationPanel` 使用 Skill 库、专项静态结果及评测资产 REST。有效 `skill/version/view=static` 保留，`view=gray` 及 `view=trace` 分别转独立路由。旧静态报告历史和关闭动作缺完整契约。真实同源报告、错误历史 ID 尚需复验。 |
| N05 | [/skill-eval/batch](../../../apps/web/src/app/(main)/(evaluation)/skill-eval/batch/page.tsx) | 新版独立入口，固定基线无可达旧页面 | 旧 `/skill-eval/_batch/page.tsx` 的 `BatchEvaluation` 在私有目录，旧 `view=batch` 已移除。新 `BatchEvaluation` / 评测批量 REST，选择记录或数据集执行、编辑任务、启停、结果、继续评分。属独立新入口。与旧私有工具的混合条目及权限仍需分别验证。 |
| M19 | [/skill-eval/grayscale](../../../apps/web/src/app/(main)/(evaluation)/skill-eval/grayscale/page.tsx) | `src/app/(main)/skill-eval/grayscale/page.tsx` | `src/app/(main)/skill-eval/grayscale/page.tsx` → `components/eval/GrayscaleEvaluation`，数据集、评估器、对照版本、历史抽屉和单 Case 结果。`GrayscaleEvaluation` / `GrayscaleSetup` 接专项 REST，保留版本和样本、运行命令、结果与 Trace 链接。新历史是任务选择框，旧版抽屉有编辑中的未保存草稿语义、历史选择及更详细的分组图。真实性能和异步完成未验证。 |
| N06 | [/skill-eval/trajectory](../../../apps/web/src/app/(main)/(evaluation)/skill-eval/trajectory/page.tsx) | `src/app/(main)/skill-eval/page.tsx` 内原功能 | 旧 `/skill-eval?page=…&view=trace` 的用例分析及任务历史，使用 `ExecutionRecordsTable` 和 `EvalTaskPicker`。新 `TrajectoryEvaluation` 经轨迹批次、实验管理、观测和分析匹配 REST，旧 `taskId/caseRunId` 由 M18 入口转换为新 `taskId/runId`。已核对两种来源、出现错误、启停、追加、重跑入口。自动观测及旧深链同源确认仍待实测。 |
| M20 | [/skill-eval/trigger/[skillName]](../../../apps/web/src/app/(main)/(evaluation)/skill-eval/trigger/[skillName]/page.tsx) | 旧入口内联 Skill、版本联动选择，合法 URL 版本优先，否则用该 Skill 的活动版本。按版本展示运行历史。`TriggerEvaluation` 接触发集草拟、导入、编辑、运行和结果 REST；存在库按名读取 Skill 真实版本的接口。已恢复从实际版本选择；有效 URL 版、活动版、非法版回退、切换后历史请求与 URL 同步，以及刷新后的版本保留，均经 Chromium 固定数据回归验证。当前 REST 只接受正版本号；旧跨 Skill 切换、折叠区和执行诊断仍有差异。 |
| M24 | [/skill-generator](../../../apps/web/src/app/(main)/(optimization)/skill-generator/page.tsx) | `src/app/(main)/skill-generator/page.tsx` | 旧页面内联会话抽屉、Monaco、可调尺寸三栏，模型、场景、联网按钮及清空当前对话。`SkillGenerator` / `SkillGeneratorAttachments` / `SkillGeneratorFiles` 复用会话、流式执行和文件 REST，保留模型、场景、联网、编辑和发布。已恢复顶栏预览、新建对话与历史菜单、标题就地改名、会话切换和删除、分隔条调整尺寸，以及文件分组和多标签编辑。清空当前对话并保留历史缺独立契约，后台流续跑仍有差异。 |
| M25 | [/skill-history](../../../apps/web/src/app/(main)/(optimization)/skill-history/page.tsx) | `src/app/(main)/skill-history/page.tsx` | 旧页面按 Skill 名取观测数据，时间倒序、八列表格，点击行开启 TraceDrawer。新版 `SkillHistory`、`SkillExecutionDrawer` 通过相同 Skill 范围读取观测列表和统计，使用游标分页并按执行 ID 精确定位回放。页头在翻页前后显示同一执行总数。两版入口接收但不使用版本参数。旧版列表默认主执行，新版现有列表及回放包含匹配的子 Agent，数据范围差异留待确认。 |
| M26 | [/skill-opt](../../../apps/web/src/app/(main)/(optimization)/skill-opt/page.tsx) | `src/app/(main)/skill-opt/page.tsx` | 旧页面及 `_FilePreview`，左侧搜索、选定 Skill、版本和右侧预览独立保留。`SkillOptimizationCatalog` / `SkillOptimizationFilePreview` 走优化 REST 读目录、选中版本和懒加载文件。筛选目录时保留已选优化目标和版本，已用 Chromium 固定数据复验。分页为新版游标。 |
| M27 | [/skill-opt/[name]/[version]](../../../apps/web/src/app/(main)/(optimization)/skill-opt/[name]/[version]/page.tsx) | `src/app/(main)/skill-opt/[name]/[version]/page.tsx` | 旧页面与 `_FileDiff`，按名与版进入、选文件、问题/对话及候选对比。`SkillOptimizationWorkspace` / `SkillOptimizationSessions` / `SkillCandidateRecords` 经优化 REST 处理版本、预览、方案、重测和发布。新版预览可收起，候选和外部验证字段已查。运行时绑定、历史候选、真实发布和返回未做本轮实测。 |
| M48 | [/skill-release](../../../apps/web/src/app/(main)/(optimization)/skill-release/page.tsx) | `src/app/(main)/skill-release/page.tsx` | 旧 `ComingSoon` 的发布预告与规划文字。`FeaturePreviewPage feature="skill-release"` 预告，无业务 REST。旧发布预告对应，前轮验证双语入口。真实发布继续从生成/优化/工作台。 |
| M23 | [/skill-workbench](../../../apps/web/src/app/(main)/(optimization)/skill-workbench/page.tsx) | `src/app/(main)/skill-workbench/page.tsx` | `src/app/(main)/skill-workbench/page.tsx` → `SkillWorkbenchShell`，会话深链、绑定来源、左右工作区、调试评测。`SkillWorkbench` 经工作台/Skill 库 REST 管会话、上传文件、正式资产绑定、发布、视图和任务记录。已查 `sessionId` 选择及嵌入视图，真 Agent 挂附件、保存/恢复流、证据回读仍待同样样本实测。 |
| M21 | [/skills](../../../apps/web/src/app/(main)/(optimization)/skills/page.tsx) | `src/app/(main)/skills/page.tsx` | `src/app/(main)/skills/page.tsx` → `SkillWorkbenchShell` 或管理模式 `SkillRegistry`。默认 `SkillWorkbench`，`openSkillId` 查询进入 `SkillLibraryCatalog`。工作台/目录各走现有 REST。旧 UUID 可打开对应管理资产，新仅开启目录。新版 REST 以名称寻址，此轮无法稳定解析旧 UUID。 |
| M03 | [/trace](../../../apps/web/src/app/(main)/(observation)/trace/page.tsx) | `src/app/(main)/trace/page.tsx` | 旧版页内列表及 `TraceFilterBar` → `TraceSearch`、`TraceFilterBar`、`TraceListTable`。统计、快捷和高级筛选、列宽与列显隐、底部分页、三项操作都有对应代码。会话中途失效的重登入口已补列表筛选和页码，详情见 N01。候选计数和普通实验评分回链仍缺对应 REST 字段。 |
| N01 | [/trace/[traceId]](../../../apps/web/src/app/(main)/(observation)/trace/[traceId]/page.tsx) | `src/app/(main)/trace/page.tsx` 内原功能 | 旧 `/trace` 页内会话详情 → `TraceWorkspace`、`TraceTimeline`、`TraceSpanDetails`。运行中刷新、父子链路、标签、导出及回流入口已查源。会话中途失效后保留子 Span 和返回列表筛选。已有真实 OpenCode 父子 Trace 联调证据，原始输入逐字段比对仍依赖同源采集。 |
| M41 | [/usage](../../../apps/web/src/app/(main)/(platform)/usage/page.tsx) | `src/app/(main)/usage/page.tsx` | `UsageOverview`、`UsageFeatureDrawer` → `UsageAccessGate`、`UsageOverview`、`UsageFeatureDrawer`。管理开关、时间窗、用量趋势、排序、功能明细下钻已对照，走管理员用量 REST；需以相同事件验证统计口径、非管理员和关闭开关。 |
| M06 | [/version-analysis](../../../apps/web/src/app/(main)/(observation)/version-analysis/page.tsx) | `src/app/(main)/version-analysis/page.tsx` | 旧版页内 Trace 标签和实验资产两个来源 → `VersionAnalysis`、`VersionWorkspaceTabs`。Trace 标签筛选、版本对比—详情—Trace 下钻、摘要和导出已查源。旧实验资产来源缺相应查询，覆盖率与分数口径需同样本比较。 |
| M07 | [/version-management](../../../apps/web/src/app/(main)/(observation)/version-management/page.tsx) | `src/app/(main)/version-management/page.tsx` | 旧版版本、业务标签两个分组 → `VersionManagement`。同前缀新增、编辑、删除反馈和使用次数已对应。旧创建时间缺字段，仍需核对已关联标签与权限限制。 |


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

### 2026-12-03 · 四个模块的子界面源码复查

对照固定 master `3aedcc9ad` 与当前重构工作树。以下记录从页面入口追到实际渲染组件。先前的 56 个入口巡检和局部交互验证只覆盖各自记录的操作。这四个模块仍需按下表处理差异并签收。

| 子界面 | master 源码 | 新版源码 | 可见差异或复验项 |
| --- | --- | --- | --- |
| 诊断分析 · 列表 | `src/app/(main)/fault/page.tsx:388` | [FaultHistory.tsx:185](https://gitcode.com/openeuler/agent-insight/blob/c3f8b424a45cc808e67284647147f72ab3e1ca66/apps/web/src/components/diagnosis/FaultHistory.tsx#L185) | 统计卡、筛选、列表和分页均有对应。新版还按异常标记、Trace 失败状态或故障类型判定异常，旧版按故障和工具错误判定。筛选与计数需对同一样本核对。 |
| 诊断分析 · 执行详情、节点证据、对话与历史 | `src/app/(main)/fault/page.tsx:782,1008` | [FaultExecutionDetail.tsx:225](https://gitcode.com/openeuler/agent-insight/blob/c3f8b424a45cc808e67284647147f72ab3e1ca66/apps/web/src/components/diagnosis/FaultExecutionDetail.tsx#L225) | 旧页显示执行会话标题并在对话前展示 Agent 调试卡。新版增加顶栏「发起诊断」「Agent 调试」，卡片需展开。旧历史条目展示标题、时间和消息数，新历史条目只展示时间。 |
| 诊断分析 · 发起及报告 | `src/app/(main)/fault/page.tsx:209`、`src/components/observe/AgentDebugCard.tsx:458` 和 `src/components/diagnosis/DiagnosisRunPanel.tsx:69` | [AgentDebugPanel.tsx:198](https://gitcode.com/openeuler/agent-insight/blob/c3f8b424a45cc808e67284647147f72ab3e1ca66/apps/web/src/components/diagnosis/AgentDebugPanel.tsx#L198)、[DiagnosisForm.tsx:78](https://gitcode.com/openeuler/agent-insight/blob/c3f8b424a45cc808e67284647147f72ab3e1ca66/apps/web/src/components/diagnosis/DiagnosisForm.tsx#L78)、[DiagnosisRunView.tsx:153](../../../apps/web/src/components/modules/diagnosis/DiagnosisRunView.tsx#L153) | 保留从运行结果导入报告，另有选择 Trace 的新入口。旧报告在同一工作区可连左侧 Trace 树定位，旧任务摘要和模块卡在新版独立报告用通用发现列表及 Trace 链接呈现。旧版的重跑仅供实验 Case，独立 Trace 报告取消与重跑归后续能力。 |
| Skill 工作台 · 会话、历史与分栏 | `src/components/skill-workbench/SkillWorkbenchShell.tsx:1216` | [SkillWorkbench.tsx:384](../../../apps/web/src/components/modules/optimization/workbench/SkillWorkbench.tsx#L384)、[CopilotLayout.tsx:10](../../../apps/web/src/components/modules/optimization/workbench/CopilotLayout.tsx#L10) | 两版都有桌面分栏和历史入口。新版从较宽断点才展示可拖拽分栏，窄屏堆叠。选择会话、左右栏占比与窄屏仍需同尺寸对照。 |
| Skill 工作台 · 人机对话 | `src/components/skill-workbench/GenerationConversation.tsx:213,396` 和 `OptimizationConversation.tsx` | [SkillGenerator.tsx:168](../../../apps/web/src/components/modules/optimization/SkillGenerator.tsx#L168)、[SkillOptimizationSessions.tsx](../../../apps/web/src/components/modules/optimization/SkillOptimizationSessions.tsx) | 旧对话有思考、工具调用与结果的展开，并能重查后台任务恢复进行中的生成。新版普通生成和历史主要展示消息及状态，交互运行时另用卡片呈现。新版重开可恢复已保存历史，进行中的生成仍依赖原连接。 |
| Skill 工作台 · 选资产、文件与详情 | `src/components/skill-workbench/SkillManagementPicker.tsx:66`、`SkillDetailWorkspace.tsx:127`、`SkillWorkbenchShell.tsx:1504` | [WorkbenchAssetPicker.tsx:47](../../../apps/web/src/components/modules/optimization/workbench/WorkbenchAssetPicker.tsx#L47)、[SkillWorkbench.tsx:305](../../../apps/web/src/components/modules/optimization/workbench/SkillWorkbench.tsx#L305) | 旧版可在右栏独立选择正式版本后直接切评测或实验。新版先预览，未绑定时只能看文件，切页签恢复会话资产。旧详情的门禁、修复和发布已分到评测区或左栏。 |
| Skill 工作台 · 静态评测、实验、优化与发布 | `src/components/skill-workbench/StaticEvaluationPanel.tsx:56`、`ExperimentPanel.tsx:133`、`OptimizationRecordDiff.tsx:102`、`SkillWorkbenchShell.tsx:1602` | [WorkbenchStaticQuality.tsx:20](../../../apps/web/src/components/modules/optimization/workbench/WorkbenchStaticQuality.tsx#L20)、[WorkbenchExperiments.tsx:232](../../../apps/web/src/components/modules/optimization/workbench/WorkbenchExperiments.tsx#L232)、[SkillCandidateRecords.tsx:26](../../../apps/web/src/components/modules/optimization/SkillCandidateRecords.tsx#L26) | 静态入口有对应。旧实验是三张预设卡进入共享四步向导，新版直接填表。旧优化使用 Monaco 差异组件和发布模态，新版为可折叠的并排文本和浏览器确认。 |
| Skill 管理中心 · 目录与筛选 | `src/app/(main)/config/skills/page.tsx` → `src/app/(main)/skills/page.tsx:53` → `src/components/skills/SkillCatalogV2.tsx:3278` | [config/skills/page.tsx:7](../../../apps/web/src/app/(main)/(optimization)/config/skills/page.tsx#L7)、[SkillLibrary.tsx:149](../../../apps/web/src/components/modules/optimization/library/SkillLibrary.tsx#L149) | 旧版有「全部／已激活／未激活」和四项统计，新版以分类、来源及总数呈现。激活状态、七天调用、待优化需按真实数据口径恢复。 |
| Skill 管理中心 · 卡片、详情与版本 | `src/components/skills/SkillCatalogV2.tsx:603,1886,3040,3375` | [SkillCatalogCard.tsx:54](../../../apps/web/src/components/modules/optimization/library/SkillCatalogCard.tsx#L54)、[SkillLibrary.tsx:367](../../../apps/web/src/components/modules/optimization/library/SkillLibrary.tsx#L367) | 旧卡片显示激活与运行、流程进度、引用 Agent、七天调用及成功率。新版主要展示分类、版本和描述。旧版在原列表打开「概览／内容／版本／运行记录」右侧抽屉，版本页可做双版本差异。新版按名称跳详情页，以版本链接和连续章节显示。旧 UUID 链接另有历史映射依赖。 |
| Skill 管理中心 · 新建、上传、激活与删除 | `src/app/(main)/skills/page.tsx:83`、`src/components/skills/SkillCatalogV2.tsx:2978,3399` | [SkillLibrary.tsx:118](../../../apps/web/src/components/modules/optimization/library/SkillLibrary.tsx#L118)、[SkillCatalogCard.tsx:89](../../../apps/web/src/components/modules/optimization/library/SkillCatalogCard.tsx#L89)、[SkillLibraryActions.tsx:185](../../../apps/web/src/components/modules/optimization/library/SkillLibraryActions.tsx#L185) | 两版都有三种新建方式，旧版上传完留列表，新版跳版本详情。旧整 Skill 删除为应用确认框，新版为浏览器确认框。版本删除两版仍用浏览器确认。 |
| 模型注册 · 页面、列表、卡片与右栏 | `src/app/(main)/modelconfig/registry/page.tsx` → `src/components/config/ModelConfigManager.tsx:436,522,558,747` | [ModelConfiguration.tsx:159](../../../apps/web/src/components/modules/platform/ModelConfiguration.tsx#L159)、[RegisteredModelCard.tsx:61](../../../apps/web/src/components/modules/platform/RegisteredModelCard.tsx#L61) | 新版保留列表、默认和检查区。旧容量卡的 `n/32`、文档卡、模型卡的请求头数量和 Key 掩码在新版没有同样显示。新版 REST 当前仅返回凭据是否已配置，不应为恢复掩码而返回原 Key。 |
| 模型注册 · 供应商与新增／编辑 | `src/components/config/ModelConfigManager.tsx:1080,1320,1362,1404` | [ModelProviderPicker.tsx:24](../../../apps/web/src/components/modules/platform/ModelProviderPicker.tsx#L24)、[RegisteredModelEditor.tsx:101](../../../apps/web/src/components/modules/platform/RegisteredModelEditor.tsx#L101) | 供应商选择器有对应。旧表单按行添加和移除请求头，协议与连接超时藏在「高级设置」，新建默认 60 秒。新版是 JSON 密码输入框、常显协议和超时，空配置显示 30 秒，密钥与头支持独立清除。 |
| 模型注册 · 检测、默认／删除及单价 | `src/components/config/ModelConfigManager.tsx:582,835`、`ModelPricingManager.tsx:112` | [ModelConfiguration.tsx:223](../../../apps/web/src/components/modules/platform/ModelConfiguration.tsx#L223)、[ModelConfiguration.tsx:263](../../../apps/web/src/components/modules/platform/ModelConfiguration.tsx#L263)、[ModelPricingEditor.tsx:127](../../../apps/web/src/components/modules/platform/ModelPricingEditor.tsx#L127) | 旧右栏同时显示健康徽标、检测详情和文档卡，新版显示简化反馈并增加逐项检测按钮。移除确认和单价表已接新接口，需分别检查默认切换、普通角色只读、失败反馈和持久化。 |

补做的隔离验证使用新版生产构建、新建账号和 PostgreSQL／ClickHouse。

- **诊断分析。** Chrome 对正常和异常 Trace 分别筛选，选择异常执行，展开 Agent 调试证据，发起规则诊断并刷新读回，返回原执行后筛选保留。另一普通成员只能查自己的执行，无法直达他人报告。管理员可查全部测试执行。双实例测试验证正常和异常报告均能跨实例读取，旁观成员不能代发诊断。
- **Skill 工作台。** Chrome 上传文本附件后，以真实 OpenCode v2.0.32 请求本地模型夹具，夹具核对附件原文。主动停止断开模型流，刷新后可重开同一会话并恢复已保存的附件、消息和文件。页面静态门禁通过、发布正式 v1，库中读回的 `SKILL.md` 与发布文件一致。另在生成进行中刷新，实际确认连接断开，历史仍可读，本轮结果未生成。OpenCode V1 交互服务的授权与提问仍待实机验收。
- **Skill 管理中心。** Chrome 验证管理员上传无效目录后重试成功、查看嵌套文件并下载核对 ZIP、创建 v2。取消删除未发请求，删除当前 v1 收到 409，激活 v2 后重试删除 v1 成功。普通用户能管理自己的 Skill，管理员的 Skill 不出现在其目录，已知深链也无法读取或删除。企业实际市场、旧抽屉深链和整 Skill 删除仍待双版实测。
- **模型注册。** Chrome 在真实 REST 与数据库上保存两项隔离模型配置，模型使用本地 HTTP 响应夹具。供应商返回 401 后重试，检测和取消、切换默认并刷新读回、编辑时凭据隐藏、取消移除和确认移除均通过。默认模型经过评测配置的正式服务实际发出业务请求并读回已保存的路由结果。空凭据配置的模型请求不携带 API Key 或自定义头。真实第三方供应商及单价维护的双版页面操作仍待验证。

### 2026-12-03 · 按子界面恢复交互

- **模型注册 · 新增和编辑。** 已恢复表单中的供应商重选、返回列表、名称和地址字段顺序、逐行增删请求头，以及默认折叠的协议与超时设置。新建默认 60 秒，已有值继续读回。固定 master 的 Chrome 确认这组结构，旧重构生产构建重复检查失败。候选生产构建通过同样的 Chrome 检查，并用本地模型夹具和实际 REST 验证重复请求头被拦截、连接失败后重试、凭据隐藏、默认模型实际被评测调用和删除确认。旧版右栏文档卡、状态和容量样式，以及只有旧端暴露的凭据展示仍待逐项核对。
- **模型注册 · 供应商预设。** 固定 master 与新版均包含 37 家，原先有 10 家的显示名、端点、默认模型、建议模型或文档地址不同。已恢复对应配置。源码执行校验覆盖顺序、分类、名称、初始缩写、地址、默认值和建议项。供应商标识与提示文案仍待核对。
- **Skill 管理中心 · 目录、抽屉与创建。** 已恢复上传后留在目录、从卡片打开同页右抽屉、概览／内容／版本／运行记录四个页签、两版本文件对比，以及整 Skill 的应用内删除确认。隔离生产 Chrome 完成实际上传、ZIP、版本激活及删除重试、普通账号资产隔离、Escape 关闭和 Cmd 点击独立详情。旧目录的激活筛选和统计仍缺同口径数据。逐行高亮及活跃版本删除按钮的显示条件仍待对齐。
- **诊断分析 · 执行、报告和会话。** 已恢复默认 Agent 调试卡、原执行工作区内的报告和左侧 Trace 树、历史抽屉的分组和新增操作。隔离 Chrome 验证唯一调试读取、报告旧链接和直达、证据在 Trace 未加载时排队并在回包后原地定位、错误返回目标不显示无关 Trace、两次对话及角色隔离。未打开会话的列表仍只有创建时间，旧功能卡和部分报告字段仍需数据。
- **Skill 工作台 · 独立资产和实验入口。** 已恢复右栏独立选择正式资产后切换评测、实验或优化，左会话继续绑定原版本。恢复详情工具栏和三种实验预设进入四步向导。Chrome 用本地模型服务验证触发用例两条各得 100，用真实 OpenCode 执行 A/B 读取 100 和 0。已有 Trace 的用例评测验证了在本实验修改预期答案，报告读回新答案并按它评分，已发布评测集保留原答案。当前原生用例评测要求固定数据集，向导在第一步约束，旧版直接按 Trace 无数据集的流程仍待恢复。

### 2026-12-03 · 模型右栏、版本差异和候选发布

- **模型注册 · 右栏、检查和删除。** 固定 master 的浏览器确认「当前默认」「健康检查」「相关文档」顺序、文档页内锚点及 `n / 32` 显示。新版恢复这些区域、每项健康状态和实际检测详情、批量重新检查及取消、原有的删除确认文案。隔离生产 Chrome 验证真实模型夹具一项成功、一项失败，取消后的重新检查，以及确认弹窗初始焦点、Escape 取消、删除请求期间按 Escape 不关窗和成功后刷新状态。32 为旧版展示值。新版未执行检查时保留「未检测」，凭据明细和供应商标识仍待恢复。
- **Skill 管理中心 · 版本。** 生产 Chrome 使用同一 Skill 的两个真实保存版本，验证新增、删除各一行、对应行着色、激活版本无删除入口、对活跃版本直发删除仍返回 409、非活跃版本实际删除返回 204，以及跨账号访问返回 404。长文件按比较能力回退。旧目录激活判定来自七天调用、引用 Agent 和上传标记，待优化数来自活跃版本最近静态评估中的高、中风险项。现有目录结果仍缺可按账号批量读取的同口径指标。
- **Skill 工作台 · 发布候选。** 已恢复专用确认弹窗和四项发布信息。Chrome 验证取消和 Escape 返回原按钮，不发送发布请求。请求期间 Escape 保持弹窗，注入一次 503 后在弹窗聚焦并显示定位编号，重试以实际 REST 发布待验证 v3，仍由 v2 生效。成功后焦点进入 v3 的独立版本链接，文件逐字一致。发布前展示「发布时分配」，基线加一与并发分配的实际版本可能不同。优化记录的完整 Monaco 交互与发布后的验证操作仍需逐项复查。

### 2026-12-03 · 组件内子界面复查

| 模块 | 本轮逐项定位 | 仍有差异或需要复验 |
| --- | --- | --- |
| 诊断分析 | 旧 `AgentDebugCard.tsx:397–435` 空闲卡对应新版 [AgentDebugPanel.tsx](https://gitcode.com/openeuler/agent-insight/blob/c3f8b424a45cc808e67284647147f72ab3e1ca66/apps/web/src/components/diagnosis/AgentDebugPanel.tsx)。执行尚未启动诊断、提交、失败和已归档报告分别由实际任务状态驱动。 | 同源 Trace 下异常列表的计数和筛选口径、未打开会话的实际标题与消息数、旧归档报告的模块卡仍待核对。 |
| Skill 工作台 | 旧 `OptimizationRecordDiff.tsx:48–107` 对应新版候选差异。文件清单、文件类型、增删行、内联和并排是独立检查项。 | 旧 Monaco 的编辑器级高亮和滚动交互尚未对齐。普通生成中的工具过程、刷新后恢复进行中的任务、直接按 Trace 创建无需评测集的实验仍待处理。 |
| Skill 管理中心 | 旧 `SkillCatalogV2.tsx:762–881,1935–2134` 对应新版 [SkillLibrary.tsx](../../../apps/web/src/components/modules/optimization/library/SkillLibrary.tsx) 与 [SkillCatalogVersionComparison.tsx](../../../apps/web/src/components/modules/optimization/library/SkillCatalogVersionComparison.tsx)。顶部版本切换、版本时间线、逐行操作、对比选择和返回保留选择单独验收。 | 当前目录 REST 缺少旧版激活筛选和统计所用的批量指标。旧版本对比按 Execution 的评分、故障和执行时延计算日常用量、成功率和 P95，新接口按用户上报、已索引且带明确版本的 Trace 和代表 Span 计算，作者也未返回。历史 UUID 链接仍需映射。企业市场入口待接入实际环境复验。 |
| 模型注册 | 旧 `ModelConfigManager.tsx:955–998,1170,1225` 对应共享 [ModelProviderLogo.tsx](../../../apps/web/src/components/modules/platform/ModelProviderLogo.tsx)、注册卡及编辑表单。新版供应商目录与原版 37 项标识和提示一致。 | 旧密钥掩码和请求头数量在新版读取契约无对应字段。初次检测前显示实际未检测状态。实连第三方供应商及普通用户单价页面仍待验收。 |

同一生产候选构建使用隔离 PostgreSQL、ClickHouse 和 Chrome 复验。诊断执行详情的中英文四维卡和真实启动归档通过。工作台用真实保存的三文件候选验证文件新增、删除、修改，行号、增删统计、并排占位和切换文件保留模式。Skill 管理中心用五个实际保存版本验证前后、快捷键、更多、勾选与返回保留、版本激活及删除。模型注册用实际 REST 写入并重读单价和模型配置，以本地模型响应夹具验证模型连接、评测使用默认模型及无效单价拦截。供应商彩色图标、单色回退、缩写回退及专用说明用同一受控图片响应在两版复验。

复核还发现了两个主流程用例未覆盖的状态。切换模型供应商时原地址和模型仍会留在表单，已根据 master 补齐默认地址、模型和协议更新，隔离 Chrome 验证切换和粘贴完整请求地址。两版文件对比原先会把新增或删除的空文件当成无变化，最终生产构建通过新增、删除与不变三个空文件用例。最终 UT 508 项通过，1 项跳过，0 失败。生产构建及改动文件一致性检查通过。

### 2026-12-03 · 报告、内容与模型检测复查

- **尚未打开的诊断会话。** master `src/app/(main)/fault/page.tsx` 的历史行以首条用户消息前 60 个字作标题，计数来自保存的消息数组。新版现有历史 REST 的主记录只有会话 ID 和时间，正文分开保存在同项目、同账号的会话文档。要恢复列表，同时覆盖历史旧记录并避免逐条查询，需要 Foundation 一次批读该账号的会话摘要，诊断在现有响应附带标题和消息数。角色和执行归属仍由现有服务校验。
- **模型注册的检测结果。** master `ModelConfigManager.tsx:706–716,1017–1022` 分别显示普通失败、超时和取消。新版在模型适配器保留实际超时原因，经现有错误响应传递给列表卡、健康检查和保存表单。拒绝访问或上游返回无效响应继续显示连接失败。

- **Skill 管理中心的概览和内容。** 固定 master `SkillCatalogV2.tsx:1328–1430,2508–2616` 对应新版管理抽屉。浏览器使用隔离 REST 检查已选版本在同页切到内容、分析和优化固定当前版本、实际打开新标签并保留原抽屉、嵌套目录、原始 Markdown、UTF-8 字节数、超大文件提示和下载 ZIP 解包。
- **Skill 工作台的静态评测。** 固定 master `StaticEvaluationPanel.tsx:93–189` 对应新版 [WorkbenchStaticQuality.tsx](../../../apps/web/src/components/modules/optimization/workbench/WorkbenchStaticQuality.tsx)。正式版本和 v0 草稿均在 Chrome 触发真实静态评测并读回，覆盖空态、请求等待、阻断、无问题、建议和证据，以本机模型夹具生成修复候选并刷新复核历史。该次验收只覆盖规则结果，六维评分见后续迁移记录。
- **连接超时复验。** 实际连接 10 秒后超时，三处界面显示对应状态及错误码，另一快速模型仍成功。模拟上游 HTTP 401 显示普通连接失败。停止延迟后同一配置重查通过。后端单测另覆盖响应已发头部、读取正文时到达时限。

- **诊断报告的维度证据。** 固定 master `AgentDebugCard.tsx:581–674` 对应新版 [AgentDebugPanel.tsx](https://gitcode.com/openeuler/agent-insight/blob/c3f8b424a45cc808e67284647147f72ab3e1ca66/apps/web/src/components/diagnosis/AgentDebugPanel.tsx) 的可展开模块卡。双实例隔离环境归档含真实工具失败的 System 报告，由第二实例读回。同一节点的两份不同分析理由同时保留，Chrome 点击唯一的证据链接在当前页高亮真实 Trace 节点。没有独立分析结果的 Memory 维度有明确说明。
- **统一复验。** 最终生产构建、接口类型检查及 37 个改动输入文件一致性检查通过。完整 UT 512 项通过，1 项 Qoder JetBrains 打包跳过，0 失败。

### 2026-12-03 · 观测详情与跨页筛选复查

| 子界面 | 固定 master 与新版 | 本轮调整与剩余差异 |
| --- | --- | --- |
| N01 · Trace 调用树 | 旧 `AgentTraceView.tsx:1382–1564,1977–1980` → 新 [TraceTimeline.tsx](../../../apps/web/src/components/modules/observation/TraceTimeline.tsx) | 类型快捷项和筛选恢复多选及祖先保留，显示明确采集的 Chain。宽树恢复 Token、开始时间、耗时的顺序，开始时间用实际记录。未采集的原始模型请求仍无法逐字复核。 |
| M02 · Agent 概览 | 旧 `agents/page.tsx:982–1071,1393–1417` → 新 [AgentOverview.tsx](../../../apps/web/src/components/modules/observation/AgentOverview.tsx) | 精确时间弹窗恢复遮罩和关闭按钮，确认才写入。REST 排他上界经过界面转换以包含所选时刻。诊断入口保留归属和平台，链路追踪另保留主／子范围。诊断历史当前筛选未区分主子。 |
| M06 · 版本分析 | 旧 `version-analysis/page.tsx:343,407–435,488–517,619–660` → 新 [VersionAnalysis.tsx](../../../apps/web/src/components/modules/evaluation/VersionAnalysis.tsx) | 默认 Token 和首个有 Trace 的版本，表格选择与图表打开详情独立。表格还原版本说明和真实颜色。题目作用于比较，所选版本的 Trace 详情和导出使用 Agent、框架和时段。旧实验资产来源仍需后端查询支持。 |
| M01 · 看板 Agent 抽屉 | 旧 `dashboard/page.tsx:1360–1495` → 新 [FleetDrilldown.tsx](../../../apps/web/src/components/modules/observation/FleetDrilldown.tsx) | 恢复独立指标卡、调用次数／P95 双轴、工具模型调用趋势、榜单和慢 Trace 详情列。仍按现有查询聚合同名 Agent。现有 REST 缺区分参与 Trace 与执行次数的数据，平均执行步数当前无样本。 |
| M07 · 标签创建日期 | 旧标签卡展示已保存的创建日期，新 `009-observation-trace-tags.sql` 的标签目录没有对应字段。 | 恢复需要数据模型和历史数据策略。随机 ID 与绑定时间均不能证明创建日期。 |

- **Agent 概览。** Chrome 使用 PostgreSQL／ClickHouse 隔离服务实际接收入库三条 OTLP Trace，读到系统 OpenCode 主、子 Agent、个人 OpenCode 和系统 Hermes 四张同名卡。验证遮罩和关闭取消、恢复焦点、反向范围、起止相等、任一端为空和双空，及结束时刻包含而晚 1 毫秒排除。链路追踪按主／子筛选读回真实记录，系统和个人诊断下钻按归属和平台排除另一类同名记录。
- **调用树及版本分析。** 同一生产构建配隔离 REST 夹具。Chrome 验证工具与模型类型叠加、祖先保留、Chain 与普通 Span 分开、搜索／耗时／Token 组合、清除及真实纳秒字段的宽窄列布局，及悬浮提示的毫秒级起止时间。新版「用户」类型仍覆盖其他消息角色，旧版的独立角色口径待逐一核对。版本分析验证默认有样本的版本、点击行与图表的不同动作、改变时段与题目保留选中，详情和导出仍读两条版本 Trace，导出的 JSON 含完整选中统计。旧版筛选候选计数和详情图每点多指标提示仍待核对。
- **看板 Agent 抽屉。** 使用本地预览现存 Trace 读回的真实统计验证参与 Trace 数、工具／模型平均次数、调用整数刻度与 P95 秒刻度、图例关闭与恢复右轴、保留时段和平台的 Trace 链接，以及 Escape 关闭。图表单位单测覆盖不同数量级的柱与曲线。

统一生产构建和应用源码一致性核对通过。完整 UT 513 项通过，1 项 Qoder JetBrains 打包跳过，0 失败。

### 2026-12-03 · 观测角色、原文与图表复查

| 子界面 | 固定 master 与新版 | 验收结果 |
| --- | --- | --- |
| N01 · Trace 消息角色 | 旧 `agent-trace.ts:812–823`、`AgentTraceView.tsx:1387,3313–3317` → 新 [TraceTimeline.tsx](../../../apps/web/src/components/modules/observation/TraceTimeline.tsx) | 隔离 Chrome 验证 User 只匹配已记录的用户角色或旧用户标记，其他消息有独立筛选并保留真实角色，普通 Span 和 LLM 仍为各自类型。键盘打开用户正文、多选与重置、时间列回归均通过。 |
| M04–M05 · 协作图原文 | 旧 `CollaborationExplorer.tsx:77–98,151–156` → 新 [CollaborationExplorer.tsx](../../../apps/web/src/components/modules/observation/CollaborationExplorer.tsx) | Chrome 复现未关联节点错误回退到根 Trace。修复后仅使用来源节点已关联的 Trace，查看会话原文按已记录子树，点击事件使用确切的消息或工具锚点。隔离夹具验证未关联、子会话、两类锚点和分页清除旧原文；现有 OpenCode 存档的真实 Trace 也验证了锚点记录读回。 |
| M06 · 版本图表悬浮 | 旧 `version-analysis/page.tsx:588–613,700–718,857–928` → 新 [VersionAnalysis.tsx](../../../apps/web/src/components/modules/evaluation/VersionAnalysis.tsx) | 两图恢复比较计数或详情状态、原始输入及四项实测指标，未完成有独立色。Chrome 验证单位、缺值显示、键盘和有效新页，无链接不误跳转。同一构建回归选择、筛选与 JSON 下载。旧资产来源、筛选候选计数、折线绘制和原生链接菜单仍有差异。 |
| M01 · 仪表盘可靠性 | 旧 `dashboard/page.tsx:467–527,545–564,622–704` → 新 [FleetDrilldown.tsx](../../../apps/web/src/components/modules/observation/FleetDrilldown.tsx) | 恢复六项卡片、级别占比、故障模式恢复结果和近期 Trace 入口。隔离数据库上报六条测试 Trace，四条标记为异常、一次恢复、一条异常没有级别。Chrome 验证聚合、故障级别分母、筛选、零异常状态和真实 Trace 跳转。近期按实际 Trace 执行时间排列，旧版 RAS 事件时间和一条运行同时多个模式未通过当前 REST 提供。 |

生产构建通过。完整 UT 515 项通过，1 项 Qoder JetBrains 打包跳过，0 失败。共享图表默认使用方的双轴、图例及键盘操作通过回归。

### 2026-12-03 · 四个模块的逐组件复核

| 子界面 | 固定 master 与新版 | 本轮结果及仍需核对 |
| --- | --- | --- |
| M29 · 诊断时间筛选 | 旧 `src/app/(main)/fault/page.tsx:442–477`、`src/components/ui/select.tsx` → 新 [FaultHistory.tsx](https://gitcode.com/openeuler/agent-insight/blob/c3f8b424a45cc808e67284647147f72ab3e1ca66/apps/web/src/components/diagnosis/FaultHistory.tsx) | 固定 master 浏览器显示四项。新版此前额外显示 3 小时、30 天；普通入口恢复四项，已有带这些值的 URL 仍显示当前范围。展开样式仍是浏览器原生选择器，需要继续对照旧版页内浮层。异常筛选在新版额外使用 Trace 状态及已上报异常标记。同源失败统计与报告模块差异仍按上表保留。 |
| M23 · 会话分栏和历史面板 | 旧 `SkillWorkbenchShell.tsx:1193–1289,1409–1441` 与 `workbench-layout.ts` → 新 [CopilotLayout.tsx](../../../apps/web/src/components/modules/optimization/workbench/CopilotLayout.tsx)、[SkillWorkbench.tsx](../../../apps/web/src/components/modules/optimization/workbench/SkillWorkbench.tsx) | 双版浏览器复现旧版历史遮罩只覆盖会话栏，新版遮住整页，且 960、800 像素宽度会堆叠。本轮恢复左栏范围和左右分栏，默认 410 像素，以 320 像素为会话栏下限。历史面板恢复最近分组、数量和资产绑定状态。 |
| M23–M24 · 生成与优化对话 | 旧 `SkillWorkbenchShell.tsx`、`GenerationConversation.tsx:213,396`、`ConversationProcessDisclosure.tsx`、`OptimizationConversation.tsx` → 新 [SkillWorkbench.tsx](../../../apps/web/src/components/modules/optimization/workbench/SkillWorkbench.tsx)、[SkillGenerator.tsx](../../../apps/web/src/components/modules/optimization/SkillGenerator.tsx)、[SkillOptimizationSessions.tsx](../../../apps/web/src/components/modules/optimization/SkillOptimizationSessions.tsx) | 既有浏览器证据覆盖保存的会话、文件、附件和发布。进行中的普通生成刷新后会中断，旧版任务恢复与工具过程仍待对齐。旧评测工作台允许直接按 Trace 发起无数据集的用例评测，新版原生入口要求数据集。 |
| M28 · 版本抽屉运行记录 | 旧 `SkillCatalogV2.tsx:2651–2847` → 新 [SkillLibrary.tsx](../../../apps/web/src/components/modules/optimization/library/SkillLibrary.tsx) | 恢复默认当前版本及全部切换、状态和 Agent 筛选、统计和六列表格。Trace ID 可复制，仍可展开执行证据并打开 Trace。新版以调用者已索引 Trace 的已加载记录为统计范围，沿用 REST 游标。旧版以 Execution 记录为范围并限制 200 条。旧版页签角标、同源真实样本计数及企业市场双版验证待继续。 |
| M28 · 企业同步与本地上传 | 旧 `skills/page.tsx:55–171`、`SkillRegistry.tsx:44–209` → 新 [SkillLibrary.tsx](../../../apps/web/src/components/modules/optimization/library/SkillLibrary.tsx)、[SkillLibraryActions.tsx](../../../apps/web/src/components/modules/optimization/library/SkillLibraryActions.tsx) | 旧版企业页按组织模式显示，批量同步后可展开失败项并返回目录。新版按服务启用状态显示，成功后留在面板展示本次结果并可刷新。新版上传已回目录；旧全宽上传按钮、文件夹说明与日志区仍需对齐。两版完整验证需要实际企业供应源。 |
| M37 · 内置单价、补价和权限 | 旧 `ModelPricingManager.tsx:107–211` 与旧 `default-models.json` → 新 [ModelPricingEditor.tsx](../../../apps/web/src/components/modules/platform/ModelPricingEditor.tsx)、[Foundation 单价读取](../../../packages/core/foundation/model-config/model-pricing-view.ts) | 双版浏览器复现同一折叠区旧版 18 项、新版 0 项。Foundation 已通过现有 REST 返回固定 master 的 18 项及对应缓存单价、上下文窗口。管理员写价、普通账号读价沿用原权限，单价按模型名前缀匹配，自定义优先。缺价列表仍来自当前账号注册模型，旧版来自已上报执行；观测成本计算和真实第三方供应商另有待验项。 |

浏览器在 1440、1024、960 和 800 像素宽度验证工作台左右分栏、左栏历史遮罩、Escape 和选取历史会话。方向键设置的分栏宽度在刷新后读回。相同生产版本使用现有预览账号验证诊断四个时间选项、3 小时和 30 天直达，以及模型单价折叠、展开和 18 项只读参考。Skill 运行记录使用隔离 REST 样本验证成功、失败、未上报字段、游标、筛选、Trace 复制和不影响独立详情。实际预览账号下的四个 Skill 没有已关联运行，未用该库签收运行记录的数据口径。

### 2026-12-03 · 评测报告、用例与图表子界面

| 子界面 | 固定 master 与新版 | 复验范围 |
| --- | --- | --- |
| M06 · 版本详情图表 | 旧 `version-analysis/page.tsx:909–927` → 新 [ObservationMetricChart.tsx](../../../apps/web/src/components/modules/observation/ObservationMetricChart.tsx)、[VersionAnalysis.tsx](../../../apps/web/src/components/modules/evaluation/VersionAnalysis.tsx) | 有可绘制指标和真实 Trace 的点使用原生链接。Chrome 检查鼠标、Enter、链接属性、空白区域及缺失指标的表格链接，并读取实际预览已归档的 Trace。 |
| M10.1 · A/B 配对详情 | 旧 `ComparisonDetail.tsx:211–427` → 新 [ExperimentReportAnalytics.tsx](../../../apps/web/src/components/modules/evaluation/ExperimentReportAnalytics.tsx) | 使用 5 条实际入库 OTLP 和本机模型协议夹具生成 4 项持久评分。Chrome 验证两侧独立加载、实际输出与评分、人工修正、未配对和不可比、连续关闭重开、焦点及返回分页。 |
| M12.1、M13.1 · 评测集目录与逐轮编辑 | 旧 `DatasetItemsPage.tsx:1314–1379` → 新 [DatasetItemDialogs.tsx](../../../apps/web/src/components/modules/evaluation/DatasetItemDialogs.tsx) | 29 条混合记录验证四类仅筛选、页码复位及创建入口。Chrome 使用现有 REST 形状测试独立滚动、逐轮开关、草稿重试幂等、发布新版本及历史只读。多轮弹窗最大宽度和遮罩仍有区别，历史 UUID 路径缺少映射。 |
| M14.2 · 单次执行评分 | 旧 `MetricsPageClient` 的任务视图 → 新 [SingleExecutionMetrics.tsx](../../../apps/web/src/components/modules/evaluation/SingleExecutionMetrics.tsx) | 已关联的重评推进时更新状态和结果。真实 OTLP、原生重评队列和本地模型协议夹具验证同页从运行到 0%，在执行回执和评分接口读回同一作业的零分。旧版权重和自由文本原因依赖接口可用字段。 |

完整 UT 516 项通过，1 项 Qoder JetBrains 打包跳过。REST/Core 契约类型检查、生产构建及 59 个当前改动输入的一致性检查通过。

### 2026-12-03 · 诊断浮层、Skill 导入与历史对话

| 子界面 | 固定 master 与新版 | 验收结果 |
| --- | --- | --- |
| M29 · 页内筛选浮层 | 旧 `src/components/ui/select.tsx` 与 `fault/page.tsx:406–478` → 新 `DiagnosisFilterMenu.tsx`（首版验收记录） 与 [FaultHistory.tsx](https://gitcode.com/openeuler/agent-insight/blob/c3f8b424a45cc808e67284647147f72ab3e1ca66/apps/web/src/components/diagnosis/FaultHistory.tsx) | 双版 Chrome 核对时间菜单位置、顺序、当前勾选、方向键、Home、End、Enter、Escape、Tab 及回焦。兼容 3 小时和 30 天直达。61 条隔离执行样本验证长 Agent 菜单焦点可见、重选当前值保留第 2 页，以及关闭菜单的点击不会打开底层执行。异常统计口径仍待同源核对。 |
| M28 · 本地 Skill 上传 | 旧 `SkillRegistry.tsx:127–209` → 新 [SkillLibraryActions.tsx](../../../apps/web/src/components/modules/optimization/library/SkillLibraryActions.tsx) 与 [SkillLibrary.tsx](../../../apps/web/src/components/modules/optimization/library/SkillLibrary.tsx) | 恢复目录说明、全宽选目录按钮、选中即提交、文件数和反馈。生产 Chrome 以实际目录选择覆盖缺 `SKILL.md`、包含两层文件的 multipart、503 重试及成功回目录；工作台的目录选择和管理中心运行记录通过回归。说明按新版命名和版本规则显示。 |
| M28 · 企业批量同步 | 旧 `SkillRegistry.tsx:44–120` 与 `skills/page.tsx:87–90` → 新 [SkillLibraryActions.tsx](../../../apps/web/src/components/modules/optimization/library/SkillLibraryActions.tsx) 与 [SkillLibrary.tsx](../../../apps/web/src/components/modules/optimization/library/SkillLibrary.tsx) | 生产 Chrome 使用受控 REST 验证进行中、请求失败可重试、含条目失败的成功响应和全部成功。成功响应沿旧交互返回目录，目录保留同次真实统计和折叠失败。旧版关闭弹窗后同时卸载了失败明细。生产企业供应源待验。 |
| M23 · 历史会话打开已保存对话 | 旧 `SkillWorkbenchShell.tsx:1320–1364` → 新 [SkillWorkbench.tsx](../../../apps/web/src/components/modules/optimization/workbench/SkillWorkbench.tsx) | 恢复从已保存的生成或优化 ID 自动打开左栏，二者都有时优先优化。隔离生产 Chrome 验证刷新、返回会话设置后手动切换、失效 ID、空会话、快速切换及旧响应延迟不串会话，右侧仍读取当前会话的资产。旧生成组件能查后台任务，现 `skill-optimization.ts:194–205` 在流断开时取消请求，因此刷新续跑仍待恢复。现生成的交互流缺旧版工具过程事件。 |

最终生产构建、60 个当前改动输入一致性检查及完整 UT 通过。UT 516 项通过，1 项 Qoder JetBrains 打包跳过。隔离 PostgreSQL、ClickHouse 和两个平台实例上，`skill-catalog-multi-instance.test.mjs` 使用实际 OpenCode v2.0.32、本机模型协议夹具及受控企业 HTTP 供应源，验证了企业归档跨实例读回、生成、候选发布和 Trace 诊断。首次运行在第三个平台实例健康等待超时，独立复跑通过。正式企业供应源及运行中刷新续跑没有据此签收。

### 2026-12-03 · 用例诊断、预置详情与看板性能

| 子界面 | 固定 master 与新版 | 验收结果 |
| --- | --- | --- |
| M11.1 · 评分卡诊断选择 | 旧 `ExperimentCaseDetail.tsx:754–821,946–969,1160–1168` 与 `CaseDiagnosisInput.tsx:26–29,106–207` → 新 [ExperimentCaseDetail.tsx](../../../apps/web/src/components/modules/evaluation/ExperimentCaseDetail.tsx)、[ExperimentCaseScoreCard.tsx](../../../apps/web/src/components/modules/evaluation/ExperimentCaseScoreCard.tsx)、[ExperimentCaseDiagnosis.tsx](../../../apps/web/src/components/modules/evaluation/ExperimentCaseDiagnosis.tsx) | 固定 master Chrome 使用隔离样本确认评分卡勾选、低于达成的两项默认勾选并自动准备。旧候选相同样本卡片无入口。新版恢复并通过多选、跨结果和轨迹卡、未评分排除、取消选中、迟到预览、证据冲突后重试、历史折叠、返回分页和确认发起。输入、预期和实际三栏恢复旧版宽度比例。新版保留可折叠诊断快照及服务端校验。 |
| M14.1、M15 · 预置详情与新建 | 旧 `EvaluatorDetailModal.tsx:132–215`、`EvaluatorsCenter.tsx:986–1186` → 新 [PresetEvaluatorPresentation.tsx](../../../apps/web/src/components/modules/evaluation/PresetEvaluatorPresentation.tsx)、[EvaluatorCatalog.tsx](../../../apps/web/src/components/modules/evaluation/EvaluatorCatalog.tsx) | 双版 Chrome 复现新版缺少若干详情分区和同窗版本选择。恢复已知预置评估器的应用场景、前置条件、运行方式、输出和呈现位置。选中版本的必需输入从实际注册清单读取。Benchmark 与未知扩展按真实登记展示，缺少说明的版本保留缺项。Escape、遮罩、焦点和快速关开已复验。新建主区及取消可用，名称长度、变量提示和局部行距仍与旧版有差异。 |
| M01.3 · 看板性能 | 旧 `dashboard/page.tsx:712–735,1243–1304` → 新 [FleetDrilldown.tsx](../../../apps/web/src/components/modules/observation/FleetDrilldown.tsx) 与 [ObservationMetricChart.tsx](../../../apps/web/src/components/modules/observation/ObservationMetricChart.tsx) | 两条真实 OTLP 经 PostgreSQL、ClickHouse 归档。Chrome 验证端到端 0.4 秒和 7.5 秒分列 P50、P95，模型均耗时显示 5.4 秒和缺值，点击慢榜进入真实 Trace。隔离样本另验分位同桶合标、无数据和键盘。新版输入 Token 分布统计 Trace 已记录输入总量，旧版为单次调用上下文峰值。当前延迟分桶和慢榜字段仍少于旧版。 |

同一实际用例在隔离双实例中从评分卡发起诊断，进入优化草案并用 OpenCode v2.0.32 复测。运行使用本机确定性模型响应协议夹具，原始输入及版本保留，浏览器读回基线 0 分、候选 100 分，Compose 资源已清理。完整 UT 516 项通过，1 项 Qoder JetBrains 打包跳过。最终生产构建和 65 个源码输入一致性检查通过。

### 2026-12-03 · 评测集编辑、工具监控与标签管理

| 子界面 | 固定 master 与新版 | 验收结果 |
| --- | --- | --- |
| M13.1 · 编辑弹窗与历史规则 | 旧 `DatasetItemsPage.tsx:1297–1383`、`ConversationEditor.tsx:63–71` → 新 [DatasetItemDialogs.tsx](../../../apps/web/src/components/modules/evaluation/DatasetItemDialogs.tsx)、[DatasetConversationFields.tsx](../../../apps/web/src/components/modules/evaluation/DatasetConversationFields.tsx) | 旧候选 Chrome 复现开启逐轮后仍为 560px。恢复普通 560px、多轮 840px、整张弹窗独立滚动。Chrome 验证 430px 视口、打开／关闭逐轮、首尾投影、失败重试、发布与历史只读。恢复历史规则的明确转换动作，旧「必须包含」转为预期输出，保留必需工具、禁用工具与 Skill。可靠性编辑另验故障模式标签、子模式及数值参数。 |
| M13.1 · 目录字段 | 旧 `DatasetItemsPage.tsx:592–618,1247–1285` 与 `agent-dataset-model.ts:198–202` → 新 [DatasetItemDialogs.tsx](../../../apps/web/src/components/modules/evaluation/DatasetItemDialogs.tsx)、[dataset-presentation.ts](../../../apps/web/src/lib/modules/evaluation/dataset-presentation.ts) | 恢复按旧名称识别 `available_tools` 和 `available_skills`，固定 JSON 类型。同义名称重复键会在请求前拦截。浏览器验证新增字段进入草稿，后续编辑用例可打开工具目录。隔离双实例真实 REST 验证两种字段和简化规则发布后读回，旧版本正则仍保留。 |
| M01.5 · 看板工具 | 旧 `dashboard/page.tsx:926–1012` → 新 [FleetDrilldown.tsx](../../../apps/web/src/components/modules/observation/FleetDrilldown.tsx) | 恢复三张趋势、按调用量排序的 TOP10、成功率高亮和耗时覆盖。隔离 PostgreSQL／ClickHouse 实际归档 5 次调用，3 次成功、2 次失败，桶成功率 60%。混合工具有时长 2／3，覆盖 67%；无时长的成功调用仍计入分母，耗时显示缺值。Chrome 实验还验证真实全失败为 0%，无调用为空，以及键盘与空窗。旧按 Trace 统计的工具摘要覆盖总数仍缺字段。 |
| M07 · 编辑和删除标签 | 旧 `version-management/page.tsx:352–425` → 新 [VersionManagement.tsx](../../../apps/web/src/components/modules/observation/VersionManagement.tsx) | 固定 master Chrome 核对编辑焦点、取消焦点和分析往返。候选用实际 REST 控制器和隔离绑定验证两类改名改色保留两条 Trace、同类重名 409、跨类可同名。删除提示展示影响和 Trace 保留，遮罩及危险按钮颜色经计算样式验证。Chrome 确认删除期间 Escape 和按钮关闭都受控，请求只提交一次。删除后两条 Trace 仍能读回，分析和管理可往返。目录缺创建日期的差异保留。 |

最终生产构建和 68 个改动输入一致性检查通过。完整 UT 516 项通过，1 项 Qoder JetBrains 打包跳过。索引观测集成测试另外用实际 PostgreSQL 和 ClickHouse 复验了跨实例标签绑定、重名检查和删除标签后 Trace 保留。

### 2026-12-03 · 四个模块当前验收状态

固定 master 为 `3aedcc9ad`。四个模块均已完成入口映射并逐项核对了表中列出的子界面，仍有用户可见状态和操作待验收。各轮操作和数据证据见下文。

| 模块 | 已核对并完成浏览器复验的部分 | 仍需逐项处理 |
| --- | --- | --- |
| M29–M30 · 诊断分析 | 列表过滤、分页和异常统计，执行内 Agent 调试，节点引用与定位，历史抽屉，归档发现独立展开 | 旧 `fault/page.tsx:690` 首次打开历史就显示标题和消息数。新版 [FaultExecutionDetail](https://gitcode.com/openeuler/agent-insight/blob/c3f8b424a45cc808e67284647147f72ab3e1ca66/apps/web/src/components/diagnosis/FaultExecutionDetail.tsx) 的历史列表接口返回 ID 和时间，读回会话后才可显示摘要和消息数。完整报告的其他模块、缺字段和可视化状态仍待同源验证。 |
| M23 · Skill 工作台 | 左右分栏和会话历史、选择 Skill 和版本、静态评测、三类实验预设、工作台内报告和用例结果、优化记录、候选发布及激活 | 生成中刷新续跑、工具过程、Monaco 交互、无数据集的 Trace 用例；同页用例的评论、人工改分和诊断还需相应服务及证据。 |
| M28 · Skill 管理中心 | 目录工具栏和空态、上传、详情抽屉、文件下载、版本对比、激活和删除、运行记录总数 | 旧 `SkillCatalogV2.tsx:3243–3264` 的卡片指标和激活筛选缺同口径数据。新版 [SkillLibrary](../../../apps/web/src/components/modules/optimization/library/SkillLibrary.tsx) 的分类、来源和总数已用隔离样本验证。七天运行、质量、待优化统计和企业正式来源仍待核对。 |
| M36–M37 · 模型注册 | 供应商选择、显示名和搜索、表单、默认模型、健康检查、删除、桌面右栏和移动端、内置单价及自定义单价保存 | 模型卡中独立的请求头数量和密钥掩码缺同等读取契约。缺价模型来源不同，外部供应商实连仍待验证。 |

### 2026-12-03 · 模型搜索、Skill 目录与诊断列表

| 子界面 | 固定 master 与新版 | 本轮验收及保留差异 |
| --- | --- | --- |
| M36 · 注册模型筛选 | 旧 `ModelConfigManager.tsx:404–418,485–524,1030–1062` → 新 [ModelConfiguration](../../../apps/web/src/components/modules/platform/ModelConfiguration.tsx) | 两版 Chrome 使用同样三条模型配置。旧版按完整供应商显示名可找到记录，原候选返回空。生产候选恢复 `DeepSeek (Official)` 和 `Custom` 的显示与搜索，检验大小写、首尾空格、分类组合、配置名称／模型名／地址和清除筛选。模型卡仍缺请求头独立数量与凭据掩码所需的数据。 |
| M28 · Skill 目录工具栏、空态与上传版本 | 旧 `SkillCatalogV2.tsx:566–575,3241–3264` → 新 [SkillLibrary](../../../apps/web/src/components/modules/optimization/library/SkillLibrary.tsx)、[SkillCatalogCard](../../../apps/web/src/components/modules/optimization/library/SkillCatalogCard.tsx) | 生产 Chrome 用隔离 REST 验证总数始终为未过滤的三条、名称与描述搜索、目录为空与无匹配、错误目录名零上传请求、正确同名目录可重试。390px 视口的卡片无横向溢出，版本深链和右侧抽屉还能打开。激活筛选、运行与质量卡片仍缺旧版数据口径。 |
| M29 · 诊断列表统计、状态与任务表格 | 旧 `fault/page.tsx:329–369,528,2041–2095` → 新 [FaultHistory](https://gitcode.com/openeuler/agent-insight/blob/c3f8b424a45cc808e67284647147f72ab3e1ca66/apps/web/src/components/diagnosis/FaultHistory.tsx) | 有类型的故障逐次计数，旧格式重复事件在排行保留；只有上报类型时归入对应类型。工具错误、执行失败和异常标记仍可筛选并在列表显示。隔离库真实归档五条 OTLP，浏览器验证四条异常可见、只有明确类型纳入排行，并打开同一 Trace 的执行。契约夹具另验次数、角色切换、桌面英文 `Anomaly`、495px 内部横滑和中文表头。新版 Trace 的失败字段覆盖旧版规则外的显式异常。该批之后的历史对话和归档模块见后续分项。 |
| M23 · 工作台实验记录、结果和用例 | 旧 `ExperimentPanel.tsx:124–136,171–215`、`SkillExperimentResult.tsx:505–512,614–728` → 新 [WorkbenchExperiments](../../../apps/web/src/components/modules/optimization/workbench/WorkbenchExperiments.tsx)、[ExperimentWorkspace](../../../apps/web/src/components/modules/evaluation/ExperimentWorkspace.tsx)、[ExperimentCaseDetail](../../../apps/web/src/components/modules/evaluation/ExperimentCaseDetail.tsx) | 原候选打开历史进入独立实验页。生产 Chrome 验证从历史、四步提交或同配置执行进入右栏报告，按实际作业从 0／1 轮询到 1／1。用例使用冻结的输入、预期输出和实际结果，回报告恢复滚动位置、分页和焦点。原生工作台尚无评论、人工改分、用例诊断、删除单条用例等对应服务，页面展示可实际使用的评分、已有 Trace 和重评。旧分阶段进度和无需评测集的 Trace 用例实验仍有差异。 |

最终生产构建、REST/Core 类型检查、70 个改动源码输入一致性检查通过。完整 UT 516 项通过，1 项 Qoder JetBrains 打包测试跳过。隔离 PostgreSQL、ClickHouse 和 Chrome 实跑三种工作台实验。触发用例分别为 100 与 100 分，已有 Trace 用例按本实验修改后的预期答案得 0 分，已发布评测集仍保存原答案。A/B 以 OpenCode v2.0.32 访问本机模型响应夹具，两侧固定 Skill v1/v2 得 100 与 0 分。Chrome 在工作台右栏打开用例、回报告及历史记录，重开后读回两侧结果，再验证中英文与独立报告和用例直达。本次浏览器无未处理异常或失败的 REST 请求。

### 2026-12-03 · 工作台结果进度、诊断对话历史和配置子界面

| 子界面 | 固定 master 与新版 | 验收和仍有差异的操作 |
| --- | --- | --- |
| M23 · 工作台实验进度、触发判定与 A/B | 旧 `SkillExperimentResult.tsx:526,614–744`、`SkillExperimentProgress.tsx` → 新 [WorkbenchExperimentProgress](../../../apps/web/src/components/modules/evaluation/WorkbenchExperimentProgress.tsx)、[ExperimentReportAnalytics](../../../apps/web/src/components/modules/evaluation/ExperimentReportAnalytics.tsx) | 恢复报告进度、冻结配置、触发准确率和误选／漏选。生产 Chrome 验证异步回包时先保留等待状态，3／6 个有效判定得到 33.3%、1 次误选与 1 次漏选。全部失败时显示真实错误，0.0% 和 100.0% 仅有有效判定才出现。已有 Trace 用例显示就绪数，A/B 即使以 Trace 为输入也显示各侧执行进度和真实 Trace 入口。现 REST 合并执行与评测状态，旧版单独的执行、等待入库、评测、失败阶段及轮次仍需相应字段。 |
| M28 · Skill 版本对比内容 | 旧 `SkillCatalogV2.tsx:2230–2237,2298–2343` → 新 [SkillCatalogVersionComparison](../../../apps/web/src/components/modules/optimization/library/SkillCatalogVersionComparison.tsx) | 恢复按旧到新显示发布时间、变更说明、独立增删路径和默认 `SKILL.md`。生产 Chrome 验证相同文件清单仍可对比内容改变、空文件增删准确、390px 视口和返回保留选择。目录读取缺旧版同口径作者、质量与运行指标。 |
| M29 · 诊断会话历史抽屉 | 旧 `fault/page.tsx:679–727,959–1046` → 新 [FaultExecutionDetail](https://gitcode.com/openeuler/agent-insight/blob/c3f8b424a45cc808e67284647147f72ab3e1ca66/apps/web/src/components/diagnosis/FaultExecutionDetail.tsx) | 空会话不进入当前分组，已读取消息按实际首问摘要和条数显示。隔离 Chrome 验加载、失败重试、空态、当前和历史分组、Escape 回焦、外部点击及按需读回。会话列表仅提供 ID 和时间，未打开的会话使用真实创建时间。等现有诊断接口提供批量摘要后再恢复未打开时的标题、条数及旧版快照时间。 |
| M36 · 模型注册表单 | 旧 `ModelConfigManager.tsx:374–385,1250–1295,1415–1477` → 新 [RegisteredModelEditor](../../../apps/web/src/components/modules/platform/RegisteredModelEditor.tsx) | 同一隔离配置在旧版产生 `Authorization`、`X-Custom-Header-2`，旧候选从第二行起留空。生产 Chrome 验证预设名称和输入示例、后续行名称、删除后复用空出的名称、先前输入保留及密码输入隐藏。服务地址含查询参数的校验在连接和保存请求前完成。新版保存显式协议，旧 `沿用旧配置行为` 的独立值、掩码及请求头数量仍无同等读取契约。 |

隔离 PostgreSQL、ClickHouse 和 Chrome 实跑触发评测。模型夹具在两个用例均触发，实际归档为应触发时触发、应跳过时触发，界面显示 50.0% 准确率、1 次误选、0 次漏选。选用已有 Trace 的评测显示 1／1 就绪。OpenCode v2.0.32 使用本机模型响应夹具完成两侧用例，报告读回 100 分和 0 分。从右栏下钻用例和返回后可重开同一报告，独立详情能读回实际用例，两条路径无失败的 REST 请求。完整 UT 516 项通过，1 项 Qoder JetBrains 打包跳过。Web 构建、REST/Core 类型检查及 71 个改动源码输入的一致性检查通过。

最终候选的独立 Chrome 验证进度条在运行中、已完成有失败和已成功三种状态使用对应的主题色，也验证触发评测无需显示空的 Trace 就绪进度。预览 43953 登录及四个模块的入口已复验。

### 2026-12-03 · 诊断节点引用、Skill 回放、快速开始与联网搜索

| 子界面 | 固定 master 与新版 | 验收结果及保留差异 |
| --- | --- | --- |
| M29 · 节点引用和定位 | 旧 `fault/page.tsx:619–638,1079–1084,1122–1137,1459–1490` → 新 [FaultExecutionDetail](https://gitcode.com/openeuler/agent-insight/blob/c3f8b424a45cc808e67284647147f72ab3e1ca66/apps/web/src/components/diagnosis/FaultExecutionDetail.tsx)、[DiagnosisConversationForm](https://gitcode.com/openeuler/agent-insight/blob/c3f8b424a45cc808e67284647147f72ab3e1ca66/apps/web/src/components/diagnosis/DiagnosisConversationForm.tsx) | 原候选的树和弹窗引用增加了卡片但焦点丢失。生产 Chrome 复验鼠标引用、弹窗 Enter 引用、回到草稿、待发送卡片展开并定位子节点、重复去重、Esc 和历史抽屉回归。现有 REST 实际接到原文及三个授权 Span ID。旧菜单的独立节点时间字段与已发送消息卡片样式另待核对。 |
| M25 · Skill 执行回放 | 旧 `observe/TraceDrawer.tsx:214,255–317` → 新 [SkillExecutionDrawer](../../../apps/web/src/components/modules/optimization/SkillExecutionDrawer.tsx) | 原候选子 Agent 记录打开根 Trace 并带入根任务 ID。新版以当前行 `spanId/taskId` 定位。生产 Chrome 受控 REST 验子 Agent 与根记录、空字段、分页、Esc、两类深链、实际指标页读回、调测表单预填以及完整 Trace 选中同一子 Span。旧回放读取 interaction，新版读取 Trace Span。任务 ID 重用时，指标和调测沿用现有任务查找口径，执行直达仍可精确打开对应回放。 |
| M33 · 快速开始阶段和进度 | 旧 `quickstart/page.tsx:199–320` → 新 [QuickstartGuide](../../../apps/web/src/components/modules/platform/QuickstartGuide.tsx) | 双版 Chrome 逐点击五阶段，核对 10 个保留入口。旧推理基础设施入口已按设计下线。生产候选修复延迟读写或从暂缓恢复时临时浏览盖住已存步骤。验完成／跳过跨刷新、暂缓／停用／恢复、重置取消、双账号状态隔离、读写失败重试及 401 登录回跳。新版进度仍按账号持久化。 |
| M38 · 联网搜索配置和状态 | 旧 `WebSearchConfig.tsx:89–126,293–390` → 新 [WebSearchSettings](../../../apps/web/src/components/modules/platform/WebSearchSettings.tsx) | 固定 master 与生产候选对照侧栏三组、供应商选择和保存反馈。新版隔离 Chrome 复验保存提示、成功提示清除、刷新、留空保留凭据、禁用清除、读写 503 重试和 390px 布局。旧侧栏有掩码，REST 只返回配置状态。旧 `web_fetch` 和调用次数说明改为当前实现的 Tavily 检索结果作为生成资料，第三个文档入口使用 Tavily 官方最佳实践。 |

最终生产候选使用隔离 PostgreSQL、ClickHouse 和 Chrome，从联网搜索配置页保存凭据，刷新后显示就绪。真实 Skill 生成应用经本机 Tavily 和模型响应夹具收取检索资料并保存 `SKILL.md`。从页面禁用后，REST 读回凭据已清除，继续请求联网时返回对应错误，普通生成继续完成，检索夹具只收到启用状态下的一次请求。浏览器无失败请求或运行异常。最终构建、REST/Core 类型检查、76 个源码输入一致性检查通过。完整 UT 516 项通过，1 项 Qoder JetBrains 打包跳过。

### 2026-12-03 · 四个模块验收复核与已发送节点引用

基线采用 `master` 的固定快照 `3aedcc9ad`。前面的记录已经覆盖四个模块的多条路径，仍有子界面未逐项完成源码和双版浏览器对照。

| 模块与新旧渲染入口 | 已有复验 | 当前差异 |
| --- | --- | --- |
| 诊断分析 · 旧 `fault/page.tsx`、`AgentDebugCard.tsx` → 新 [FaultHistory](https://gitcode.com/openeuler/agent-insight/blob/c3f8b424a45cc808e67284647147f72ab3e1ca66/apps/web/src/components/diagnosis/FaultHistory.tsx)、[FaultExecutionDetail](https://gitcode.com/openeuler/agent-insight/blob/c3f8b424a45cc808e67284647147f72ab3e1ca66/apps/web/src/components/diagnosis/FaultExecutionDetail.tsx)、[DiagnosisRunView](../../../apps/web/src/components/modules/diagnosis/DiagnosisRunView.tsx) | 列表、筛选、执行、Agent 调试、报告证据定位和历史会话已分项验证。本轮按旧 `fault/page.tsx:1175–1188,1459–1492` 恢复草稿和已发送节点引用共用样式。生产 Chrome 从发送到读回检查三个真实引用 ID，显示类型和名称，点击可在树中高亮子节点。测试使用受控 REST 响应。 | 当时未打开的历史会话首次只显示时间。后续修复和复验见各分项。 |
| Skill 工作台 · 旧 `SkillWorkbenchShell.tsx` 与 `GenerationConversation.tsx` → 新 [SkillWorkbench](../../../apps/web/src/components/modules/optimization/workbench/SkillWorkbench.tsx)、[WorkbenchExperiments](../../../apps/web/src/components/modules/optimization/workbench/WorkbenchExperiments.tsx) | 左右分栏、会话恢复、资产选择、四个面板、实验报告和用例回退、优化差异及发布确认已有分项记录。三种实验在隔离环境跑过，A/B 由真实 OpenCode 执行并使用本地模型响应夹具。 | 生成任务刷新续跑、普通对话的工具过程、无需数据集的 Trace 用例实验、部分实验进度和用例操作，以及 Monaco 编辑器交互还有差异。 |
| Skill 管理中心 · 旧 `SkillCatalogV2.tsx` → 新 [SkillLibrary](../../../apps/web/src/components/modules/optimization/library/SkillLibrary.tsx)、[SkillCatalogCard](../../../apps/web/src/components/modules/optimization/library/SkillCatalogCard.tsx) | 上传面板、右侧抽屉四页签、版本切换和比较、内容及 ZIP、版本激活、删除与运行记录已有分项记录。 | 激活筛选、七天调用和待优化统计，目录卡片的引用 Agent 和成功率，旧 UUID 链接与企业市场真实源仍需对照。 |
| 模型注册 · 旧 `ModelConfigManager.tsx`、`ModelPricingManager.tsx` → 新 [ModelConfiguration](../../../apps/web/src/components/modules/platform/ModelConfiguration.tsx)、[RegisteredModelEditor](../../../apps/web/src/components/modules/platform/RegisteredModelEditor.tsx)、[ModelPricingEditor](../../../apps/web/src/components/modules/platform/ModelPricingEditor.tsx) | 供应商选择和搜索、新增编辑、默认模型、健康检查、删除、单价已有分项记录。 | REST 只返回是否配置过凭据。旧卡片的密钥掩码、自定义请求头数量和旧协议选项仍无同等字段。缺价模型来源和第三方供应商实连仍有验收项。 |

### 2026-12-03 · 账号、客户端配置与 Skill 评测子界面

| 子界面 | 固定 master 与新版 | 本轮验收范围 |
| --- | --- | --- |
| M34 · 账号创建和导入 | 旧 `config/accounts/page.tsx:293–315,392–432,490–562` → 新 [AccountProvisioning](../../../apps/web/src/components/modules/platform/AccountProvisioning.tsx)、[AccountSettings](../../../apps/web/src/components/modules/platform/AccountSettings.tsx) | 恢复行内回车创建、批量弹窗、逐项结果和关闭回焦。隔离 HTTPS Chrome 联真 REST 验证回车创建、按需显示激活密码、读取 CSV、导入时 Esc 保留窗口、成功创建两项并跳过已有账号。管理员写入按部署的 HTTPS 规则验证，本机 HTTP 登录单独复验。本轮另复现批量弹窗关闭后列表按钮仍禁用，改为关闭时同步清理状态。隔离 HTTPS Chrome 连真实接口连续验证导入、重置、停用和读回。用新建普通账号首次登录，完成设置密码并回到原链接，管理列表返回 403 且界面只显示管理员权限提示。 |
| M40 · RAS 配置双栏 | 旧 `accessconfig/client/page.tsx:539–545,837–839,983–1009` → 新 [ClientInventory](../../../apps/web/src/components/modules/platform/ClientInventory.tsx)、[ClientRasConfiguration](../../../apps/web/src/components/modules/platform/ClientRasConfiguration.tsx) | Chrome 使用受控设备接口验证桌面独立滚动与保存按钮底部固定、窄屏堆叠、设备与平台隔离、保存轮询、还原确认和 23 条分页。实机 RAS 同步、旧设备的连接与守护进程数据仍待验证。 |
| M40 · 框架切换、配置表单与同步状态 | 旧 `accessconfig/client/page.tsx:735–1009` → 新 [ClientRasConfiguration](../../../apps/web/src/components/modules/platform/ClientRasConfiguration.tsx) | 恢复独立框架标签、带覆盖项与同步徽标的来源卡、字段左标签右控件和五步下发进度。双版 Chrome 使用相同 OpenCode、openJiuwen、xiaoO 配置复验两处切换、未同步、已生效和同步失败，以及不同平台字段独立。新版生产 Chrome 另验实际请求形状、待拉取 → 已发布 → 已生效、错误原因、桌面滚动区与固定操作栏、390px 窄屏及英文文案。保持现有 REST 的心跳取配置及写入和加载回执语义。 |
| M20 · 触发评测 Skill 切换和阶段 | 旧 `trigger/[skillName]/page.tsx:733–777,1022–1125` → 新 [TriggerEvaluation](../../../apps/web/src/components/modules/evaluation/TriggerEvaluation.tsx) | Chrome 使用受控 REST 检查跨页选择 Skill、切换后更新版本和 URL、配置执行结果展开状态、历史打开对应结果和保留草稿。旧配置弹窗和部分执行指标仍有差异。 |
| M19 · 灰度任务历史和深链 | 新 [GrayscaleEvaluation](../../../apps/web/src/components/modules/evaluation/GrayscaleEvaluation.tsx) | 对照旧历史边栏，Chrome 验证抽屉、取消保留草稿、选择旧任务、浏览器返回、Trace 返回、历史失败重试和分侧响应。源服务在单批结束后提交运行结果，暂无历史删除。 |

在独立 PostgreSQL 和 ClickHouse 上运行 [平台配置多实例系统测试](../../../test/ST/foundation/settings/platform-settings-multi-instance.test.mjs)。保存后另一实例从设备心跳返回同一快照，实际客户端同步命令写入 `opencode.json` 后服务返回 `written`，测试提交加载回执后返回 `ras_loaded`。同时验证重复回执不回退和过期修订拒绝写入。浏览器状态使用受控设备响应。设备 IP、托管进程和恢复状态仍需与可用的设备数据契约对齐。

### 2026-12-03 · 工作台顶部 Skill 选择与诊断引用时间

| 子界面 | 固定 master 与新版 | 验收范围 |
| --- | --- | --- |
| M23 · 右栏 Skill 与版本切换 | 旧 `SkillWorkbenchShell.tsx:1093–1128,1449–1507` → 新 [SkillWorkbench](../../../apps/web/src/components/modules/optimization/workbench/SkillWorkbench.tsx) | 双版 Chrome 复现旧版顶部双下拉和此前新版仅有资产弹窗。恢复旧版控件顺序。生产 Chrome 用受控 REST 验证目录跨游标分页、选择 Skill 默认打开激活版本、切换版本后回详情、失败保留原文件并可重试、草稿版本只读、窄屏控件可见。选择独立资产不修改左侧会话，返回按钮能恢复绑定版本。资产弹窗保留。 |
| M29 · 引用菜单的节点起始时间 | 旧 `fault/page.tsx:1128–1139,1266–1273` → 新 [DiagnosisConversationForm](https://gitcode.com/openeuler/agent-insight/blob/c3f8b424a45cc808e67284647147f72ab3e1ca66/apps/web/src/components/diagnosis/DiagnosisConversationForm.tsx)、[fault-trace](https://gitcode.com/openeuler/agent-insight/blob/c3f8b424a45cc808e67284647147f72ab3e1ca66/apps/web/src/lib/api/fault-trace.ts) | 从现有 Span 计算节点相对执行开始的时间，与节点自身耗时独立。生产 Chrome 使用受控响应验证 `+0ms`、`+125ms`、`+1.3s` 和缺失时间的横线，同一用例覆盖草稿、引用、发送读回和树中定位。 |

### 2026-12-03 · Skill 运行总数、模型注册布局和单价保存

| 子界面 | 固定 master 与新版 | 验收范围 |
| --- | --- | --- |
| M28 · 运行记录页签角标 | 旧 `SkillCatalogV2.tsx:2651–2687,3040–3045,3083–3105` → 新 [SkillLibrary](../../../apps/web/src/components/modules/optimization/library/SkillLibrary.tsx) | 恢复页签总数及版本切换按键提示。生产 Chrome 用受控 REST 验证当页加载 2 条时角标显示当前版本总数 3，切换全部版本后显示 4。筛选和加载更多不改角标，切换其他页签后保留最近结果。抽屉内统计按已加载数据计算。双实例实测已索引 Trace 在匹配版本的运行总数为 1，其他版本为 0。新版数据范围按当前账号权限计算。 |
| M36 · 注册模型右栏和卡片宽度 | 旧 `ModelConfigManager.tsx:1527–1548` → 新 [ModelConfiguration](../../../apps/web/src/components/modules/platform/ModelConfiguration.tsx)、[RegisteredModelCard](../../../apps/web/src/components/modules/platform/RegisteredModelCard.tsx) | 用 Chrome 对照固定 master 的 1440、1180、1024 像素宽度。恢复 300 像素右栏及与列表顶对齐的布局。390 像素手机宽度按列表后右栏的顺序展示。查看、健康检查和文档接口沿用现有行为。 |
| M37 · 自定义单价空白行 | 旧 `ModelPricingManager.tsx:78–104` → 新 [ModelPricingEditor](../../../apps/web/src/components/modules/platform/ModelPricingEditor.tsx) | 恢复保存时略过完全空白新增行。隔离 Chrome 连真实 REST 和数据库验证已填单价保存后刷新读回，完全空白行不入库。填写数值但缺少模型名称时保留校验并避免写入。390 像素下将「操作」列的无障碍标签定位在表格内，Chrome 验证页面宽度为 390 像素，单价表仍可单独左右滚动。 |

### 2026-12-03 · 工作台优化报告与诊断归档交互

| 子界面 | 固定 master 与新版 | 验收范围 |
| --- | --- | --- |
| M23 · 工作台优化记录与单份报告 | 旧 `OptimizationRecordsPanel.tsx:218–268,304–334` → 新 [SkillCandidateRecords](../../../apps/web/src/components/modules/optimization/SkillCandidateRecords.tsx)、[CandidateDiffPreview](../../../apps/web/src/components/modules/optimization/CandidateDiffPreview.tsx) | 恢复历史列表选中态和单份报告，显示优化摘要、基线与候选版本。隔离生产 Chrome 连真实 REST 创建两条候选并切换，刷新记录保留选择。版本差异默认可见，验证了增删改、多文件切换、行号、内联与并排、中英文。窄面板按记录列表、报告的顺序排列。独立优化页保留折叠预览。新版仍使用现有行差异组件，旧 Monaco 高亮、静态质量判断细项、来源会话和下发主要字段待对应。 |
| M23 · 候选发布后的验证和激活 | 旧 `SkillWorkbenchShell.tsx:1602–1611` 与 `OptimizationRecordsPanel.tsx` → 新 [SkillCandidateRecords](../../../apps/web/src/components/modules/optimization/SkillCandidateRecords.tsx) | Chrome 测试候选取消、进行中 Escape、注入一次 503 后重试、发布 v3 仍由 v2 生效。随后在隔离数据库实际登记验证失败和通过，v3 保持待激活，取消激活不改变版本，确认后读回 v3 生效。此轮验证的是登记和激活操作。 |
| M30 · 归档报告逐条展开 | 旧 `AgentDebugCard.tsx:691–784` → 新 [DiagnosisRunView](../../../apps/web/src/components/modules/diagnosis/DiagnosisRunView.tsx) | 已恢复发现数量、首条默认展开、其余逐条展开或收起。Chrome 用受控 REST 验证两个发现可独立展开，点击第二条证据高亮左侧同一子节点，空报告仍显示空态。其余旧模块和可视化字段须有对应报告数据后复验。 |

### 2026-12-03 · 独立 Skill 生成的对话历史和可调布局

| 子界面 | 固定 master 与新版 | 验收范围 |
| --- | --- | --- |
| M24 · 顶栏、历史及会话标题 | 旧 `skill-generator/page.tsx:662–749,1404–1480,1508–1527` → 新 [SkillGenerator](../../../apps/web/src/components/modules/optimization/SkillGenerator.tsx) | 双版 Chrome 核对预览、新建对话和历史的位置。隔离 Chrome 连真实 REST 验证新建、就地改名、历史时间和选中态、切换、Escape 回焦、取消删除、删除历史项保留当前草稿，以及删除最后一条后显示空态。保留删除确认，避免误删会话及文件。 |
| M24 · 文件预览与尺寸 | 旧 `skill-generator/page.tsx:404–510,1789–1869` → 新 [SkillGeneratorFiles](../../../apps/web/src/components/modules/optimization/SkillGeneratorFiles.tsx)、[SkillGeneratorResizeHandle](../../../apps/web/src/components/modules/optimization/SkillGeneratorResizeHandle.tsx) | 隔离数据库中实际运行 OpenCode，使用本地确定性模型生成并读回 SKILL.md。Chrome 验证生成后打开预览、关闭再打开仍保留文件草稿、拒绝放弃修改时保留当前会话、鼠标和方向键调整三处尺寸后刷新读回，以及 390px 视口中的历史菜单未溢出。Monaco、多文件标签、清空当前对话并保留历史，以及刷新后接回正在生成的回复，仍需独立处理。 |

### 2026-12-03 · 独立 Skill 生成的文件树、标签和 Markdown

| 子界面 | 固定 master 与新版 | 验收范围 |
| --- | --- | --- |
| M24 · 文件分组及标签 | 旧 `skill-generator/page.tsx:357–390,1789–1928` → 新 [SkillGeneratorFiles](../../../apps/web/src/components/modules/optimization/SkillGeneratorFiles.tsx)、[SkillWorkspaceFileParts](../../../apps/web/src/components/modules/optimization/SkillWorkspaceFileParts.tsx) | 用相同的主文档、脚本和参考资料样本核对固定 master 及新版浏览器。确认分组顺序、组内数量、折叠、避免重复开标签、关闭后选相邻文件、最后一个标签关闭预览及重新打开默认主文档。新版另验方向键、390px 视口及切换标签保留各自的草稿。 |
| M24 · Markdown 元信息和编辑 | 旧 `skill-generator/page.tsx:959–1026,1929–1973` → 新 [SkillGeneratorFiles](../../../apps/web/src/components/modules/optimization/SkillGeneratorFiles.tsx) | 按旧版呈现文档元信息卡。隔离 PostgreSQL 中实际执行 OpenCode 生成 SKILL.md，并加入脚本和参考资料样本。Chrome 跨标签编辑并从现有文件保存 REST 读回。受控响应覆盖并发冲突、保留未存草稿、明确重新读取和清除对应文件的冲突提示。现有入口通过「保存文件」提交。旧版自动保存、Monaco、预览文字选区直接引用和文件操作按钮布局仍待对齐。 |

### 2026-12-03 · 独立 Skill 生成的对话输入区

| 子界面 | 固定 master 与新版 | 验收范围 |
| --- | --- | --- |
| M24 · 模型、场景与联网 | 旧 `skill-generator/page.tsx:1555–1637` → 新 [SkillGeneratorControls](../../../apps/web/src/components/modules/optimization/SkillGeneratorControls.tsx) | 双版 Chrome 核对宽栏横排及拖窄后的「更多配置」。候选用受控 REST 验证拖拽和 390px 视口，弹层完整显示、Escape 关闭，切换尺寸保留选项，已配置才可开启联网。发送请求携带所选模型、运维场景和联网状态。 |
| M24 · 上传、发送及停止 | 旧 `skill-generator/page.tsx:1655–1787` → 新 [SkillGeneratorAttachments](../../../apps/web/src/components/modules/optimization/SkillGeneratorAttachments.tsx)、[SkillGenerator](../../../apps/web/src/components/modules/optimization/SkillGenerator.tsx) | 恢复输入框内的上传和发送／停止图标及上方的附件标签。受控 Chrome 验证上传、移除、超限反馈、Enter 发送、中文组字和 Shift+Enter 不触发请求、仅引用文件时可发送、停止后可继续编辑。隔离数据库实际跑 OpenCode，模型夹具读到上传的 UTF-8 正文，生成的 SKILL.md 可读回。嵌入工作台另外复验附件、终止真实模型流和刷新读回会话。当前接口附件限 UTF-8 文本、单个 256 KiB、最多 32 个；旧版富文本行内引用、清空当前对话及更宽的附件格式范围仍待对齐。 |

### 2026-12-03 · 独立 Skill 生成的文件操作和预览引用

| 子界面 | 固定 master 与新版 | 验收范围 |
| --- | --- | --- |
| M24 · 文件操作栏 | 旧 `skill-generator/page.tsx:1868–1928` → 新 [SkillGeneratorFiles](../../../apps/web/src/components/modules/optimization/SkillGeneratorFiles.tsx) | 沿用原版的文件路径、编辑／预览、下载、保存并发布和关闭顺序。双版 Chrome 核对按钮顺序。新版 Chrome 用受控响应验证两标签先保存再发布、旧文件版本冲突时保持未存草稿并停止发布、重新读取后重试成功，以及下载请求和关开保留当前标签。操作接现有文件与 Skill 库 REST。隔离数据库中实际运行 OpenCode 生成 SKILL.md，并加入脚本和参考资料样本。浏览器编辑两份文件后发布，REST 读回 v1 中的两份新内容，下载 ZIP 包含三份文件。编辑态保留保存、重读和下载单文件，以支持新版逐文件保存与版本冲突处理。 |
| M24 · Markdown 预览引用 | 旧 `skill-generator/page.tsx:973–985,1050–1108,1978–2000,2040–2130` → 新 [SkillWorkspaceFileParts](../../../apps/web/src/components/modules/optimization/SkillWorkspaceFileParts.tsx) | 沿用原版块行号和元信息偏移逻辑。同一份带元信息的 Markdown 在两版 Chrome 中选中文字后都定位到源文件第 7 行。验新版加入引用后回到输入框，只有引用时也能发送。直接打开默认会话、发送后刷新会话列表及空 sessionId 入口均保留已选会话，刷新期间保留打开的文件和编辑内容。行内富文本引用及 Monaco 仍待对齐。 |

### 2026-12-03 · 独立 Skill 生成的自动保存和标签关闭

| 子界面 | 固定 master 与新版 | 验收范围 |
| --- | --- | --- |
| M24 · 文件自动保存 | 旧 `skill-generator/page.tsx:987–1026` → 新 [SkillGeneratorFiles](../../../apps/web/src/components/modules/optimization/SkillGeneratorFiles.tsx) | 沿用原版约 800 毫秒的停顿再保存。固定 master 的 Monaco 测试确认连续两笔编辑合成一次请求。新版通过现有逐文件 REST 写入，带已读版本。Chrome 受控响应覆盖慢请求时继续编辑、按新版本保存最新内容、多个打开标签、生成时暂缓及停止后恢复。 |
| M24 · 关闭、发布和失败恢复 | 旧 `skill-generator/page.tsx:380–391,1310–1315` → 新 [SkillGeneratorFiles](../../../apps/web/src/components/modules/optimization/SkillGeneratorFiles.tsx) | 待保存文件在关闭标签前落库，发布前提交所有待保存文件。Chrome 受控响应验证保存和发布共用写入、关闭后重开可读回、版本冲突保留草稿且不会重复请求、重新读取后自动保存恢复，以及暂时失败时点「保存文件」重试。隔离数据库用 OpenCode 生成文档，再验证后台保存、关闭文件标签、发布版本和 ZIP 读回。旧版按整份文件集写入的调用适配为新版逐文件接口。 |

### 2026-12-03 · 独立 Skill 生成的 Monaco 源码编辑

| 子界面 | 固定 master 与新版 | 复用与适配 |
| --- | --- | --- |
| M24 · 源码编辑区 | 旧 `skill-generator/page.tsx:1948–1971` → 新 [SkillWorkspaceCodeEditor](../../../apps/web/src/components/modules/optimization/SkillWorkspaceCodeEditor.tsx) | 复用原版 `@monaco-editor/react` 4.7.0 和运行版本 0.55.1，以及原版语言选择、字体、换行、右键菜单和无缩略图配置。文件内容和保存复用已有会话与逐文件接口。只挂载当前源码标签的编辑器，文本留在所属标签。Chrome 对照固定 master 的 Python、13px 字体和换行，验证新版四种语言、来回切换、自动保存期间继续编辑、390px 视口及同一时间一个 Monaco 实例。受控 Chrome 屏蔽 Monaco 资源后，文本输入区仍可编辑并自动保存。隔离数据库用 OpenCode 生成文件，实际验证浏览器中切换标签、自动保存、关闭标签前保存、发布版本与 ZIP 读回。按原版版本锁定编辑器依赖，并在隔离目录执行了 npm ci。 |
| M24 · 源码选区加入对话 | 旧 `skill-generator/page.tsx:1337–1402` → 新 [SkillWorkspaceCodeEditor](../../../apps/web/src/components/modules/optimization/SkillWorkspaceCodeEditor.tsx) | 复用原版 Monaco 选区和浮层定位，沿用右键「加入对话」与鼠标选区入口。两版 Chrome 核对右键入口。新版还验鼠标拖选后的浮层、引用后输入框焦点，以及请求中包含正确的源码第 2 行和原文。引用复用新版已有的路径、行号和文本引用逻辑。 |

### 2026-12-03 · 独立 Skill 生成的行内引用和已发消息

| 子界面 | 固定 master 与新版 | 验收范围 |
| --- | --- | --- |
| M24 · 输入框行内引用 | 旧 `skill-generator/page.tsx:1114–1248,1721–1774` → 新 [SkillGeneratorRichInput](../../../apps/web/src/components/modules/optimization/SkillGeneratorRichInput.tsx) | 沿用旧版富文本输入、离开输入框前的光标位置、原子标签及顺序编号。固定 master 与候选版 Chrome 同样在两段文字之间插入文件引用。候选另外验证两次引用按正文位置编号、点击移除和 Backspace、纯文本粘贴、中文组字、Shift+Enter 换行、仅含引用可发送及失败后保留文本与标签。 |
| M24 · 已发消息回显 | 旧 `skill-generator/page.tsx:3101–3187` → 新 [SkillGeneratorRichInput](../../../apps/web/src/components/modules/optimization/SkillGeneratorRichInput.tsx)、[skill-file-references](../../../apps/web/src/lib/modules/optimization/skill-file-references.ts) | 复用旧版正文占位符和标签回显。通过现有生成 REST 发送正文、文件路径、源码行和选中文本。中英文历史、只有引用的历史及非完整引用尾注用单测验证。隔离 PostgreSQL 与 OpenCode 测试验证模型收到引用正文，浏览器刷新后仍显示对应文件标签。 |

### 2026-12-03 · 新建 Skill 的生成面板和模型默认卡

| 子界面 | 固定 master 与新版 | 验收与差异 |
| --- | --- | --- |
| M28 · 新建 Skill 弹窗及 AI 生成 | 旧 `skills/page.tsx:132–217`、`SkillRegistry.tsx:211–235` → 新 [SkillLibrary](../../../apps/web/src/components/modules/optimization/library/SkillLibrary.tsx) | 双版 Chrome 核对 560px 弹窗、默认本地上传、关闭图标、生成说明、全宽「打开 Skill 生成器」及跳转。候选复验方向键单选、Escape 后焦点回入口、重开回到本地上传、390px 视口和英文。企业方式仍按现有服务开关展示，用受控开关响应验证第三种方式和切换。说明中保留生成后预览、保存并发布的实际写入流程。 |
| M36 · 当前默认模型卡 | 旧 `ModelConfigManager.tsx:795–833,922–946` → 新 [ModelConfiguration](../../../apps/web/src/components/modules/platform/ModelConfiguration.tsx) | 双版 Chrome 使用相同三条模型配置检查标签顺序、右对齐、逐行虚线、间距和 300px 侧栏。无地址时两版都省略该行，候选复验 390px 下收纳长地址。无默认值时新版显示服务返回的状态。旧版在有配置但缺默认 ID 时把第一条显示为默认。模型卡请求头数量、Key 掩码和实际外部供应商验证仍见状态表。 |

最终生产构建和类型检查通过。完整 UT 518 项通过，1 项 Qoder JetBrains 打包测试跳过。切换预览后复验两项界面、四个模块的登录入口及未登录回跳。

### 2026-12-03 · Skill 工作台内的生成对话

| 子界面 | 固定 master 与新版 | 验收与差异 |
| --- | --- | --- |
| M23 · 已发消息与空会话 | 旧 `GenerationConversation.tsx:469–488,548–565` → 新 [SkillGenerator](../../../apps/web/src/components/modules/optimization/SkillGenerator.tsx) 的工作台模式 | 用相同两条消息和空会话进行双版 Chrome 对照。恢复旧版空会话提示、蓝色用户气泡和带「Skill Agent」标识的回复卡。新版流式请求期间显示嵌入式回复卡、进度和停止操作。旧版发送时立即把用户消息加入历史，新版请求完成后从服务端重读历史。 |
| M23 · 生成输入区、附件与配置 | 旧 `GenerationConversation.tsx:490–541` → 新 [SkillGenerator](../../../apps/web/src/components/modules/optimization/SkillGenerator.tsx)、[SkillGeneratorAttachments](../../../apps/web/src/components/modules/optimization/SkillGeneratorAttachments.tsx) | 恢复附件在输入框上方、附件按钮／模型／场景／联网／发送在底部的顺序。双版 Chrome 核对同源附件和模型配置。新版使用受控 REST 验证模型、运维场景和联网设置写入、缺 Tavily 时禁用、失败保留草稿和配置、移除附件，以及 800px 和 390px 下发送可达。沿用已有生成、附件及停止接口。独立生成的行内引用浏览器回归通过。旧版搜索已配置时默认开启，新版沿用会话已保存的开关。 |

新版文件需经「同步生成文件」进入工作台快照。当前同步接口会更新工作台绑定，恢复旧版的自动同步前需验证已有正式资产和独立预览的选择行为。刷新期间续跑和旧版过程卡待继续核对。现有生成会话只保存消息正文，运行时事件只包含追问、授权及相关状态。

固定 master 的生成流结束前通过 `skill-generator/chat/route.ts:329–335` 调用 `finishWorkbenchGenerationRun`，服务端先写入工作台快照。旧 `GenerationConversation.tsx:441–460` 重读文件和会话，`generated-session-sync.ts` 判断右栏是否跟随。新版 [同步操作](../../../packages/core/optimization/application/workbench-workspace.ts) 读取当前生成文件后调用 `attachWorkspaceSkill`，会替换会话绑定，且当前接口没有保护原绑定的前置条件。自动触发前需要明确正式绑定变更与并发写入的边界。

在隔离 PostgreSQL、ClickHouse 中运行 OpenCode v2.0.32，模型使用本地响应夹具。Chrome 上传文本，验证模型收到附件，停止生成时保留已完成文件。刷新后重新读取同一会话的消息和附件，同步工作台草稿，经过静态评估后发布 v1，并逐字读回 `SKILL.md`。在生成中刷新会断开当前执行，已完成文件仍可读。最终生产构建、类型检查及 518 项单测通过，1 项打包单测跳过。

**补验 · 发送后立即显示消息。** 固定 master Chrome 使用同一生成请求验证输入框立即清空，对话中出现一条用户消息。此前重构生产预览在生成中显示零条新用户消息。新版沿用相同的用户气泡，历史读回后用保存的消息替换临时气泡。生产候选 Chrome 使用受控 REST 和流式响应验证回读延迟时消息持续可见、发送失败恢复草稿、重试沿用请求键、连续发送相同文本保留两条记录、停止后的输入和消息读回。生产构建及类型检查通过，完整 UT 518 项通过，1 项打包测试跳过。

### 2026-12-03 · 执行详情内的关键诊断发现

| 子界面 | 固定 master 与新版 | 验收与差异 |
| --- | --- | --- |
| M29 · 发现卡与默认展开 | 旧 `AgentDebugCard.tsx:691–851,977–1077` → 新 [AgentDebugPanel](https://gitcode.com/openeuler/agent-insight/blob/c3f8b424a45cc808e67284647147f72ab3e1ca66/apps/web/src/components/diagnosis/AgentDebugPanel.tsx) | 在同一个执行详情用相同报告验证「关键诊断发现」标题、计数、编号、首条默认打开、普通发现与专项发现独立展开。原候选直接铺开了所有正文。两版另核对仅根因、仅专项发现及空报告。新版刷新同份报告保留展开状态，生成另一份报告后按默认状态重置。 |
| M29 · 证据、建议与 Trace 定位 | 同上 | 沿用旧版独立证据区和建议区。Chrome 展开证据及补充证据，确认跳到同一执行的工具 Span，并验证 390px 视口、跳过原因和部分分析仍有结果的状态。当前 REST 有发现摘要、证据、建议和明确的 Span 引用。旧版的 `issueRefs`、专项发现关系和早停诊断专项字段仍缺对应数据，报告保留现有模块证据入口。 |

隔离 PostgreSQL、ClickHouse 实际归档双实例 Trace 证据。Chrome 读回规则发现、使用本地模型响应夹具生成的发现、专项检测发现，展开第二条并定位同一工具 Span。系统测试另实跑 OpenCode v2.0.32 基线与候选调试，复验跨实例任务与归档读回。

### 2026-12-03 · 前端主工作区目录对齐

按[重构方案的目标目录](Agent-Insight前后端重构方案.md#25-完整项目目录树)原样移动 54 个业务页面及模型配置子布局。共 55 份文件的迁移前后 SHA-256 一致。观测 7 页、评测 18 页、诊断 4 页、优化 10 页、平台 15 页。Skill 管理按主要流程归优化组，账号和密码页归平台组。共用主导航挂在 [(main)/layout.tsx](../../../apps/web/src/app/(main)/layout.tsx)，根布局提供语言和主题，登录、根入口和两个 Web 请求入口仍在根目录。

生产构建清单核对 56 个页面及 2 个 Web 请求入口的 URL 一致。迁移前后共比较 116 组已登录和未登录的响应。Chrome 从侧栏跨五个模块，核对同一个导航外壳、当前项高亮、折叠偏好持久化和独立登录页。类型检查通过，518 项单测通过，1 项打包测试跳过。

### 2026-12-03 · 独立账号登录与公共错误模块

| 子界面 | 固定 master 与新版 | 核对项 |
| --- | --- | --- |
| M32 · 独立账号登录 | 旧 `src/app/login/page.tsx:221–274` → 新 [平台登录组件](../../../apps/web/src/components/modules/platform/SessionLogin.tsx) | 沿用原版表单的账号、密码、占位提示、首次激活说明及错误位置。独立账号模式只提供账号密码表单，项目令牌模式及外部入口按部署返回的模式渲染。沿用现有会话 Cookie、登录回跳和首次设置密码的 REST。语言和主题控制依照新版设计保留。 |
| Web · 公共 REST 错误 | [公共错误模块](../../../apps/web/src/lib/shared/errors/api-request.ts) | 原样迁移错误类型、请求编号、错误码翻译及通用格式化逻辑。107 个 Web 源文件改为直接导入公共模块，观测客户端兼容导出同一个类型。独立账号登录恢复原版错误密码和频率限制文案，同时保留新版错误编号与请求编号。 |

双版 Chrome 核对独立账号表单的字段、占位符、提示、按钮和无项目令牌切换，候选另验 390px、校验边框及受控项目令牌和 IDaaS 入口。隔离 PostgreSQL／ClickHouse 实际启动 HTTP 回环账号服务，Chrome 验证空字段不发请求、错误密码提示和编号、成功回到原诊断调试 URL、激活密码首次改密、普通账号无管理权限，以及新密码重新登录。生产构建及类型检查通过，518 项单测通过，1 项打包测试跳过。116 组页面与 Web 请求入口状态在登录前后一致。

### 2026-12-03 · Skill 执行历史表

对照固定 master 的 `src/app/(main)/skill-history/page.tsx:57–75,88–202`，新版 [SkillHistory](../../../apps/web/src/components/modules/optimization/SkillHistory.tsx) 沿用旧表头、状态、任务 ID 优先、浏览器时间格式和空态，列表固定时间倒序，首批最多 200 条。页头复用观测 REST 的 Skill 统计，分页不重复调用统计。统计失败时可继续浏览已返回的列表，页头仅在取得总数后显示数字。

双版 Chrome 使用相同三条执行，新版初始构建误将当页两条显示为总数。修复后跨页读回同一总数，并验证相同任务 ID 的两条执行各自定位、无数据和无权限、统计错误、指定执行直达及中英文列名。在独立 PostgreSQL、ClickHouse 中，以 [Skill 多实例系统测试](../../../test/ST/optimization/skill-catalog-multi-instance.test.mjs) 的服务和导入流程验证四条真实入库 Trace，三条匹配 Skill 的记录在三个实例之间通过游标完整读回，汇总返回 3。系统测试同时使用真实 OpenCode v2.0.32 和本机模型响应夹具。

最终生产预览 Chrome 另核对浏览器时间格式、带前后空格的历史深链归一、空白名称不查询全局统计，以及实际 REST 返回空列表时页头显示 0。

### 2026-12-03 · 独立账号修改和设置密码

M35 对照固定 master 的 `config/password/page.tsx:48–139`。新版 [密码表单](../../../apps/web/src/components/modules/platform/PasswordSettings.tsx) 恢复 384px 单列卡片、字段顺序、顶部和卡片前说明、「保存」及原错误位置。普通改密需当前密码，首次使用激活密码时只显示新密码和确认。两次新密码不一致时在本地给出提示。当前密码被拒绝时保留输入并提示修改，失效会话可从错误处重新登录。REST 报错保留错误和请求编号。

固定 master 与新版生产构建通过 Chrome 的同源场景对照，另验英文及 390px。独立 PostgreSQL、ClickHouse 的 HTTP 回环生产 Chrome 实跑普通账号激活、首次设置与原链接回跳、错误当前密码保留输入及编号、长度校验不提交、与账号名相同被服务拒绝、普通改密后新旧密码分别成功和失败。Web 构建及 518 项单测通过，1 项打包用例跳过。

### 2026-12-03 · 归档用例诊断的输入来源

M30 对照固定 master 的 `DiagnosisRunPanel.tsx:69–84`。新版 [DiagnosisRunView](../../../apps/web/src/components/modules/diagnosis/DiagnosisRunView.tsx) 恢复顶部来源用例链接、归档评分结果数量和默认折叠的「查看评测证据」。展开读取诊断启动时保存的用例输入、实际输出、参考答案和评分，附带的 Trace 及文件证据也在同一块。旧版执行轮次编号未进入现有用例诊断快照，页面以已归档的 Trace 版本标识输入。

用同源快照在双版 Chrome 核对来源链接与展开交互。新版另验零分及人工评分原样显示、390px、英文和仅 Trace 报告。PostgreSQL、ClickHouse 双实例的专项测试先保存诊断，再修改当前用例评分。43953 的生产 Chrome 连接隔离服务，打开原报告仍读到冻结评分。完整单测 518 项通过，1 项打包用例跳过。普通实验全套先遇到一条列表摘要旧断言，仍期待响应没有 `watchMode`；本次专项复验按现有响应字段核验。历史会话首屏摘要仍缺批量读取，见 M29。

### M28 · Skill 管理中心概览与预期执行流程

按固定 master 的 `SkillCatalogV2.tsx:1245–1497` 恢复概览的生命周期、生成／分析／优化卡片和默认折叠的预期执行流程。新版 [SkillCatalogLifecycle](../../../apps/web/src/components/modules/optimization/library/SkillCatalogLifecycle.tsx) 读取所选版本的文件清单、已保存静态分析及七日调用记录，较新版本仍可跳至版本页。原来的内容、分析、优化入口移到对应卡片。抽屉与独立内容页继续复用 [SkillFlowPanel](../../../apps/web/src/components/modules/optimization/library/SkillVersionInspection.tsx)，保留重新解析和源文件。最终浏览器验收覆盖切换版本回读、无静态记录、解析成功和失败及跳转。

旧工具栏的「已激活」取已上传、有近期调用或被 Agent 引用的并集。新目录只返回启用标记、版本和资产元数据。逐版本统计仅包含版本明确的运行，按 Skill 扫描索引 Trace，也无法直接累加去重 Agent；不适合逐卡请求或冒充目录汇总。激活筛选、目录七天调用、待优化计数，以及由静态、轨迹、触发和灰度形成的综合健康分仍待对齐口径。

### M29、M23 · 诊断会话及工作台生成文件同步

M29 对照 `fault/page.tsx:931–975,1047–1098` 和 `AgentDebugCapabilitySheet`，迁回九项能力说明及右侧抽屉。快捷提问、请求回显及流式回答进入原对话滚动区，输入框保留发送、引用和失败反馈。历史摘要仍受会话列表字段限制。

M23 对照 `GenerationConversation.tsx:435–460` 和 `SkillWorkbenchShell.tsx:1355–1367`。新版生成流成功且文件持久化后调用现有工作台同步接口，自动读取右侧会话快照。生成失败或取消时保留原快照，独立资产浏览与会话快照仍可切换。生成运行状态和快照同步期间禁止重新绑定或发布，手动同步入口保留为失败后的恢复操作。断线续跑和工具执行过程需现有生成服务额外提供任务及事件。

两项合并发布到 43953 后，在同一轮生产 Chrome 使用受控 REST 和流式响应。工作台模拟发送失败、取消和成功，前两种均不调用同步，成功只同步一次并在右侧显示 `SKILL.md`。诊断核对九项能力、打开和关闭抽屉、快捷问题位置、流式答复和会话读回。登录及入口通过部署检查。范围限上述子界面。


### 2026-12-03 · 诊断历史摘要与 Skill Copilot 快捷操作

| 子界面 | 固定 master 与新版 | 本批验收与遗留 |
| --- | --- | --- |
| M29 · 首次打开诊断历史 | 旧 `fault/page.tsx:679–728,978–1049` → [FaultExecutionDetail](https://gitcode.com/openeuler/agent-insight/blob/c3f8b424a45cc808e67284647147f72ab3e1ca66/apps/web/src/components/diagnosis/FaultExecutionDetail.tsx)、[REST 契约](../../../apps/server/rest-interfaces/observation/fault-history.openapi.json) | 打开抽屉时用现有会话接口读取最新 20 个历史会话的首条提问、条数和更新时间。已知空会话不计入历史展示。更早的记录可按时间打开。真实 Core 用旧格式会话验证读取范围、长标题截断与越权拒绝。Chrome 使用受控 REST 验证打开前零次摘要请求、首次打开已显示标题和 2 条消息、点击后才读取完整历史。 |
| M23 · 会话快捷操作 | 旧 `SkillWorkbenchShell.tsx:1181–1194,1337–1360,1667–1700` → [SkillWorkbench](../../../apps/web/src/components/modules/optimization/workbench/SkillWorkbench.tsx) | 复用旧三按钮样式。评估和实验可从独立浏览的资产回到当前会话版本。Chrome 用预览 REST 验证页签保存及启动优化会话。现有独立优化要求发布的基础版本，进入会话后提交定向诉求。草稿可在静态评测里发起阻断项修复。快捷自动执行和纵向按钮样式见下一批验收。 |

两处代码合并部署在 43953。生产构建、Core/REST 类型检查和 520 项单元测试通过，1 项 Qoder 打包测试跳过。已登记的生成任务刷新续跑及工具过程继续留在工作台待对齐清单。


### 2026-12-03 · Skill 工作台起始选项与快捷执行

- M23 对照固定 master 的 `SkillWorkbenchShell.tsx:1362–1404,1630–1665`。新版 [SkillWorkbench](../../../apps/web/src/components/modules/optimization/workbench/SkillWorkbench.tsx) 在空白会话恢复生成、目录上传和管理中心选版本三张竖排入口。管理中心弹窗复用现有 [WorkbenchAssetPicker](../../../apps/web/src/components/modules/optimization/workbench/WorkbenchAssetPicker.tsx) 和绑定 REST。会话已有工作版本且还未打开对话时，恢复评估、实验、优化纵向布局。
- M23 对照旧 `OptimizationConversation.tsx:443–482,653–664`。新版 [SkillOptimizationSessions](../../../apps/web/src/components/modules/optimization/SkillOptimizationSessions.tsx) 从已发布版本直接提交当前生成或优化输入框的诉求。留空时走现有归并和计划执行接口，空计划给出补充诉求的提示。刷新已保存的会话不会重发上一条指令。当前计划 Core 仅归并静态评估问题，旧版的实验问题归并和草稿优化仍有差异。生成中刷新续跑及工具过程继续按既有条目处理。
- 43953 生产 Chrome 通过 `http://localhost:43953` 的账号表单登录，并返回原 Trace 页。受控 REST 验证三个起始入口、选定历史版本绑定、上传相对路径、空诉求计划执行、两种输入框的定向诉求、刷新和空计划。生产构建和类型检查通过，完整 UT 520 项通过，1 项 Qoder 打包测试跳过。
- M29 使用已归档的真实 OpenCode Trace 在 43953 发起调试诊断并完成。预览可按执行 ID `bc211df31f7b9465d9c41ccb80a201cd` 打开。报告保存受理、运行、完成三条进度和 13 条有 Span 的步骤记录。样本包含三次工具调用及一次诊断模型调用。


### 2026-12-03 · 诊断任务概况和模块过程

- M29 对照 master `src/components/observe/AgentDebugCard.tsx:480–676` 和 `DiagnosisProgressFeed.tsx`。新版 [DiagnosisTaskSummary](../../../apps/web/src/components/modules/diagnosis/DiagnosisTaskSummary.tsx) 恢复任务状态、等待或诊断耗时、最近真实进展和最近成功获取状态。迁移旧时间线的时间戳、状态和折叠较早记录。模块卡按首条过程事件的顺序排列，保留检查范围、证据、Span 定位和缺少独立结果的说明。
- 同一次任务的后续响应如果缺少最新事件，保留此前已收到的记录。一次临时状态读取失败后继续查询，收到有效状态后恢复显示。本次验收在 43953 的生产构建完成。真实 OpenCode 样例核查三条任务事件、13 条步骤记录和对应 Span 定位。受控 REST 验证事件折叠、模块范围、短暂失败、较旧响应以及继续轮询。
- 生产构建和 TypeScript 检查通过。完整 UT 519 项通过，1 项模型超时测试的子进程等待超时，独立重跑该文件 4 项通过，1 项 Qoder 打包用例跳过。新版 Agent Debug 仍只有后端实际记录的阶段事件。独立归档报告的模块结构见下一批验收。


### 2026-12-03 · Trace 调试诊断的独立归档报告

- M30 对照 master `src/components/diagnosis/DiagnosisRunPanel.tsx:69–94`。迁移来源 Trace 入口和任务概况，执行详情与 [DiagnosisRunView](../../../apps/web/src/components/modules/diagnosis/DiagnosisRunView.tsx) 共用 [AgentDebugReportContent](https://gitcode.com/openeuler/agent-insight/blob/c3f8b424a45cc808e67284647147f72ab3e1ca66/apps/web/src/components/diagnosis/AgentDebugReportContent.tsx) 的模块、发现、步骤和证据定位。REST 按既有归档引用读取当次结果。旧归档没有保存的进度事件不补写。产物不可读时仍显示已保存的发现摘要和引用。
- 43953 生产 Chrome 打开升级前已导入的真实 OpenCode 报告 `agent-debug-diagnosis-b4911101329f4cc705aceff9aaec89e7c17f`。通过原 `/fault?runId=` 入口和独立地址核对三类模块、13 条步骤、来源 Trace 与 Span 高亮。受控 REST 验证仅有摘要时的展示。
- 双实例系统测试保存异常 Trace 报告，重新诊断源 Trace 后从另一实例读回原报告和进度，验证归档隔离与登录校验。生产构建、REST/Core 类型检查通过。完整 UT 520 项通过，1 项 Qoder 打包用例跳过。
- Case 归档及直接从 Trace 快照新建的通用报告使用 `agent-insight.diagnosis-report` 产物，保存评分快照、证据和规则发现。旧 Case 报告中基于模型的模块分析、执行轮次和相关展示仍按对应入口追踪。

### 2026-12-03 · 诊断核验、工作台输入与管理中心入口

本轮沿用 `3aedcc9ad` 作为旧版基线。43953 更新到生产构建 `WsmDm1hGVW6-EtNriFuG-`，继续使用现有 API 和数据。

| 子界面 | 原版与新版的核对结果 |
| --- | --- |
| M29 · Skills 步骤核验 | 参照 `AgentDebugCard.tsx:290–303,470–474,1240–1520` 恢复 [独立核验卡](../../../apps/web/src/components/modules/diagnosis/SkillsVerification.tsx)。启动智能诊断时并行提交 Skills 核验，空闲时隐藏。恢复计数、默认收起的步骤、改进建议和进度。双版 Chrome 用同样的任务状态及内容验证提交和展开。真实 REST 双实例验证核验读回及步骤到 Span 的证据。当前原生核验只返回有证据的步骤比对，结果 DTO 中的独立总结和跨步骤建议仍缺原版内容。 |
| M29 · 诊断页额外入口 | 原版将会话数据用于顶部标题和左侧链路树。流程对齐在 Skill 用例分析，可靠性在 Trace 节点。新版移除诊断页的「流程对齐分析」「执行会话」「可靠性事件」卡片，保留左侧链路树和其他模块的相应入口。原版分析成果与新版轨迹评测接口的匹配及归因能力差异仍在 M18 与 N06 对应流程核对。 |
| M30 → M24 · 从诊断进入优化 | 旧 `DiagnosisOptimizationCard.tsx:134–167` 将所选发现带入工作台的待审计划，`OptimizationConversation.tsx:511–603` 记录工具执行、文件和验证。新版 [DiagnosisOptimizationDraft](../../../apps/web/src/components/modules/diagnosis/DiagnosisOptimizationDraft.tsx) 恢复确认和回跳，[SkillOptimizationSessions](../../../apps/web/src/components/modules/optimization/SkillOptimizationSessions.tsx) 读回 OpenCode 工具回执、文件差异和自验证。已有候选继续可查看。浏览器使用订单状态 Case 验证计划、运行、刷新、候选复测和诊断回跳。 |
| M24 · Skill 工作台左栏 | 对照旧 `GenerationConversation` 和 `OptimizationConversation`，恢复 [单一消息滚动区](../../../apps/web/src/components/modules/optimization/CopilotTranscript.tsx)。输入框位于下方，优化会话先显示生成历史再显示优化记录。生产 Chrome 验证长历史、输入坐标、390px 宽度、发送与刷新读回、会话来回切换。消息测试使用受控 REST 响应。 |
| M23 · 管理中心旧评测入口 | 移除目录抽屉生命周期「去分析」与独立详情「Skill 评测」两个旧链接。保留静态评估状态、执行历史和优化入口。生产 Chrome 核对两处移除，同时核对仍在使用的带版本评测直链，以及轨迹与灰度旧链接保留参数的跳转。 |

本轮生产构建、REST/Core 类型检查、完整 UT 通过。UT 共 524 项，其中 523 项通过，1 项 Qoder 打包用例跳过。真实 PostgreSQL、ClickHouse 双实例验证 Agent Debug 归档、Skills 核验和 OpenCode 执行，对照浏览器也读回已有 OpenCode 归档的 13 条步骤及 Span 定位。

用当前 43953 前端连接隔离双实例后端，从实验 Case 点击诊断、选中已核验的 Skill 发现、打开候选稿并发起真实 OpenCode 复测。受控模型响应下界面读回基线 0 分和候选 100 分。首次脚本中的同步复测请求超过 10 秒测试客户端期限，复验将该期限放宽到 45 秒。该路径覆盖现有候选链路，旧版工作台优化计划及过程事件仍待接口评审。同一预览环境核对 Goal Plus、推理基础设施、任务分析和运行时管理旧地址均返回 404。

### 2026-12-03 · 工作台优化报告的 Monaco 对比

- M23 对照 `3aedcc9ad` 的 `OptimizationRecordDiff.tsx:48–107` 与 `MonacoDiffEditor.tsx`，在 [候选报告](../../../apps/web/src/components/modules/optimization/CandidateDiffPreview.tsx) 复用 [旧版对比器](../../../apps/web/src/components/modules/optimization/MonacoDiffEditor.tsx) 的只读模式、语言、行号、换行及内联和并排设置。通过现有候选 REST 读取 before/after。大文件、资源加载期间及加载失败时保留逐行预览。
- 双版 Chrome 以同源响应核对新增、删除、修改文件及同一模式内的切换。新版测试覆盖 390px 视口、切换记录、离开面板、超过 4000 行和阻断 Monaco 资源的逐行预览。隔离 PostgreSQL、ClickHouse 通过真实 REST 保存两份候选，Chrome 核对差异所在行、原始内容、历史选择、刷新和中英文，浏览器异常及 API 错误均为 0。切换文件前解除编辑器的模型引用，避免销毁时仍引用旧模型。
- M29 将 [Skills 步骤核验](../../../apps/web/src/components/modules/diagnosis/SkillsVerification.tsx) 的按钮、空态、状态、步骤计数和进度收进中英文词典。两种语言的 Chrome 复验包含自动并行提交、展开步骤、有值的进度计数。现有原生诊断及工作台优化接口的过程差异沿用上节记录。
- 43953 前端更新到 `cm33ZaHoipASxg8NyaoKX`，继续连接原服务和数据。生产路由清单核对与上一构建一致，Web 构建和接口类型检查通过。525 项单测中 524 项通过，1 项 Qoder 打包用例跳过。

另核对 M28 的旧目录「已激活／未激活」条件。旧 `SkillCatalogV2.tsx:3248–3250` 用七天调用次数、引用 Agent 数或本地上传判断。新版目录返回的当前版本号表示哪版内容生效，筛选仍需对应的调用与引用统计。

### 2026-12-03 · Skill 管理中心的预期执行链路图

- M28 对照 `3aedcc9ad` 的 `SkillCatalogV2.tsx:884–1053,1205–1242,1450–1492`。在 [概览的流程区域](../../../apps/web/src/components/modules/optimization/library/SkillVersionInspection.tsx) 复用 [原版的 React Flow 与 Dagre 布局](../../../apps/web/src/components/modules/optimization/library/SkillExecutionFlow.tsx)，锁定原版解析后的依赖版本。恢复默认折叠、步骤编号、连线、拖动、缩放、适应窗口、长流程缩略图，以及解析和查看 `SKILL.md` 的操作。沿用现有版本级解析 REST，折叠时暂不加载图形组件。
- 双版 Chrome 用同一份 8 步样本核对 7 条连线、拖动缩放和折叠。新版中英文、390px 视口、折叠时重新解析、切到未解析的 v1 并生成其 3 步流程均通过。修复概览的流程与基准组件共用 React key 的问题，切换版本后旧图不再残留。另用实际上传的 `SKILL.md` 在隔离 PostgreSQL 和 ClickHouse 触发解析，Chrome 显示 8 个节点，重开抽屉仍读到同一份结果。
- 43953 更新到 `-MaX6hi9Q7CO-2xuF8Y6n`。生产路由清单、Web 构建和接口类型检查通过，524 项单测通过，1 项 Qoder 打包用例跳过。双实例 Skill Catalog 系统测试首次在服务启动健康检查超时，单独复跑通过并读回同一流程。
- 解析能力仍有差异。旧 `flow-parser.ts:240–278` 调用模型抽取步骤，当前 Core 处理 `SKILL.md` 的有序步骤。纯文字流程和分支抽取仍需单独确认。管理中心激活筛选仍需旧版口径的调用及引用统计。工作台的草稿发布条件另有差异，旧生成草稿完成就可发布，新版 Core 要求生成草稿通过静态评估，上传草稿按现有确认流程发布。

### 2026-12-03 · 诊断过程、工作台消息和管理中心复核

- M30 对照 `3aedcc9ad` 的 `DiagnosisRunPanel.tsx:33–52`。新版 [诊断报告](../../../apps/web/src/components/modules/diagnosis/DiagnosisRunView.tsx#L153) 恢复临时读取失败后每 5 秒重试，继续显示已收到的模块进度。任务进入终态时停止查询，普通客户端错误保留原失败提示和手动恢复入口。Chrome 用一次 503 复现修复前新版的停滞，修复后复核成功响应恢复显示、完成后停查及 401 后停止查询。
- M29 和 M23 重新用双版 Chrome 核查同一份 Skills 步骤核验响应和工作台消息样本。两版分别提交智能诊断及 Skills 核验，核验步骤默认收起并可展开。两版工作台中，历史消息位于输入框上方。新版重新检查 800 和 390 像素下输入及工具位置。真实 OpenCode 历史归档读回复现 3 个诊断模块、13 条步骤及 Span 定位。
- M30 → M23 使用隔离 PostgreSQL 和 ClickHouse 及双实例 REST 再跑一次实验 Case、诊断、按执行版本核验发现、打开候选稿、OpenCode 复测，浏览器读回同一来源实验及基线 0 分、候选 100 分。运行的是实际 OpenCode，模型使用固定测试响应。按原版恢复仍需确认跨模块契约。诊断提供所选发现和源执行的 Skill 版本及摘要，优化 Core 校验后在已有工作台会话中保存计划和记录实际发生的文件修改、校验及复测事件，Web 复用旧版过程展示。验收时需要覆盖单次提交、刷新读回同一计划、失败和重试，以及执行版本失配或无权时停止启动。
- M28 复核管理中心生命周期卡和独立详情的两处旧评测链接均已移除，执行历史和优化仍可进入。带具体版本的当前静态评测仍可读，旧轨迹及灰度直链仍按原参数到各自页面。43953 已更新到生产构建 `B5uLa-v0CH5afsKEUf_gj`。60 项构建路由清单与上一版一致，构建和类型检查通过。524 项单测通过，1 项 Qoder 打包用例跳过。

### 2026-12-03 · Skill 管理中心版本抽屉

- M28 对照 `3aedcc9ad` 的 `SkillCatalogV2.tsx:223–227,762–881,3049–3113`，恢复 [详情抽屉](../../../apps/web/src/components/modules/optimization/library/SkillLibrary.tsx) 的 920 像素宽度和分行标题、版本栏、页签。复用现有目录 REST，额外版本按原样显示发布日期。历史版本与当前激活版分别显示操作和状态。版本不存在时显示明确提示。
- 双版 Chrome 用同一份 6 版本样本核对切换和更多菜单；新版覆盖英文、390 像素视口、激活失败重试、只读角色、待验证版本和删除后的过期入口。独立 PostgreSQL、ClickHouse 通过真实 REST 上传两个版本，浏览器激活历史版本，重开抽屉读回同一版本。原版的发布人、Skill 最近更新时间和激活筛选使用的引用与调用数据仍需对应的目录字段。

### 2026-12-03 · 诊断优化草案的输入卡

- M30 对照 `3aedcc9ad` 的 `DiagnosisOptimizationCard.tsx:28–172`，在 [诊断优化草案](../../../apps/web/src/components/modules/diagnosis/DiagnosisOptimizationDraft.tsx) 复用目标 Skill、锁定版本、发现多选浮层、执行文件快照、约束和提交栏的结构。单一目标直接展示，多目标等待显式选择。浮层使用工程现有的原生弹层方式，主流程沿用候选 REST。
- 新版候选接口要求发现与同一 Skill、执行版本和内容摘要匹配。浮层保留全部诊断发现，将缺少绑定或属于其他基线的发现标为不可选。切换目标清除前一目标的选择和约束。基线摘要核验通过后显示就绪。目录读取失败可重试，摘要不匹配时保留差异提示并禁用提交。
- 双版 Chrome 使用同组四条发现及两个执行版本。旧页可将具备资格的多条发现带入已选 Skill，新页的全选只包含当前版本明确关联的发现。新版中英文、390 像素视口、单目标和空态、原文件展开、错误重试以及重复提交复用幂等键均已核对。旧版工作台优化计划与过程记录仍在上一组回归条目跟踪。
- 隔离 PostgreSQL 和 ClickHouse 双实例经真实 REST 在实验 Case 发起诊断，Chrome 从新浮层选择对应版本的发现，经候选链接复测，读回基线 0 分和候选 100 分。执行器为真实 OpenCode，模型使用固定测试响应。43953 更新到 `ExY6YxY-SKmELE5asXpZg` 并通过中文浏览器复验。生产构建及 REST/Core 类型检查通过，524 项单测通过，1 项 Qoder 打包用例跳过。

### 2026-12-03 · Trace 的 Skill 版本链接

- 对照 `3aedcc9ad` 的 `AgentTraceView.tsx:3924–3998`、`SkillLink.tsx:42–64` 与 `SkillCatalogV2.tsx:3179–3185,3230–3240,3375–3394`。旧版 Trace 已管理的 Skill 进入目录后打开所上报的版本。新版 [Trace Skills 卡片](../../../apps/web/src/components/modules/observation/TraceAgentDetails.tsx#L428) 携带 Skill 名和版本进入 [管理中心的详情抽屉](../../../apps/web/src/components/modules/optimization/library/SkillLibrary.tsx#L87)，详情走按名 REST。结果无需出现在当前目录页即可打开。缺少对应数字版本时保留版本定位并显示「版本不存在」。未能解析为目录版本的上报版本明确说明会打开当前激活版。未注册的 Skill 沿用不可点击和说明提示。
- 关闭抽屉时从当前 URL 清除打开参数，保留其他查询参数和锚点。站点浏览器后退可回原 Trace。只有旧 UUID 的收藏链接仍需对应迁移数据，当前显示无法定位并可按名称搜索。
- 双版 Chrome 核对直接打开历史版及 Escape 后清除打开参数。新版中英文另验空目录结果仍可定位目标、找不到 Skill、未注册 Skill、从 Trace 链接打开 v1、v6 缺失、刷新和浏览器后退。隔离 PostgreSQL 和 ClickHouse 导入带 v1 的测试 Trace，实际通过 REST 读到 v1 的 `SKILL.md`，目录当前激活版为 v2。新构建 `gebmPg7jSkLfIoY6n_zF8` 已部署 43953 并通过中文复验。生产构建和类型检查通过，524 项单测通过，1 项 Qoder 打包用例跳过。

### 2026-12-03 · Skill 静态合规报告

- M18 对照 `3aedcc9ad` 的 `src/app/(main)/skill-eval/page.tsx:4400–4498`、`EvaluationContent.tsx:41–278` 和 `EvaluationFindings.tsx:111–267`。新版 [报告](../../../apps/web/src/components/modules/evaluation/StaticComplianceReport.tsx) 复用原版的总分、维度覆盖、各严重度、薄弱维度和按标准展开问题的结构。评估时间、状态、耗时和评估器显示在页头。
- [静态评测页](../../../apps/web/src/components/modules/evaluation/SkillEvaluation.tsx) 继续用专项评测 REST 读取摘要和历史，用已有工作台静态详情读取问题、证据及建议。只有报告 ID 匹配才展示问题详情。详情读取失败或记录不同步时保留当前摘要并提供刷新。未扫描时仍展示六项标准，当前 Core 返回结构与安全两项百分制结果。总分按评估维度均分贡献并取整，少于三项时对应原版的雷达图空态。
- 双版 Chrome 用同一组结构、安全分数及一条结构问题读回 85 分，核对问题默认折叠、展开证据、原因和建议。新版中英文覆盖 390 像素、首次扫描、零问题、详情失败后刷新及报告 ID 不匹配，桌面维度卡高度与旧版一致。隔离 PostgreSQL 和 ClickHouse 的 Chrome 实际发起两次静态扫描，读回同一 Skill v1 的两条历史、88 分及 `SKILL.md:1` 证据，刷新后仍可展开最新问题。历史条目只提供摘要，独立报告证据对应最近一次评估。43953 更新到 `c028uFUA259q0EYgLsTn3` 并通过中文复验。生产构建和类型检查通过，524 项单测通过，1 项 Qoder 打包用例跳过。

### 2026-12-03 · Skill 评测页头与版本切换

- M18 对照 `3aedcc9ad` 的 `src/app/(main)/skill-eval/page.tsx:922–999,1508–1566`。新版 [Skill 评测](../../../apps/web/src/components/modules/evaluation/SkillEvaluation.tsx#L161) 将 Skill、版本和当前版本标记放回页头。进入静态报告后，页头的 Skill 评测链接回到同一资产和版本的总览。选择另一 Skill 时回总览并选其当前激活版，只切版本时留在原视图。用目录 REST 的下一页及按名读取保留新版数据范围。
- 浏览器地址和当前选择使用同一组 Skill、版本和视图参数，避免两次回写彼此覆盖。双版测试中，旧版切换 Skill 时页面已回总览，URL 仍偶发保留 `view=static`。新版按一次 URL 更新提交完整选择。直接进入不存在的数字版本时，沿旧版回到当前激活版，并把实际读取的版本写回地址。

- 双版 Chrome 对照相同 Skill 及版本。新版另验晚到响应、无效版本、目录首屏之外的 Skill、空目录、中英文和 390 像素布局。隔离 PostgreSQL 和 ClickHouse 从页面对同一 Skill 的 v1、v2 实际扫描，分别读回 88 分、100 分，切换和刷新保持准确。43953 更新为构建 `mlVc8uR14Ipu8etFL8Gl-` 并复验。Web 构建和 REST/Core 类型检查通过，524 项单测通过，1 项 Qoder 打包用例跳过。

### 2026-12-03 · 诊断到 Skill 优化复验

- 双版 Chrome 以同一份核验响应验证诊断和 Skills 核验并行启动、步骤默认折叠以及可展开。真实历史归档读回 3 个诊断模块和 13 条步骤，能跳到对应 Span。旧报告独立核验总结、跨步骤建议仍需后端结果。流程对齐在 Skill 用例分析，执行会话信息在诊断标题和证据树，可靠性事件通过 Trace 的节点入口查看。
- 隔离 PostgreSQL、ClickHouse 和双实例 REST 分别验证两个入口。Trace 诊断从实际归档发现选择已核验的 Skill v1 后进入对应版本的候选详情。实验 Case 报告选定实际执行 v2，生成候选并经真实 OpenCode 复测，页面读回基线 0 分、候选 100 分。两组模型均使用固定测试响应。master 由 `DiagnosisOptimizationCard.tsx:134–167` 先创建工作台优化计划，再在 `OptimizationConversation.tsx:511–603` 展示真实工具与自验证事件。新版生成和复测已验证，原版的计划和执行过程仍需按跨模块契约恢复。
- 工作台的同源会话样本在两版均显示历史消息区在输入框上方，新版同时验证 800 和 390 像素下的工具按钮位置。Chrome 复核管理中心生命周期卡和独立详情均无旧的评测跳转，仍可打开执行历史、优化和有版本的静态评测。43953 登录后核对三个模块入口及已下线的九条旧地址，旧私有批评测路径也返回 404。

### 2026-12-03 · 诊断执行链路树

- M29 对照固定 master 的 `src/app/(main)/fault/page.tsx:1657–1849`。在[诊断执行详情](https://gitcode.com/openeuler/agent-insight/blob/c3f8b424a45cc808e67284647147f72ab3e1ca66/apps/web/src/components/diagnosis/FaultExecutionDetail.tsx#L59)复用原版紧凑节点行、分支连线、状态点、编号、类型、故障提示、Token、耗时和引用按钮的顺序。沿用现有执行会话 REST。编号按完整 Span 树从上到下计算，搜索、折叠、证据定位及子 Span 提早上报时保持一致。原版部分节点来自旧上传的 interactions，新旧节点数可能不同。
- 双版 Chrome 使用同一工具调用场景核对编号、Token 和耗时。新版中英文、390 像素、折叠和搜索、无匹配、节点详情和引用均通过。真实 OpenCode Trace 中子 Span 早于父 Span 时也按树顺序显示 13 个编号。已归档报告仍能定位对应 Span。43953 更新为 `qo7V2M6JERHXp2udJYelo` 并复验真实 Trace。60 项构建路由与前版一致。Web 构建、接口类型检查及 524 项单测通过，1 项 Qoder 打包测试跳过。

### 2026-12-03 · 诊断节点详情弹窗

- M29 对照 `3aedcc9ad` 的 `src/app/(main)/fault/page.tsx:1515–1655`。新版[节点详情](https://gitcode.com/openeuler/agent-insight/blob/c3f8b424a45cc808e67284647147f72ab3e1ca66/apps/web/src/components/diagnosis/FaultExecutionDetail.tsx#L116)使用已有执行会话 REST，恢复简写 Token 计数、未完成节点的真实开始时间偏移、状态、输入输出之前的节点元数据及 240 像素的内容区域。无上报时间时省略偏移。新版继续支持从弹窗键盘引用以及查看全部内容。原版的故障编号和定位依据来自带锚点的故障记录，当前执行会话响应提供 Span 上报的错误详情，缺少原版匹配依据。
- 双版 Chrome 用同一工具和模型样本核对 Token 及元数据。新版同时覆盖中英文、390 像素、长输出滚动、生效的引用与回焦、遮罩、Escape，以及打开和关闭全文后仍能查看原节点。单节点弹窗的关闭事件只处理当前弹窗。用真实 OpenCode Trace 读回模型名和 Token，更新 43953 至 `3CQf2zb1lwHGvjr22bF3K` 并复验。生产构建和接口类型检查通过，524 项单测通过，1 项 Qoder 打包测试跳过。

### 2026-12-03 · Skill 工作台右栏文件快照

- M23 对照固定 master 的 `SkillDetailWorkspace.tsx:54–179`、`SkillWorkbenchShell.tsx:1502–1541`。迁回[工作快照](../../../apps/web/src/components/modules/optimization/workbench/SkillDetailWorkspace.tsx)，恢复贴边布局、桌面 240 像素文件列表、文件与内容各自滚动、默认先显示 `SKILL.md` 和下载当前文件。切换右栏版本时，仍存在的相对文件路径继续展示该版本的实际内容。窄栏缩小文件列表宽度。正式资产详情和已有任务状态放入对应区域。
- 在[工作台](../../../apps/web/src/components/modules/optimization/workbench/SkillWorkbench.tsx)显示独立浏览资产及会话绑定版本。浏览和返回使用现有读取，不保存新的绑定。未绑定会话时隐藏返回按钮，已有绑定操作继续显式提交。
- 双版 Chrome 使用同组长文件、嵌套脚本及两个资产版本，比较 240 像素列表、独立横纵滚动、文件名、下载内容、切版本和返回。新版另外核对中英文、无文件版本、未绑定会话和较窄右栏。43953 更新为 `BYaShwp80xcTaf1-iSxL2` 后，通过真实工作台 REST 对照已保存 v2 的三份文件，浏览器逐份读回一致。生产构建、接口类型检查和 524 项单测通过，1 项 Qoder 打包测试跳过。

### 2026-12-03 · Skill 管理中心版本历史与评测对比

- M28 对照固定 master 的 `SkillCatalogV2.tsx:1659–1689,1886–1933,2059–2129,2230–2294,2914–2919`。版本列表恢复相对发布时间、评测状态和原版健康分公式。使用现有静态评测摘要，进入版本页后最多同时读四个版本。请求失败时保留未知状态，评测失败不读取为健康满分。开始对比时只请求两个版本文件及一次现有运行统计，恢复健康分、高优与中优问题、七天调用、成功率、P95 和变化方向。统计无数据时显示缺值，真实零值依原值展示。目录级聚合、单个版本的作者仍缺同口径字段。
- 修复未指定查看版本时激活另一版会跟随切换的问题。打开抽屉时记录当时的查看版本，激活只更新激活状态，删除当前查看的历史版本后回到激活版。沿用权限、待验证门禁和删除确认。
- 双版 Chrome 使用同一评测和用量样本，验证健康分和差值、当前查看、取消删除与确认后的回退。新版通过中英文和接口部分失败场景。独立 PostgreSQL、ClickHouse 实际扫描两个版本，在浏览器对照已保存的质量数据，实际激活 v1、删除已查看的历史 v2，并经 REST 读回仅 v1 仍激活。43953 更新为 `PRNDhFSWptntbWegswMvV` 并复验。60 项生产路由保持一致，生产构建、类型检查及 524 项单测通过，1 项 Qoder 打包测试跳过。


### 2026-12-03 · Skills 步骤核验报告的总结和建议

- M29 对照固定 master 的 `AgentDebugCard.tsx:1426–1488`。原生 Skills 核验在已有结果字段中保存总结和跨步骤改进建议，沿用现有页面结构。建议的证据从已核验步骤与实际 Span 生成，拒绝不存在的引用。旧结果继续可读，重新分析可生成补充内容。
- Chrome 连接隔离 PostgreSQL、ClickHouse 和双实例 REST，读回真实保存的核验总结、建议和原 Trace 证据，检查步骤默认折叠及展开。复验 Trace 诊断选择已核验的 Skill v1 发现，再进入该版本的候选详情。原版工作台的持久化优化计划、工具和自验证过程仍待跨模块契约评审。系统测试使用真实 OpenCode v2.0.32 和固定模型响应，验证调试 A/B。
- 43953 更新到生产构建 `B-cMo31iOJ82p0iHPisC8`，后端保留原预览的数据与账号。浏览器读回已有归档的 3 个诊断模块、13 条步骤及 Span 定位。60 项生产路由一致。类型检查、生产构建、两次隔离系统验证和 525 项单测通过，1 项 Qoder 打包用例跳过。


### 2026-12-03 · 模型注册的保存结果与鉴权提示

- M37 对照固定 master 的 `ModelConfigManager.tsx:299–310,1320–1343`。测试并保存成功时，沿用实际测试耗时与上限更新对应模型卡和健康检查。编辑使用配置 ID，新增只在保存响应中能从原列表唯一定位新配置时更新。编辑表单将已配置提示放在认证信息区域，API Key 使用普通示例输入提示。原版 Key 掩码及独立请求头数量仍需对应读取字段。
- 同一组模型配置的 Chrome 对照复现保存后仍显示未检测，修复后验证中英文、新增与编辑、准确用时和其他模型不受影响。隔离 PostgreSQL、ClickHouse 及本地模型服务验证实际新增、继续使用已保存凭据、无凭据请求、401 重试、健康检查取消、默认模型实际供评测调用和删除。
- 生产构建 `ZT4uTbjWclwS3kSu6d70i` 已更新至 43953，完成登录、旧地址、保存结果的浏览器复验。生产路由共 60 项，类型检查和 525 项单测通过，1 项 Qoder 打包用例跳过。


### 2026-12-03 · Agent 概览的评测版本

- M02.3 对照 `3aedcc9ad` 的 `AgentEvaluationVersions.tsx:13–18` 和 `AssetVersionPicker.tsx:59–68`。评测版本面板恢复紧凑版本菜单、选中勾选、最新标记和行内变更说明。新增版本在历史之上打开独立登记弹窗，关闭后返回原选择，登记成功后选中新版本。沿用原有版本 REST 和幂等键。移动现有菜单到 Web 共享 UI，并保持诊断筛选的行为。
- 双版 Chrome 同一组历史记录验证切换、登记和取消。新版中英文复验显示与键盘回焦、登记失败保留输入、同键重试，并确认诊断时间直链仍选中 3 小时。隔离 PostgreSQL、ClickHouse 真实接收 Trace，从对应的 Agent 卡片看到初始 v1、登记 v2，并从浏览器刷新及 REST 读回同一说明和外部版本号。另验未登录读写被拒绝、同名其他平台保持 v1。
- 43953 已更新到 `Ien7V1Ec0CLQ9XvIKBHl-`，复验登录和两层版本弹窗。生产构建与类型检查通过，路由共 60 项。全量单测 525 项通过，1 项 Qoder 打包用例跳过。菜单定位调整后，最终构建通过中英文 Chrome 和 7 项相关单测。卡片运行状态、所属主 Agent 与统计口径仍见 A01、A07。


### 2026-12-03 · Agent 概览的排序、删除与登录回跳

- M02.1–M02.2 对照 `3aedcc9ad` 的 `agents/page.tsx:137–155,1077–1127`。按平台排序补上组内名称次序，Core 的实际查询和 Mock 使用同一顺序。删除确认恢复标题、400px 宽度、危害说明和靠右操作区。按 Escape 或点击遮罩可取消，返回触发按钮。请求进行中保留弹窗，失败时可以重试，快速取消后可以立即重开。主 Agent 与子 Agent 的说明对应实际 Trace 删除范围。筛选查询收到 401 后，登录入口携带当前平台、时间、主子类型、归属和排序。
- 固定 master 和新版 Chrome 用同组样本核对排序及删除弹窗。新版中英文覆盖取消、键盘、焦点、快速重开、请求中遮罩、503 重试和登录链接。独立 PostgreSQL、ClickHouse 接收真实主子 Trace，验证同平台按名称排序、系统删除返回 403。删除个人主 Agent 后同名系统 Trace 与其他 Trace 可读。删除个人子 Agent 后父 Trace 和根 Span 可读。子 Agent 的 Trace 链接保留平台、归属和子 Agent 范围。
- 前后端更新至 43953/43954，Web 构建 `Wdw_Qk-hY-lPjkHStt8xB` 复验登录和删除确认。60 项路由相同，生产构建、类型检查通过。本轮全量单测 526 项通过，1 项 Qoder 打包用例跳过。仍按 A01、A07 跟踪实际运行状态、所属主 Agent 和统计口径。


### 2026-12-03 · Trace 列表的跨页选择与详情返回

- M03.3、N01.3 对照固定 master 的 `trace/page.tsx:553–565,768–773,1048–1089,1160–1188`。列表和独立详情通过 [Trace 路由布局](../../../apps/web/src/app/(main)/(observation)/trace/layout.tsx) 共享勾选及过滤器状态，筛选、排序和页码由 URL 决定。跨页、调整筛选或排序、看详情后返回可继续操作已选条目。清空选择、完成批量回流或识别为不同账号会清除该批选择。列表读取返回 401 时也会清除已选条目。
- 同组 25 条记录在固定 master 和新版 Chrome 验证跨两页勾选，第二页打开详情再返回，复核筛选、页码、过滤侧栏和两页勾选。新版中英文另验排序保留、主动清空、账号切换隔离。43953 使用 23 条已有 OpenCode Trace 重跑实际两页的选中、详情、返回及清空，未向数据集写入内容。
- 生产构建 `Kaqpk69t_dHlsC7-oGn95` 已更新至 43953，登录和旧地址回归检查通过。60 项生产路由一致，类型检查通过。全量单测 526 项通过，1 项 Qoder 打包用例跳过。评测回链和高级筛选候选计数仍见 A02、A03。

### 2026-12-03 · 诊断和 Skill 入口复验

- M29–M30 用同一份响应在固定 master 与新版 Chrome 复验智能诊断与 Skills 步骤核验独立提交，以及步骤默认折叠、展开、总结和建议。新版生产预览读回 OpenCode 归档的 3 个模块、13 条步骤和 Span 定位。原版执行会话信息位于页头与左侧链路树，流程对齐位于 Skill 用例分析，可靠性事件从 Trace 节点进入。
- 双实例 PostgreSQL、ClickHouse 在 Chrome 分别从 Trace 归档和实验 Case 提交，按实际执行版本选择发现并打开对应候选。Case 的复测使用本机 OpenCode v2.0.32 和固定模型响应，实际浏览器操作读回基线 0 分、候选 100 分。仍待跨模块评审的差异是从诊断生成可回读的工作台优化计划，以及运行中的工具调用、文件修改和验证事件。新版诊断过程按已记录的阶段展示。旧归档的进度以原始记录为准。
- M23 对照相同会话的生成历史和输入框位置，两版历史都在输入框上方。新版补验 800 和 390 像素视口及发送失败重试。优化对话沿用同一消息滚动区，先展示生成历史再展示优化记录。
- M24、M26 与 N08 清理三个通往旧评测总览的入口。独立生成页和优化页的 [Skill 导航](../../../apps/web/src/components/shared/layout/SkillWorkspaceTabs.tsx) 移除旧评测页签，[调试工作台](../../../apps/web/src/components/modules/diagnosis/DebugWorkbench.tsx) 的返回项指向执行诊断。中英文 Chrome 复验这三处及管理中心抽屉、独立详情，仍可打开对应版本的优化和有效专项评测。旧轨迹与灰度深链保留参数，Goal Plus 等已退出路由返回 404。

### 2026-12-03 · Trace 列宽和侧栏数值区间

- M03.2–M03.3 对照固定 master 的 `trace/page.tsx:197–242,355–425,480–519,1419–1449` 及 `TraceFilterSidebar.tsx:184–268`。新版 [Trace 表格](../../../apps/web/src/components/modules/observation/TraceListTable.tsx) 兼容旧总宽、列宽和标签列、恢复用户列默认尺寸，拖动和键盘调整同步保存总宽。侧栏修改数值区间时替换该字段原条件，保留其他字段条件，耗时和费用占位符标明单位。
- 两版 Chrome 读取同一份 2480 像素旧设置并验证拖动与区间替换。新版中英文另验键盘步长、刷新恢复与重置。43953 用现有 OpenCode Trace 验证带新范围的实际 REST 请求和列表返回，未写入业务数据。候选值计数仍见 A03。
- 两组 Web 修正一起部署至 43953，生产构建为 `HMBYGroqD8pnCUwYmwkvC`，路由共 60 项。类型检查通过，526 项单测通过，1 项 Qoder 打包测试跳过。生产 Chrome 回归登录与登录回跳、诊断报告、旧入口和真实 Trace 列表。

### 2026-12-04 · Trace 执行链路内的搜索导航

- N01.1 对照 `3aedcc9ad` 的 `AgentTraceView.tsx:1093–1133,1316–1344,2013–2022`。新版 [TraceTimeline](../../../apps/web/src/components/modules/observation/TraceTimeline.tsx) 分别维护搜索命中与详情选择。输入关键词立即定位首个命中，Enter 和 Shift+Enter 以及上下按钮循环定位。Ctrl+F 聚焦并选中已有关键词。清空时保持已经可见的命中位置和原详情。
- 两版 Chrome 使用同一条 OpenCode 执行搜索 `read`，键盘定位过程通过。master 命中模型与工具节点，新版另命中独立上报的系统消息 Span，计数分别为 2 和 3。原版滚动区的跟随最新与跳到底部，以及两版节点内容与统计的口径仍要核对。
- 双语 Chrome 用 125 条 Span 的受控分页响应复验。打开详情只请求首批 100 条。搜索覆盖已加载 Span，继续加载后更新计数，失败时可按原游标重试。上下按钮可切换命中，点击行可打开详情。加载和切换命中期间保留已选详情。原版会为搜索加载所有交互，此差异沿用新版按需读取，已在搜索结果中说明范围。
- 43953 更新至生产构建 `85L9nHRkUiAGG9U5f_bzN`，复验登录回跳、真实 Trace 搜索以及游标失败重试。60 项生产路由一致，Web 构建、接口类型检查通过，526 项单测通过，1 项 Qoder 打包用例跳过。业务页面均位于 `apps/web/src/app/(main)` 的对应模块组。

### 2026-12-04 · Trace 执行链路的滚动与跟随

- N01.1 复用固定 master 的 `TraceSpanViewport.tsx:25–145` 和原版滚动控制器。在新版 [TraceSpanViewport](../../../apps/web/src/components/modules/observation/TraceSpanViewport.tsx) 恢复底部操作、跟随、新内容提示和切换搜索或筛选时的滚动定位。选择节点、向上滚动或进入搜索时暂停跟随。再次滚至底部会恢复跟随并清除提示。
- 固定 master 和新版 Chrome 对照同一条已保存 OpenCode Trace。进入时保持初始位置，点击「跳到底部」进入跟随，右侧详情保持原节点。隔离 PostgreSQL、ClickHouse 和双实例 REST 实际索引三批 OTLP，Span 数从 60 增至 64，再到 68。浏览器复验跟随追加、暂停后保留位置和节点、新内容提示及恢复跟随。
- 新版按现有游标读取。中英文及 390 像素 Chrome 用 125 条 Span 验证只请求首批 100 条，手动加载第二页后滚动到底部，搜索回归包含分页错误重试。跳到底部作用于已加载的节点。原版可随已读取的全部交互移动，未加载的后续页仍需先加载。
- 43953 更新至生产构建 `n5K3qlTKhEgSjmtVn9unv`，登录回跳、实际 Trace 和分页回归通过。60 项生产路由一致，接口类型及生产构建通过。546 项单测通过，其中 20 项为迁入的原版滚动控制器测试，另有 1 项 Qoder 打包用例跳过。

### 2026-12-04 · Trace 右栏概览与上下文

- N01.2 对照 `3aedcc9ad` 的 `AgentTraceView.tsx:806,1491,4006–4084,4179–4333`。右栏概览按父子关系、调用统计、Token 消耗、快速定位排列。Trace 工作区保留所选 Agent 页签，从工具详情返回时恢复。当前 Agent 缺少所选上下文时显示概览，切回有该上下文的 Agent 时恢复原选择。
- `agent-trace.ts:452–512` 将系统提示和 Hook 上下文归入专门页签。新版对应的上下文叶节点从常规调用树和搜索结果移到各自页签，原 Span 直链仍可查看。双版 Chrome 用同一条 OpenCode 执行验概览顺序、页签返回及搜索 `read` 的两个命中。相同上下文样本另验 Markdown 代码块保留字面反斜杠、原样复制和 Escape 退出。新版覆盖中英文、子 Agent 缺少上下文及剪贴板权限被拒时在弹窗内回退复制和回焦。
- 隔离 PostgreSQL、ClickHouse 和双实例 REST 实际接收系统提示、Hook 及工具 OTLP Span。Chrome 从另一实例查看并复制两类正文，读回原始文本并打开系统提示 Span 直链。43953 更新至 `UYlankCHEmXpusq7h2XhE`，复验登录回跳、真实 Trace 和回退复制。60 项生产路由一致，生产构建、接口类型检查及 546 项单测通过，1 项 Qoder 打包用例跳过。
- 另核对旧 DeepSeek Harness 的「上下文」「相邻对比」。旧 `HarnessContextTabs.tsx` 依赖逐请求成员及正文保留策略。当前 `framework-otlp-logs.ts` 的详情投影提供模型和工具等事件，缺少对应的成员、相邻差异及限时正文读取契约。专项查看按已批准的存储和访问边界继续确认。

### 2026-12-04 · 诊断到 Skill 优化和入口复核

- 固定 master 与 43953 按同一任务响应复验智能诊断、独立 Skills 步骤核验、默认折叠及展开。实际预览读回已归档 OpenCode 报告的 3 个模块、13 条步骤及 Span 定位。[SkillsVerification](../../../apps/web/src/components/modules/diagnosis/SkillsVerification.tsx) 恢复 master 在已记录但无法找到账户可读的 Skill 版本时的跳过说明、管理中心入口和单独重试。Chrome 用现有 REST 错误契约复现并核对。master 的 `/fault` 使用标题与链路树展示执行会话。流程对齐在 Skill 用例分析，可靠性事件在 Trace 节点详情。新版诊断页也保留标题与链路树，流程对齐在 [TrajectoryEvaluation](../../../apps/web/src/components/modules/evaluation/TrajectoryEvaluation.tsx)。新版 [Trace 详情](../../../apps/web/src/components/modules/observation/TraceWorkspace.tsx) 的执行会话和可靠性按钮目前按整次执行展示。节点级可靠性响应仍缺可匹配到 Span 的锚点，待对齐。
- 在隔离 PostgreSQL、ClickHouse 及两实例 REST 上，从 Trace 诊断选择实际执行的 Skill v1 发现，打开对应候选，另一实例读回核验总结、建议及证据。从实验用例实际创建诊断、核验执行时的 Skill v2、生成候选、在浏览器发起 OpenCode v2.0.32 复测并读回基线 0 分、候选 100 分。模型使用固定测试响应。master 从诊断报告创建工作台计划，执行后查看工具调用和自验证。新版 [诊断优化](../../../apps/web/src/components/modules/diagnosis/DiagnosisOptimizationDraft.tsx) 直接生成并链接候选详情，原生 Trace 诊断的进度目前只有任务阶段。恢复计划和过程需确认诊断到优化的跨模块方案。
- 两版 Chrome 用同组工作台生成历史核对消息在输入框之上、工具区在输入框之下。新版另验 800 与 390 像素视口和发送失败后草稿保留。优化对话在 1440、800、390 像素下按生成历史、优化历史、输入框排列，消息区域可独立滚动。管理中心抽屉和独立详情未显示旧评测总览，保留对应版本的优化和历史入口。带参数的轨迹和灰度直链仍有效。43953 按已登录账号复验十个退役地址均返回 404。

### 2026-12-04 · Trace 加入评测数据集的三步流程

- M03.5、N01.3 对照 `3aedcc9ad` 的 `TraceBackflowDialog.tsx:429–716`。恢复选择数据集、字段映射、数据预览三个步骤，列表和详情共用 [TraceDatasetBackflow](../../../apps/web/src/components/modules/evaluation/TraceDatasetBackflow.tsx)。沿用现有 REST 读取 Trace 草稿及版本。选中已有数据集后按版本读取字段。保存后关闭弹窗并在发起页面显示写入数、重复数和版本链接。旧版在数据集列表展示字段数，保存反馈在短暂提示中。
- 按固定 master 的首个映射来源取值。Core 将预览中编辑过的输入、预期输出与轨迹写入对应标准用例字段。未映射时保留既有默认值。隔离 PostgreSQL、ClickHouse 及双实例验证经过编辑的预期输出、副本读回和重复用例去重。
- 固定 master 与新版 Chrome 使用同源 OpenCode 执行及受控数据集接口核对三步、编辑和保存。新版中英文另外验证列表多选、打开后取消并立即重开、JSON 错误、重复提示及失败后沿用原请求重试。43953/43954 更新完成，Web 构建 `3Df_-BgAA7zy5UOL1kWek`，60 项生产路由一致，接口类型检查通过。全量单测 546 项通过，1 项 Qoder 打包用例跳过。

### 2026-12-04 · Trace 批量导入弹窗

- M03.5、N01.3 迁入固定 master 的 `src/components/trace/trace-batch-import-dialog.tsx:380–682`，保留[批量导入弹窗](../../../apps/web/src/components/modules/observation/TraceImportDialog.tsx)的文件选择、拖放、三列表格、批次进度、结果筛选、单项原因与重试。停止或确认取消时保留当前请求，后续文件停止。成功结果在弹窗内逐项打开独立 Trace，列表保持筛选和选择。使用现有导入 REST 上传原始文件字节，旧执行包显示执行数和子 Agent 数，新 Span 包显示 Span 数。浏览器单文件上限为 50 MB，服务端默认 32 MiB。
- 双版 Chrome 用受控响应对照混合结果、单项重试、停止、暂不取消及确认取消。新版英语和中文结果状态分别通过。用同一次实际 OpenCode 执行从 master 和重构版实际导出 v1、v2 文件，在浏览器导入隔离 PostgreSQL、ClickHouse。两实例读回两份结果，v2 的 Span 内容一致、重新分配的 Trace ID 可打开，重复导入同一文件返回原结果。
- 43953 更新为 `-VOlyXYA2DlkaPUb3nKxY`。生产 Chrome 在 390 像素视口复验拖入长文件名、单文件完成仍留在结果、Escape 回焦和列表勾选保留。生产路由共 60 项，构建和接口类型检查通过。全量单测 546 项通过、1 项 Qoder 打包用例跳过。

### 2026-12-04 · Trace 系统标签和主 Trace 用户标签

- M03.5、N01.3 对照固定 master 的 `trace/page.tsx:322–344,2280–2310,2400–2679`。复用 [TraceSystemTag](../../../apps/web/src/components/modules/observation/TraceSystemTag.tsx) 的原版徽标、图标和框架显示名。列表按 Multi-Agent 或 SUB、Skills、框架顺序展示。SUB 保留已上报的子 Agent 名称或类型。Trace 详情复用框架标签。
- 两版 Chrome 用相同记录核对系统标签和用户标签的版本／业务分组、绑定和移除。新版 Chrome 用早于保存发出的列表响应复现勾选被复原，现拒收旧快照并重新读当前页。用一次绑定失败复现重复创建，现保留首次创建的 ID，并在重试时继续绑定。两种语言的重试均通过。
- 隔离 PostgreSQL、ClickHouse 和两实例 REST 使用真实 OpenCode 父子 Trace。浏览器从列表绑定版本标签和新建业务标签，再从详情移除业务标签，返回时保留访问范围，按版本标签筛中主 Trace。双实例读回相同绑定。43953 更新为 `yJEebPEdQnd1vjeYx7CdO`，复验 390 像素下浮层、保存、Escape 及焦点返回。60 项生产路由一致，构建、类型检查和 546 项单测通过，1 项 Qoder 打包用例跳过。
- 原版用独立执行记录保存子 Agent 标签。新版 `traceTagExecutionLookup` 及标签绑定表只接受 32 位根 Trace ID，实际 OpenCode 子执行读标签返回 `TRACE_TAG_EXECUTION_NOT_FOUND`。当前子详情标明标签适用范围并禁用误操作。恢复独立打标需先确认存储迁移。建议沿用已有执行标签接口，在绑定中保存 Trace 与可选 Span 标识，旧绑定保留根范围。验收覆盖子标签单独筛选、删除父或子时的绑定清理、目录计数、普通账号隔离，以及 PostgreSQL、openGauss 的旧库升级。

### 2026-12-04 · 诊断过程、工作台消息与旧评测入口复验

- 以 `3aedcc9ad` 为对照，Chrome 用同一份响应检查诊断和 Skills 步骤核验独立并行提交、总结、建议及默认折叠的步骤。新版预览实际读回已归档的 OpenCode 诊断，包含 3 个维度、13 条步骤及 Span 跳转。master 将执行会话信息放在诊断页头和链路树，可靠性放在有对应事件的 Trace 节点详情，流程对齐从 Skill 用例分析进入。新版 Trace 的「执行证据」页签按整次执行提供「执行会话」「可靠性事件」，两按钮在实际 Trace 上可读。原生流程匹配使用归一化标题比对，尚未覆盖 master 的轨迹归因结果及其展示。
- 在隔离 PostgreSQL、ClickHouse 及双实例 REST 复验 Trace 诊断选中 Skill v1 的发现后进入候选详情，在另一实例读回核验总结、建议和证据。从实验 Case 发起诊断、核验执行时的 Skill v2、生成候选，浏览器发起真实 OpenCode v2.0.32 复测并读回基线 0 分、候选 100 分。模型使用固定测试响应。新版 Trace 诊断运行时只有任务阶段，优化进入候选详情。原版的工作台优化计划、工具调用、文件修改和自验证过程待按跨模块方案恢复。
- 两版 Chrome 用同组生成会话核对消息、输入框和工具栏顺序。新版 800 和 390 像素布局、发送失败保留草稿通过。生产候选的优化对话在 1440、800、390 像素下，生成历史和优化历史都在输入框上方，历史独立滚动。
- 管理中心抽屉及独立详情确认没有旧评测跳转。移除其他专项评测页的通用旧页签，无 Skill 的旧总览转到工作台。保留指定 Skill 的评测页、轨迹及灰度直链，旧灰度地址带任务编号时会传到新页面。43953 更新为 `-MRQ5K35kfq60Uwwfr8ZR`。生产候选中英文 Chrome 及切换后的登录回跳、入口复验通过，60 条生产路由一致。接口类型检查和工作区 549 项单测通过，1 项 Qoder 打包用例跳过。

#### 43953 当前预览复核

- 生产预览 `YUHOjIx0izZQg8Lf9STli` 同源复验 Skills 步骤核验独立提交、已保存的总结和建议、步骤展开。实际预览的 OpenCode 归档仍可见 3 个诊断维度、13 条步骤并定位 Trace 节点。执行级两按钮在 Trace 的「执行证据」内，对应原版页头、链路树及节点可靠性详情的不同入口。轨迹用例端的流程对齐走现有 REST，原生匹配已验证名称命中和跨实例读回，原版 Skill 归因与改进项写入仍待对齐。
- 隔离环境用浏览器从 Trace 诊断选择核验后的 Skill v1 发现，进入同版本的候选详情。另从实验 Case 创建诊断、生成 Skill v2 候选，实际用 OpenCode v2.0.32 复测，读到基线 0 分、候选 100 分，模型使用本机固定响应。刷新可读已保存结果。两版同源检查确认工作台生成历史在输入框上方，新版优化历史在 1440、800、390 像素下同样在输入框上方且可独立滚动。另以实际 OpenCode 生成并保存对话，刷新后检查消息和附件回读、消息仍在输入框上方。中英文复查管理中心、独立生成、独立优化、调试与专项评测入口，未发现通往旧通用评测页的导航。
- **待评审的过程对齐。** 诊断 Core 在真实模块开始、完成和失败处记录可续读的过程事件，按现有诊断读取口径提供。优化 Core 使用已授权的诊断结果、所选发现和已核验的执行版本创建工作台计划，会话实际执行时保存工具回执、文件差异、验证进度和结果。验收需在页面看到运行中的模块变化，并从诊断进入计划审阅后触发优化，刷新或切换实例还能读回同一会话、原始证据和已完成的过程。

#### 四项复核 · 预览 `OubKAci2l96jgMiYJ1TvZ`

- 固定 master 和 43953 用同一响应核对 Skills 步骤核验独立提交、默认折叠及展开。真实 OpenCode 诊断归档可读 3 个模块、13 条步骤并定位对应 Span。会话信息在诊断页头和链路树，流程对齐在 Skill 用例分析。新版执行级的「执行会话」「可靠性事件」在 Trace 的「执行证据」中，带关联证据的 RAS 恢复节点及处置回执也在两版浏览器复验通过。Skill 归因仍需补齐。
- 从 Trace 诊断和实验 Case 分别通过浏览器生成对应该次实际执行版本的 Skill 候选，双 REST 实例间可读回。实验 Case 由 OpenCode v2.0.32 复测，读到基线 0 分、候选 100 分，模型使用固定测试响应。原版先进入工作台审阅优化计划，再展示工具和验证事件。新版当前进入候选详情。实际模型请求仍在处理时，两个 REST 实例均只返回任务阶段，缺少诊断模块事件。这两处仍按上文待评审方案跟踪。
- 双版浏览器确认生成历史在输入框上方，工具栏在输入框下方。新版优化对话在 1440、800、390 像素下也保持消息在输入框上方，历史区可独立滚动。管理中心及相关入口经中英文复验，通用旧评测无导航入口，抽查的退役地址返回 404，指定 Skill 的有效专项深链保留。

### 2026-12-04 · Trace 模型调用和长正文预览

- N01.2 复用 `3aedcc9ad` 中 `AgentTraceView.tsx:2091–2167,2535–2788` 和 `trace-render-budget.ts` 的预览上限。模型消息展开最多渲染前 8,000 个字符，普通工具输入输出最多 20,000 个字符，「查看全部」及弹窗复制读已归档全文。新版本也限制收起摘要长度，合并消息全文在打开时才生成。两版 Chrome 用同一主执行和相同长回答核对截断位置、Unicode 边界及原文复制。新版本另验工具正文截断、短正文、中英文及已有顺序证据的工具调用位置。
- [OpenCode OTLP](../../../extensions/observation/agent-runtimes/opencode/otlp.ts) 保留采集到的思考与结束原因。思考时间使用已上报的明确时间段。原版在缺少独立时间时可使用模型调用总耗时。新页面在旧记录缺字段时省略该字段。隔离 PostgreSQL、ClickHouse 和双实例 REST 中，用 OpenCode v2.0.32 实际采集、上传并在 Chrome 从另一实例读回思考正文、可见回答与 `stop`。模型使用本机固定响应。
- 43953 使用生产构建 `8FYnrcn5QxqTvOBbIxjg9`。预览 Chrome 回读已有 OpenCode Trace，第二次模型调用仍展示三条已核验的输入。生产登录跳转、长正文复制和旧评测链接通过。60 条生产路由一致，接口类型检查、549 项单测通过，1 项 Qoder 打包用例跳过。预览账号通过个人安装下载路径取得 macOS 脚本并在隔离目录运行，安装后使用的上传程序与实际联调产物一致。

### 2026-12-04 · Trace 节点的可靠性事件与处置结果

- N01.2、M29 对照 `3aedcc9ad` 的 `RasReliabilityDetails.tsx:105–243`、`trace-markers.ts:117–198` 和旧执行可靠性入口。现有[执行可靠性 REST](../../../apps/server/rest-interfaces/observation/execution-evidence.openapi.json) 读回已归档异常、关联锚点、恢复操作和结果。Core 按 Trace 读取权限限制事件范围，按锚点及异常时间段关联处置。该接口沿用索引定位执行，不加载全部 Span。
- [Trace 节点详情](../../../apps/web/src/components/modules/observation/TraceSpanDetails.tsx) 复用原版的异常标题、数量、徽标、发生时间、摘要、请求动作和回执样式。调用树及 Agent 的「故障节点」支持定位，时间线的详情弹窗也展示处置结果。允许用已记录的 Span、调用、消息或片段标识唯一关联。缺少唯一证据的事件仍可从「执行证据 → 可靠性事件」查看。OpenCode 新上报保留已有消息和片段编号。旧版在树中单列 RAS 恢复节点，并对部分历史消息按时间对齐。新版本目前在已匹配节点直接显示，独立恢复节点、子 Agent 独立事件和 FI 关联仍待对齐。
- 两版 Chrome 对同一异常摘要、恢复操作和成功结果核对了展示。新版生产候选另验中英文、快速定位、非相关节点和无锚点回退。隔离 PostgreSQL、ClickHouse 及双实例 REST 实测两个账号同任务编号的读回隔离、管理员读取。另用真实 OpenCode v2.0.32 和本机模型夹具上报 Trace，再向真实 REST 提交固定 RAS 事件和处置回执，浏览器按运行时消息及片段编号读回。
- 43953 更新为 `WNMXuumMneAas5iNxXtXp`，43954 就绪，已复验登录回跳和新版节点 UI。预览的个人 macOS 安装命令在隔离目录装到新上传程序。60 条生产路由一致，接口类型检查和 551 项单测通过，1 项 Qoder 打包用例跳过。

### 2026-12-04 · RAS 恢复节点与子 Agent 事件

- N01.1、N01.2 对照 `3aedcc9ad` 的 `recovery-tree.ts:120–298` 与 `AgentTraceView.tsx:3210–3285,4091–4140` 恢复独立 RAS 恢复行、筛选、节点详情和故障定位。以实际关联的 Span 确定恢复行位置，缺少唯一锚点时显示在事件所属的 Agent 下。父子执行读到同一事件时，优先保留能核验锚点的归属。仅折叠送达回执能唯一关联且属于同一 Agent 的消息，直接定位这条归档消息仍可读。恢复行是前端投影，导出、分页和用量仍基于原始 Span。
- 沿用执行级 REST。打开子 Agent 或其节点后读取该子执行的事件，切换所属执行时「执行证据」也随之切换。通过隔离 PostgreSQL、ClickHouse 和双实例导入真实 OpenCode 父子归档，提交固定的父子 RAS 样本与处置回执，验证打开前不请求子执行、打开后正确归属、子 Agent 深链只显示自身事件、恢复行可进入详情，以及导出保存原 Span 集合。双版 Chrome 核对恢复节点详情，新版另验中英文、筛选和 390 像素布局。关于旧数据缺失标识，继续使用已确认的锚点与执行归属。原版部分记录的按时间推断与故障注入标记仍待核对。
- 43953 更新为 `YUHOjIx0izZQg8Lf9STli`，43954 就绪。生产登录、恢复节点筛选和窄屏复验通过。60 条生产路由一致，接口类型检查及 552 项单测通过，1 项 Qoder 打包用例跳过。

### 2026-12-04 · 历史 Trace 的 RAS 恢复定位

- N01.1、N01.2 对照固定 master 的 `recovery-tree.ts:65–165`。沿用按时间定位历史模型回复的交互，有完整归档时才在同一 Agent 内匹配事件发生前最近的正文。已有 Span、消息片段或调用锚点优先。缺少可唯一匹配的证据时，恢复行继续显示在对应执行层。有同文重复或明确编号的消息仍可独立查看，避免在历史数据中误折叠。
- [执行证据 REST](../../../apps/server/rest-interfaces/observation/execution-evidence.openapi.json) 返回原已归档的回执正文，没有送达编号时也能在恢复详情读到。双版 Chrome 用相同模型正文、事件时间和重复通知核对位置与通知折叠。新版两页样本在末页到达后完成定位，验证了纯工具调用、另一 Agent 的同文通知、旧通知直达、中英文及窄屏。另在 PostgreSQL、ClickHouse 和双实例 REST 中导入真实 OpenCode 父子归档，提交固定的历史回执，在另一实例读回及验证子执行隔离和原始导出。
- 43953 更新为 `o5QfXq0viCYLgntQrYiyG`，43954 就绪。生产登录回跳、旧消息分页和当前恢复树复验通过。60 条生产路由一致，构建与类型检查通过。556 项单测通过，1 项 Qoder 打包用例跳过。

### 2026-12-04 · 轨迹用例的分析结果汇总

- N06.1 对照 `3aedcc9ad` 的 `skill-eval/page.tsx:3790–3811,4331–4393` 和 `evaluation-content.css:764–856`，在[轨迹评测](../../../apps/web/src/components/modules/evaluation/TrajectoryAnalysisSummary.tsx)恢复可折叠的分析结果卡。沿用所选批次的结果 REST 和百分制舍入规则。总评分和通过率只计算结果分、轨迹分都已保存的完成用例，真实零分计入。每条两项平均达到 60 分计为通过。缺一项、失败或取消仍留在执行记录与总数中。超出当前读取范围时显示已加载条数。
- 双版 Chrome 使用同样的五条记录，两版均显示总分 62、结果均分 50、轨迹均分 74、通过率 50%、进度 2／5。新版复验中英文、收起、切批次、空批次、全零、读取上限及窄屏。隔离 PostgreSQL、ClickHouse 和双实例 REST 中导入真实 OpenCode 父子 Trace，按两种轨迹批次分别评分。使用本机固定模型响应，两种批次均在另一实例读回结果 0 分、轨迹 56.4 分，Chrome 汇总显示总分 28、通过率 0%、进度 1／1。
- 43953 更新为 `2RqPKuYXMbPAgWBMXMwDJ`。生产登录回跳、分析汇总和 Trace 恢复节点复验通过。60 条生产路由一致，构建、类型检查和 557 项单测通过，1 项 Qoder 打包用例跳过。轨迹偏差归因及优化项回写沿用诊断流程差异条目。

### 2026-12-04 · 用例评分到流程对齐的执行定位

- N06.1 对照 `3aedcc9ad` 的 `skill-eval/page.tsx:1297–1388` 及 `preset-evaluators.ts:30–41`。从指定 Skill 新建实验式轨迹批次时，按原版顺序默认选择任务完成度和轨迹质量。已归档的主 Trace、子执行编号直接作为流程对齐目标。旧运行时任务号仍使用现有查询，只有能确认关联时才开启对齐。子执行结果的 Trace 链接带上对应 Span。
- 在旧预览复现已保存的 Trace 编号被当成任务号查询，导致详情缺少对齐操作。新版中英文 Chrome 验证直接编号、旧任务号、不存在的旧号、子执行深链及评分后自动对齐。隔离 PostgreSQL、ClickHouse 和两个 REST 实例使用真实 OpenCode 父子归档及固定模型响应，为测试归档绑定同一个已注册 Skill 版本。浏览器实际提交两个执行并完成评分与对齐，从另一实例分别读回两份流程结果，子执行仅含自身证据。刷新批次后从结果详情验证子 Trace 链接。
- **Trace 选择器待对齐。** master `skill-eval/page.tsx:4795–4810` 要求主 Skill 和指定版本匹配。当前通用候选没有主 Skill 版本过滤，现有 Skill 日志包含子调用并读取 Trace 明细，无法代替分页候选列表。待评审方案是在观测列表提供可核验的主 Skill 及版本过滤，筛选只使用已有归档证据，保留已有的可见范围和分页。验收覆盖同名不同版本、只在子 Agent 调用、缺版本、跨页搜索及勾选。
- 43953 更新为 `wXnlrGCdtP9TIM84WC2FW`，43954 就绪。生产登录回跳、自动对齐、主子执行入口与分析结果汇总复验通过。60 条生产路由一致，最终构建通过，定向单测与双实例浏览器测试通过。

### 2026-12-04 · 轨迹评测执行记录

- N06.1 对照固定 master 的 `ExecutionRecordsTable.tsx` 和 `skill-eval/page.tsx:3187`，恢复[评测执行表](../../../apps/web/src/components/modules/evaluation/TrajectoryExecutionTable.tsx)的八列、指定 Skill 批次的默认折叠、列宽记忆和行内用例证据。执行 Trace 链接使用归档的执行标识，子执行直接定位到对应 Span。查看评分使用实验 Case 标识。两种分数保留独立显示，有零分显示零，缺项显示横线。预期两种评分但只有一项时显示「部分评测」。
- 两版 Chrome 用同组记录核对执行区折叠、列结构、链接、零分及部分评测。新版另验中英文、键盘调宽与刷新、390 像素、活跃批次刷新时保持展开，以及失败 Case 单条重评。隔离 PostgreSQL、ClickHouse 和双实例 REST 使用真实 OpenCode 父子归档及固定模型响应。Chrome 提交父子执行的评分，两条执行均读回结果 0 分、轨迹 56 分，并核对各自 Case 链接及子执行的流程对齐。
- 现有归档保存过评估器会话编号时可以打开。原生评测结果没有分项评估器会话标识，列中保留空态。原生实验重评沿用失败或取消 Case 的现有入口。复核 master `skill-eval/page.tsx:4267–4276`，双分齐全的完成用例点击「重试」只提示已完成。旧版部分评测可尝试重评。原生接口先前只接受失败或取消状态，恢复结果见下方「部分评测与用例重试」。
- 43953 更新为 `1Ccz18HOwH3legIudvZTA`，使用原 API 和数据。生产 Chrome 复验账号登录回跳、轨迹表、Trace 列宽记忆、诊断核验与归档、工作台输入框、旧评测入口。浏览器连接隔离的双实例后端再次从实验 Case 发起诊断，创建对应 Skill v2 候选，经 OpenCode v2.0.32 与固定模型响应复测得到基线 0 分、候选 100 分。60 条生产路由一致，生产构建和类型检查通过。

### 2026-12-04 · 轨迹评测进度与刷新恢复

- N06.1 对照固定 master 的 `skill-eval/page.tsx:3371–3462,4198–4248`。恢复[执行区标题](../../../apps/web/src/components/modules/evaluation/TrajectoryExecutionTable.tsx)的完成进度、平均分，以及运行中、部分评测、失败数。刷新遇到运行中或失败的批次会展开执行区，已归档的两项评分仍按同一口径显示。当前批次读取新状态期间保留已显示的行与打开的详情，手动折叠后轮询保留选择，切换批次时重新按新批次状态展开。沿用现有批次与评测结果 REST。
- 双版 Chrome 用同一批次样本验证 1／4 完成、平均 45 分，以及运行中、部分评测、失败各 1 条。重构旧构建同样本复现标题只有总数、轮询卸载当前详情。候选复验中英文、失败批次刷新自动展开、延迟回包中保留打开行、折叠后继续更新，以及切换到已完成批次时只显示新批次。隔离 PostgreSQL、ClickHouse 和双实例 REST 中使用真实 OpenCode 父子归档和固定模型响应。浏览器刷新真实运行批次后看到当前进度，任务结束后执行区继续展开，另一实例读回结果 0 分、轨迹 56.4 分。
- 43953 更新至 `gAPfIbsfzyfWpAj4iY1OF`。60 条生产路由一致，构建和类型检查通过。560 项单测通过，1 项 Qoder 打包用例跳过。

### 2026-12-04 · 部分评测与用例重试

- N06.1 对照固定 master 的 `skill-eval/page.tsx:1318–1372,4267–4293`。双维评测若只返回一项可校验的分数，保存该分数和诊断信息，执行区显示「部分评测」。两项都无有效结果时仍记录失败。重试使用原 Case、已有 Trace、参考用例及批次评估器。成功提交后待本次结果到终态再按原执行发起流程对齐。两项均完成的用例点击「重试」显示原版提示。
- 双版 Chrome 核对部分评测使用当前批次、完成用例只提示、重评后再对齐。新版中英文通过；模拟迟到响应期间保留旧数据，不用旧结果提前启动对齐。隔离 PostgreSQL、ClickHouse 与双实例 REST 导入真实 OpenCode 父子归档，模型夹具先返回结果 0 分，再返回完整双维评分。浏览器从部分评测重试同一子执行 Case，读回结果 0 分、轨迹 56.4 分与新对齐结果。双实例系统测试另验同幂等键响应一致、不同键运行中拒绝、完成后拒绝再入队。
- 沿用[用例重试 REST](../../../apps/server/rest-interfaces/evaluation/experiment-management.openapi.json)与现有存储。43953 运行生产构建 `lpeXTk7Zj7XJeuNGJQrE6`，43954 使用原预览数据重启。生产登录、已归档诊断、执行进度及用例重试浏览器复验通过。60 条路由一致，类型检查和 561 项单测通过，1 项 Qoder 打包用例跳过。

### 2026-12-04 · Skill 用例评测任务选择与新建

- N06.1 对照固定 master 的 `EvalTaskPicker.tsx`、`NewEvaluationBatchDialog.tsx` 和 `skill-eval/page.tsx:841–898,1235–1295`。迁入[任务选择器](../../../apps/web/src/components/modules/evaluation/TrajectoryBatchPicker.tsx)的「新建评测任务」、当前任务、历史选择和新标签打开详情。历史行显示总数、完成数、运行数和日期。按账号、Skill 和版本记忆所选任务，并把任务编号写回链接。显式链接优先，打开分享链接不会覆盖历史选择。换页保留选中，失效的本地选择回到可用任务，其他版本的直达链接显示不可用且不加载结果。
- [新建任务弹窗](../../../apps/web/src/components/modules/evaluation/TrajectoryBatchDialog.tsx)沿用名称、默认时间名称、描述和配置评估器。无评估器时显示提示并禁用提交。空批次通过现有 REST 创建，开始评测时将已选 Trace 追加到当前批次并使用其评估器。master 允许同一 Skill 的某些空任务跨版本复用。新版批次在创建时已绑定版本，关联和回填都按该版本执行，其他版本可另建任务。
- 两版 Chrome 核对切换、离开后回到同一任务、URL、详情入口和新建弹窗。新版额外验证中英文、账号及版本隔离、390 像素、空评估器和 Escape。真实双实例 PostgreSQL、ClickHouse 中创建超过 50 个空批次，浏览器切到后页选中旧任务，返回后正确读回。另从弹窗创建空批次，追加真实 OpenCode 归档并用固定模型响应评分，从另一实例读回结果 0 分、轨迹 56.4 分。删除本次临时测试任务后，源 Trace 仍可读。
- 43953 更新为生产构建 `OubKAci2l96jgMiYJ1TvZ`，60 条路由保持一致。登录回跳、已有 Skill v2 直达以及任务切换、新建和删除已在预览复验。Web 构建、接口类型检查和 561 项单测通过，1 项 Qoder 打包用例跳过。

### 2026-12-04 · Skill 用例评测配置

- N06.1 对照 `3aedcc9ad` 的 `src/components/skills/ConfigMultiSelect.tsx` 和 `skill-eval/page.tsx:769–837,3628–3655`。迁入顶部[配置区](../../../apps/web/src/components/modules/evaluation/TrajectoryCaseConfiguration.tsx)的数据集和评估器多选、选择摘要及数量。选择按账号、Skill 和版本记忆。引用保留所选数据集的版本与摘要。新任务使用配置中的评估器，已有任务追加 Trace 时使用任务创建时的评估器。数据集列表沿用现有 REST 分页，已选项在换页时继续显示。
- 固定 master 与新版 Chrome 用同名参考集和自定义评估器验证选择及回访恢复。新版补验跨数据集分页、Escape 回焦、390 像素视口、账号和版本隔离，以及创建任务和追加评分的请求。已选评估器下线后显示不可用，仍可取消选择。
- 隔离 PostgreSQL、ClickHouse 和双实例 REST 导入真实 OpenCode 父子归档。浏览器选择两份参考集，随后发布其中一份的新版本。追加已有 Trace 时实际匹配旧版本的用例。模型请求与另一实例读回的冻结用例均包含旧版预期输出和参考轨迹，固定模型评分为任务完成度 0 分、轨迹质量 67 分。
- 43953 更新至 `pQAaj9ktFdxefMOpvKFSV`，使用同一 43954 服务和现有数据。复验登录回跳、实际 Skill v2 链接和配置交互。60 条路由一致，生产构建和接口类型检查通过。单测 562 项通过，1 项跳过。
- **待对齐。** 原版「用数据集生成」会用所选 Skill 版本执行用例、生成 Trace，再加入同一评测任务。新版这里可以把已有 Trace 与参考用例手动配对；实际生成仍需接通固定 Skill 的执行和结果回写。已有 Trace 的主 Skill 版本筛选见 N06.1 记录。

### 2026-12-04 · 质量监控执行记录评分

- M17 对照 `3aedcc9ad` 的 `ExecutionScoreTable.tsx:80–188` 和 `quality/page.tsx:101–117`，迁回[执行记录评分](../../../apps/web/src/components/modules/evaluation/QualityExecutionTable.tsx)的七列、得分条、工具／成本／安全信号、每页 20 条和行内诊断链接。选趋势时段后自动展开且从第 1 页开始，清除后回完整时段。保持已打开分页，折叠后不重复请求，首次展开前沿用报告中的样本计数。按账号权限使用现有质量 REST。
- 执行明细新增可选 `securityHit`，复用质量 Core 对归档错误证据的判定规则。未评分显示 N/A 和未评分，缺失时延显示暂无数据。旧服务按启发式组合计算操作分，新服务保留已有 Trace 显式得分及原生质量得分的优先顺序，同一输入的分数计算另列核对。执行查询遵守 REST 的时间范围左闭右开，避免趋势相邻桶重复记录。
- 双版 Chrome 使用同样的 21 条记录核对列顺序、零分、每页 20 条和点击行到诊断。新版中英文另验 390 像素、未评分、工具和时延阈值、切页后折叠、趋势时段及清除。真实 PostgreSQL、ClickHouse 与双实例 REST 验证归档错例及普通例、安全信号、范围边界和跨实例读回。43953 更新为生产构建 `BDqe6EWG144VFswSyT39e`，43954 验证就绪后沿用原数据。实际预览账号在浏览器打开归档记录的诊断。生产构建、接口类型检查及 562 项单测通过，1 项跳过。

### 2026-12-04 · 质量监控筛选与首屏结论

- M17 对照固定 master 的 `QualityConfigBar.tsx`、`QualityHero.tsx` 和 `MethodologyCards.tsx`。恢复[筛选条](../../../apps/web/src/components/modules/evaluation/QualityConfigBar.tsx)的 Agent 记录数、时间按钮和 Skill 选择，[首屏结论](../../../apps/web/src/components/modules/evaluation/QualityHero.tsx)的综合分、两端非空趋势桶差值、P0／P1／P2、错误数和前三项待处理问题，以及[三个可下钻的维度卡](../../../apps/web/src/components/modules/evaluation/QualityDimensionCards.tsx)。切换筛选保留已打开的明细区，重新读取当前条件的报告。低样本标记结论供参考，无覆盖维度显示 N/A。
- 报告 REST 补充已计算的评分分级、错误事件数和问题对应的一条归档执行。分数、报告范围和问题排序沿用当前 Core。问题的工作台优化入口、完整关联 Trace、影响度及归因图仍差数据和交互，留在 M17 的问题明细验收。
- 双版 Chrome 用同一份报表核对筛选、优先问题、非空桶差值、无覆盖和低／空样本；新版中英文另验 390 像素、请求失败后刷新恢复、关联诊断、折叠状态与趋势执行表回归。真实 PostgreSQL、ClickHouse 与双实例 REST 验证安全降级、评分分级、错误事件数及同一归档下钻目标。43953 更新到生产构建 `_Wktw8mgKyDAHejgJoKwD`，43954 沿用原预览数据。浏览器实测真实报表、过程卡和登录回跳。60 项生产路由一致，生产构建、接口类型检查和 562 项单测通过，1 项跳过。

### 2026-12-04 · 质量监控问题汇总与诊断下钻

- M17 对照固定 master 的 `ProblemSummaryPanel.tsx` 与 `quality-monitoring/problem-summary.ts`。迁回[问题汇总](../../../apps/web/src/components/modules/evaluation/QualityProblemSummary.tsx)的错误与评测计数、影响度条、累计频次百分比、归因、严重度、关联 Trace 数、错误节点分布与诊断按钮。主列表展示按影响度排序的前八项，关联数使用不同执行的总数。点击关联入口沿用原版行为，直接打开一条代表执行的诊断。
- 质量 Core 按已归档 Span 的节点、错误码和对象聚类，累计值在截断问题列表前使用全部问题频次计算。同一 Trace 内多次错误分别计入频次，关联 Trace 去重。报表继续使用现有 REST 和账号范围。「诊断 Top 簇」走现有 Agent Debug REST，失败可复用幂等键重试。沿用已有证据判定。原版 Skill 拖累榜、影响问题关联到可优化 Skill、已保存诊断的根因分布及覆盖、低分维度问题还需对应能力，按 M17 保留。
- 双版 Chrome 用同一问题集核对列表、关联次数、累计值、节点分布和发起诊断。新版中英文另验 390 像素及失败重试。隔离 PostgreSQL、ClickHouse 与双实例 REST 实际上报同码的两个工具，重复三次的错误跨两个 Trace 单独聚类，另一工具保持独立。真实从首项关联执行提交诊断，另一实例读回原执行的三个错误 Span。43953 更新为 `2NFSjONp6pNOraJU9UUiR`，43954 沿用预览数据。当前浏览器实测问题报表、首屏回归和登录回跳。60 条路由一致，生产构建和接口类型检查通过，562 项单测通过，1 项跳过。

### 2026-12-04 · 质量监控趋势与过程分析

- M17 对照固定 master 的 `src/components/quality/QualityTrendChart.tsx` 与 `ProcessPanel.tsx`。恢复[趋势](../../../apps/web/src/components/modules/evaluation/QualityTrendChart.tsx)的三组图例、85 分参考线、Trace 数量柱和时段悬浮信息。按 master 实际渲染，时延 P95 显示在悬浮详情内。恢复[过程分析](../../../apps/web/src/components/modules/evaluation/QualityProcessPanel.tsx)的覆盖率、优先级、条件说明、缺值原因和评分条。
- 滚动时间窗保留首段时间覆盖，钻取按报表起止时间裁切。真实零值和缺失值采用各自表示。双版 Chrome 使用同一份报表核对图例和过程指标。新版中英文另验图例折叠后保留、异常和低样本提示、零值与缺失的展示、空桶和时段筛选及 390 像素布局。
- 生产构建、REST/Core 类型检查和 563 项单测通过，1 项 Qoder 打包用例跳过。隔离系统测试运行期间 Docker Desktop 因本机磁盘耗尽退出，43954 返回存储未就绪。真实报表和部署后登录复验待存储恢复。

### 2026-12-04 · 诊断模块的相关执行记录

- M29–M30 对照 `3aedcc9ad` 的 `AgentDebugCard.tsx:630–664`，在[诊断模块卡](https://gitcode.com/openeuler/agent-insight/blob/c3f8b424a45cc808e67284647147f72ab3e1ca66/apps/web/src/components/diagnosis/AgentDebugReportContent.tsx)复用「相关执行记录」的折叠结构，引入已归档步骤的 Agent 输出、输入上下文、环境返回和节点定位。优先使用步骤与 Span 同时匹配。同一步出现多个候选且没有唯一关联时，仍可在报告的全量「步骤记录」中查看原文。
- 双版 Chrome 用同一条工具记录核对默认折叠、输入输出和环境返回。新版另验中英文、390 像素及点击定位同一节点。实存 OpenCode 诊断归档回放确认 3 个模块的 13 条步骤均匹配原 Span。生产构建、接口类型检查和 564 项单测通过，1 项 Qoder 打包测试跳过。存储仍未就绪，43953 的真实数据复验待恢复。
- 运行中逐模块过程继续跟踪 M29–M30。master 的诊断运行器从实际工具回执和模块产物收集进度。当前 Trace 诊断只调用一次模型并在响应后生成报告，缺少可独立观察的模块产物。诊断作业已有租约检查下的进度写入，现有服务返回的事件也已有 `module` 字段。待评审方案应明确以原版诊断运行器提供真实过程，或在诊断 Core 中拆出能独立检验的阶段。两种路径均以同一任务在切换实例、取消或失败后可读回已记录事件为验收条件。诊断到工作台优化计划的契约继续沿用上节记录。

### 2026-12-04 · 诊断模块过程状态

- M29–M30 迁回固定 master 的 `DiagnosisModuleStatus.tsx` 状态图标及文本。新版[模块卡](https://gitcode.com/openeuler/agent-insight/blob/c3f8b424a45cc808e67284647147f72ab3e1ca66/apps/web/src/components/diagnosis/AgentDebugReportContent.tsx)使用实际返回的事件和报告，分别展示检查中、已有阶段内容、证据已返回、阶段完成、中断、状态不可读以及已有结果。运行中超过 60 秒无新记录时，使用浏览器时间更新等待状态。此前收到的过程和证据仍可展开。
- 双版 Chrome 用同一组带模块的响应核对检查、等待、仅到达证据、阶段完成、总任务中断及归档结果。新版另验中英文和暂时读失败时保留旧证据。生产构建、REST/Core 类型检查和 565 项单测通过，1 项 Qoder 打包用例跳过。重新核对页面文件，54 个业务页面位于 `apps/web/src/app/(main)` 的五个业务路由组内，登录与根入口独立。原生 Trace 诊断实时产生模块事件及 43953 的真实数据复验仍待完成。

### 2026-12-04 · 工作台优化计划的归并与执行

- M23–M24 对照 `3aedcc9ad` 的 `OptimizationConversation.tsx:379–412,880–906`，[Skill 优化会话](../../../apps/web/src/components/modules/optimization/SkillOptimizationSessions.tsx)等现有计划完成归并，再按该计划执行。正在归并的计划直接等待其结果。对话中沿用原版归并卡，显示可执行项、冲突、待办及对应文件。旧版的源问题总数没有出现在当前计划响应里，卡片显示真实优化点总数。
- 新版中英文 Chrome 用受控 REST 复现计划处于归并中时提前报错，修正后验证只提交一次计划、一次对话及一次草稿保存。已有归并会复用，空计划和已失败计划不会发起优化对话。定向输入使用原有路径。另验 390 像素。生产构建、接口类型检查和 565 项单测通过，1 项 Qoder 打包用例跳过。诊断报告到优化计划的自动关联及真实优化过程仍在 M30 跟踪。

### 2026-12-04 · 停止当前优化请求

- M23–M24 对照 `3aedcc9ad` 的 `OptimizationConversation.tsx:426–445,772–779`，[优化会话](../../../apps/web/src/components/modules/optimization/SkillOptimizationSessions.tsx)等待计划及模型期间显示「停止优化」，输入框支持继续编辑。停止后保留诉求，刷新会话后可重新提交。模型请求返回草稿并开始保存时，等待该写入完成。
- [优化 REST](../../../apps/server/src/controllers/optimization/skill-optimization.ts)沿用原有请求和调用上下文，把连接断开的取消信号传到模型及存储。Core 丢弃取消后返回的模型正文，避免追加迟到回复。当前停止绑定到发起请求的连接。master 的持久化任务取消支持在重新连接会话时停止，仍待与执行过程一同对齐。
- 真实 Chrome 从隔离 Next 构建发起请求，经 Next 转发到仓库的 REST 控制器，用受控模型行为复现等待。停止后上游实际收到取消，历史为空，输入保留。第二次提交成功，浏览器保存一份草稿。Core 回归验证模型忽略取消后迟到返回仍无历史写入。生产构建、接口类型检查和 567 项单测通过，1 项 Qoder 打包用例跳过。

### 2026-12-04 · 从工作台对话打开优化草稿报告

- M23–M24 对照 `3aedcc9ad` 的 `OptimizationConversation.tsx:862`、`SkillWorkbenchShell.tsx:595–609` 和 `OptimizationRecordsPanel.tsx:218–248`。普通优化的[草稿历史](../../../apps/web/src/components/modules/optimization/SkillOptimizationSessions.tsx)恢复「查看优化报告」，右栏打开选中的[草稿报告](../../../apps/web/src/components/modules/optimization/workbench/WorkbenchDraftReport.tsx)。共享候选报告的 Monaco 文件对比组件。通过现有 Skill 版本 REST 读取基线，并和该会话的已保存草稿对照。关闭报告后焦点回到原按钮，窄屏打开时优先显示报告。
- 生产候选的中英文 Chrome 用同一组两份草稿验证准确落点、原基线、增删改、切换草稿不残留旧文件、390 像素可读和关闭回焦。隔离的 Skill 多实例系统测试验证通过真实 REST 保存和跨实例读取会话、将工作台草稿同步成候选并读取原基线。生产构建、REST/Core 类型检查和 567 项单测通过，1 项跳过。
- 重启 Docker Desktop 并恢复原预览的 PostgreSQL、ClickHouse 容器及数据卷。43954 改用两容器重新分配的本地端口，43953 更新为 `FeNrsa0KAJrMRpbcqYQdm`。真实预览复验账户登录回跳、原有 OpenCode 诊断归档的 3 个模块和 13 条步骤、质量监控实际时段筛选和归档下钻。质量报表系统测试在隔离的 PostgreSQL、ClickHouse 和双 REST 实例通过。常用预览账号的已有工作台会话未发现普通优化草稿，草稿右栏使用同源受控样本验收。

### 2026-12-04 · 工作台候选的下载与外部验证

- M23 对照 `3aedcc9ad` 的 `SkillWorkbenchShell.tsx:728–744` 和 `OptimizationConversation.tsx:864–877`。[候选报告](../../../apps/web/src/components/modules/optimization/SkillCandidateRecords.tsx)恢复下载已发布版本的 ZIP，并在登记验证通过或失败前确认 Skill 及版本。下载复用 Skill 管理的版本归档接口。
- Chrome 连接隔离 PostgreSQL、ClickHouse 及实际 REST，发布候选 v3 后下载 ZIP，解压核对 `SKILL.md` 与候选完全一致。取消登记后仍为待验证。确认失败和通过均可读回，验证通过后另行激活，取消激活时 v2 继续生效。生产构建、类型检查及 567 项单测通过，1 项跳过。43953 更新为 `RqileB-MSMBwfLJTt5rmV`，60 条路由一致，预览登录复验通过。
- 当前普通候选和静态修复候选的 Core 发布检查都要求已有复测通过记录。master 可在前置质量通过后直接发布成待外部验证版本。发布前检查的差异还需按设计确认，工作台普通优化草稿的「采纳」仍走独立会话的现有激活语义。

### 2026-12-04 · 模型注册的 API Key 和请求头状态

- M36–M37 对照 `3aedcc9ad` 的 `ModelConfigManager.tsx:746–763`，模型卡恢复 API Key 掩码和独立的自定义请求头数量。以[现有 registry REST](../../../apps/server/rest-interfaces/foundation/model-config/model-config.openapi.json)提供是否保存 API Key 和请求头条数。Key 使用不含原始字符的固定掩码。请求头数量来自账号已有密文，读取失败时省略数量。普通设置视图与现有配置写入和认证发送规则沿用原契约。
- 隔离 Chrome 与真实 PostgreSQL、ClickHouse 和 REST 验证无鉴权、Key 加请求头和仅请求头三种配置。刷新读回真实数量，模型注册响应没有 Key 和请求头名称或值。模型夹具验证原有 401 重试、默认模型实际用于评测、无鉴权请求不携带额外凭据。生产构建、接口类型检查及 568 项单测通过，1 项跳过。43953 更新为 `ESHf-Qe2Sj8usnOV_ObLO`，保留 60 条路由并复验账户登录。真实第三方模型连接及旧版独立协议选项继续按 M36–M37 跟踪。


### 2026-12-04 · 诊断与 Skill 工作台四项复验

- M29–M30 在固定 master 和生产预览 `ESHf-Qe2Sj8usnOV_ObLO` 用同一任务响应复验「Skills 步骤核验」独立提交、建议及默认折叠的步骤。预览另从历史 OpenCode 归档读到 3 个模块、13 条步骤并定位 Span。诊断内的执行信息仍在页头和链路树。两版的可靠性处置及回执可从 Trace 恢复节点查看，新版「执行证据」还提供整次执行的会话和可靠性入口。流程对齐在 Skill 用例分析，新版精确匹配归一化名称并在双实例间读回，尚缺原版的 Skill 归因和优化点写入。
- 两实例实测在模型尚未返回时只读到等待及运行状态，无模块事件。Chrome 分别从 Trace 诊断和实验用例生成经过验证的执行版本候选，另一实例读回。实验候选在浏览器启动 OpenCode v2.0.32 复测，基线 0 分、候选 100 分，模型使用固定测试响应。master 先去工作台审阅计划，运行中查看工具、修改和自验证。新版进入候选详情，过程交接仍按 M30 跟踪。
- 同源生成消息在两版均位于输入框上方。新版在 1440、800、390 像素下保存的生成和优化消息也位于输入框上方，历史区可独立滚动。新版对话顶部多出返回工作台和同步生成文件。管理中心抽屉、独立详情和相关模块未见退役评测总览入口，带具体 Skill 版本的静态评测、轨迹和灰度深链可继续使用。


### 2026-12-04 · 工作台会话标题与工作版本

- M23 对照固定 master 的 `SkillWorkbenchShell.tsx:1059–1066,1292–1298`，在 [Skill Workbench](../../../apps/web/src/components/modules/optimization/workbench/SkillWorkbench.tsx) 恢复左栏会话卡。已绑定时显示 Skill 名称和工作版本，未绑定时保留会话名称并显示「版本 —」，列表为空时显示原版的新建会话提示。中英文继续使用现有会话 REST。
- Chrome 在修改前复现已发布 v3 会话显示会话名、阶段、来源和时间。固定 master 与生产候选覆盖已发布版本、v0 草稿和未绑定。生产候选另验空列表，并在 1440、800、390 像素复验生成和优化消息的排列与输入区。43953 更新为 `6PQ9CqCLtm8D0ghTLNa0U`，Chrome 从预览真实会话复验已绑定工作版本与未绑定会话。60 项生产路由一致，构建和接口类型检查通过。全量单测 568 项通过、1 项 Qoder 打包用例跳过。


### 2026-12-04 · 工作台资产选择与版本失败重试

- M23 对照固定 master 的 `SkillManagementPicker.tsx:69–125,149–277` 和 `SkillWorkbenchShell.tsx:522–566,1442–1501`。恢复[资产弹窗](../../../apps/web/src/components/modules/optimization/workbench/WorkbenchAssetPicker.tsx)的即时分类和来源筛选，名称和描述继续提交搜索，变更筛选从第一页开始。确认版本时等待真实文件读取或绑定成功，失败保留弹窗、版本和筛选，并在弹窗内提示原因。右栏页签只在资产就绪后可操作，选中线贴回栏底。沿用现有 REST。
- 双版 Chrome 复现分类、来源和失败后保留选择，原新版在两个断言上均失败。生产候选复验翻页、筛选回第一页、空结果、相同筛选重试、独立浏览和绑定失败后重试。打开独立资产并返回时，原会话版本及历史保持一致。另验 1440、800、390 像素的工作台消息和输入区。43953 更新为 `sEUWM2KVXJQ_P_YoMZuAX`。在真实预览选择另一个 Skill 的版本，读取对应的原始文件内容，返回后从 REST 确认原会话绑定。60 项生产路由一致，构建、接口类型检查和 568 项单测通过，1 项 Qoder 打包用例跳过。


### 2026-12-04 · 模型注册编辑的 Key 与请求头

- M36 对照固定 master 的 `ModelConfigManager.tsx:1320–1380,1411–1466`，在[编辑表单](../../../apps/web/src/components/modules/platform/RegisteredModelEditor.tsx)恢复 Key 区域掩码和保存说明。使用现有注册摘要显示已保存的请求头数量。两个清除操作分别对应当前连接已有的配置。切换供应商、地址或协议时使用新连接的输入。掩码只用于展示，实际值由现有 REST 在服务端处理。请求头名称及值不在注册摘要中，当前逐行输入提交时按组替换。
- 固定 master 的 `model-connection.ts:31–39`、`model-client.ts:130–155` 确认未指定协议时使用 OpenAI Compatible。Chrome 核对了 master 的旧选项。重构版 REST 要求保存显式协议，表单沿用两个协议选项。隔离 PostgreSQL、ClickHouse 和真实 REST 连本机模型夹具，Chrome 验证保留旧 Key 和请求头、独立清除 Key、独立清除请求头、编辑后的状态读回，以及 OpenAI 和 Anthropic 请求的路径、鉴权头与切换后的空凭据。未接入第三方供应商做连通性验证。
- 43953 更新至 `yP1d7Y6vSJ4flhhwR2wOC`。Chrome 读取当前预览的实际模型摘要并核对编辑表单，账户登录跳转正常。60 项生产路由一致，构建、接口类型检查和 568 项单测通过，1 项 Qoder 打包用例跳过。


### 2026-12-04 · Skill 管理中心分页与运行记录

- M28 对照 `3aedcc9ad` 的 `SkillCatalogV2.tsx:2651–2847`，在[管理中心抽屉](../../../apps/web/src/components/modules/optimization/library/SkillLibrary.tsx)恢复当前与全部版本说明、分段按钮、四项统计和状态徽标。沿用 Skill 运行 REST 的 50 条游标分页，当前样本不足全部时显示已加载数量和总数。状态及 Agent 仍按已加载记录筛选。目录顶部的激活筛选仍需七日调用、引用 Agent 和本地上传的合并口径。
- 生产 Chrome 复现切换来源后使用旧分页游标。目录、运行记录与独立详情的分页结果现绑定到各自的请求。验新查询未返回、旧分页迟到、同批重复、已加载总数、筛选、复制 Trace ID、证据跳转及 390 像素表格内滚。固定 master 覆盖运行范围、版本切换和失败筛选。隔离 PostgreSQL、ClickHouse 及 REST 实际入库两个版本的 OTLP，浏览器分别读到成功及失败记录。43953 更新为 `m5Q-LuEApX_SdYL_WhRV6`，用已有真实 Skill 复验两种范围。生产构建及接口类型检查通过，60 项生产路由一致，568 项单测通过、1 项 Qoder 打包用例跳过。


### 2026-12-04 · 诊断对话发送、回复和历史读回

- M29 对照 `3aedcc9ad` 的 `fault/page.tsx:730–767,1154–1199`，在[诊断对话](https://gitcode.com/openeuler/agent-insight/blob/c3f8b424a45cc808e67284647147f72ab3e1ca66/apps/web/src/components/diagnosis/DiagnosisConversationForm.tsx)恢复提交后立即显示问题与可点击的 Trace 引用、等待首段时的思考状态，以及回复到达时的 Markdown 和 Trace 节点链接。已保存消息与在途消息复用气泡。后端确认后保留本轮显示，直到对应历史读回。失败时保留原输入和引用以便重试。
- 受控 Chrome 用分别延迟的首段、结束事件及历史读回复现原候选的引用缺失并验证修复。浏览器核对输入清空、问题和回复各显示一次、节点定位、历史读回前仍可见和失败后恢复草稿。隔离 PostgreSQL、ClickHouse 和双实例 REST 用实际 OpenCode 与本机模型夹具验证会话消息、Span 引用、同键重放及跨实例读取。当前原生诊断对话会先得到模型结果再发送回复，真实模块进度和优化过程仍在 M29–M30 跟踪。
- 43953 更新为 `JrpARg5HQBN3e3H8YvBSS`，Chrome 复验现有三模块、13 步的归档和历史链接。生产构建与接口类型检查通过，60 项生产路由一致，568 项单测通过、1 项 Qoder 打包用例跳过。

### 2026-12-04 · 诊断过程和 Skill 入口复核

- 固定 master 与 43953 使用同一响应核对 Skills 步骤核验的独立提交、默认折叠及展开。实际预览的诊断归档可读回 3 个模块、13 条步骤，并定位原 Trace 节点。「执行会话」和「可靠性事件」两项在 Trace 的「执行证据」内读取。诊断页沿用页头与链路树。轨迹用例的流程对齐可匹配已记录的 Skill 步骤并跨实例读回，旧版归因和优化点写入仍缺。
- 将当前 Trace 诊断的模型响应保持在进行中时，两套 REST 实例均只显示等待、运行，未返回模块事件。Chrome 在同一隔离环境从 Trace 诊断生成实际执行 Skill v1 的候选并跨实例读回。另一组实验 Case 生成 Skill v2 候选，经实际 OpenCode 复测读回基线 0 分、候选 100 分。模型使用本机夹具。master 生成计划后在工作台审阅并执行，新版进入候选详情。诊断逐模块过程、计划交接及工作台的工具调用、文件改动、自验证仍按 M29–M30 跟踪。
- 两版用同一生成会话样本验证历史消息在输入框上方。新版优化会话在 1440、800、390 像素下保持顺序并独立滚动。43953 中英文复核管理、生成、优化及调试入口无旧评测总览链接。裸地址回到工作台，已批准下线的地址返回 404，指定 Skill 的专项评测深链可达。

### 2026-12-04 · 工作台优化对话的发送和读回

- M23–M24 对照 `3aedcc9ad` 的 `OptimizationConversation.tsx:454–466,610–630`。[工作台优化对话](../../../apps/web/src/components/modules/optimization/SkillOptimizationSessions.tsx)提交时将定向诉求移入消息区，并保留本轮回复直到服务端历史读回。停止或模型失败时可取回原诉求，输入框中新写的内容会保留。历史读取暂时失败时可以重试读取，不重复提交优化。
- 原 43953 构建用独立延迟的模型、保存和历史响应复现了本轮回复短暂消失。中英文 Chrome 验证回复连续可读、历史里已有相同回复时仍能正确归并、本轮历史读取 503 后重试、失败恢复和停止保留新草稿。隔离双 REST 实例复验实际 OpenCode、本机模型夹具和优化消息持久化。生产构建与类型检查通过，60 项路由一致，568 项单测通过、1 项打包用例跳过。43953 更新为 `QCytPrsxqMxFYRNuTSXJ_`。诊断到优化计划的交接与工具、自验证过程仍见 M29–M30。

### 2026-12-04 · 工作台实验模板与版本记录

- M23 对照 `3aedcc9ad` 的 `ExperimentPanel.tsx:141–215` 与 `SameConfigExperimentAction.tsx`。[工作台实验](../../../apps/web/src/components/modules/optimization/workbench/WorkbenchExperiments.tsx)恢复触发分析、用例分析和 A/B 测试的卡片操作，以及实验记录的模板、用例数、版本范围和空态。复制、配置复用、删除继续使用已有 REST。同配置实验启动和错误在对应行显示，重试复用同一请求键。复用配置打开预填向导。
- 上一构建用同一浏览器样本复现了缺少操作文案、版本范围及同配置失败定位。中英文生产候选复验同一行的进行中和 503 后重试、其他行可操作、报告仍在工作台右栏、编辑配置不发送启动请求，以及切换到没有实验的 v4。隔离 PostgreSQL、ClickHouse 和双实例用实际 OpenCode 与本机模型夹具验证了工作台用例、监听及 A/B。43953 更新为 `PRtoRcajXJtWoCcBCWHxO`，实读现有资产版本实验并回到原会话。60 项生产路由一致，生产构建、接口类型检查及 568 项单测通过，1 项打包用例跳过。

### 2026-12-04 · 诊断运行中的 Trace 检查证据

- M29–M30 对照 `3aedcc9ad` 的 `progress-observer.ts:65–92` 中「静态证据已获取」的阶段。[诊断 Core](../../../packages/core/diagnosis/application/native-agent-debug.ts)先用冻结的 Trace 输入执行现有步骤检查，再调用现有模型。进度记录使用已检查的步骤和已有错误标记，并按实际模块归组。报告复用该批检查。沿用诊断作业状态、租约、现有 JSON 结果和 REST 进度字段，失败、取消和归档都保留已写入的检查。此阶段是已记录的 Trace 证据，旧工具事件、逐模块模型分析和诊断到优化计划的交接继续跟踪。
- [系统测试](../../../test/ST/diagnosis/agent-debug-native.test.mjs)在模型响应挂起时从两个真实 REST 实例读回同一批模块事件，覆盖报告完成、模型失败以及跨实例取消。修复前两实例只有等待、运行状态。Chrome 在隔离 PostgreSQL、ClickHouse 和双实例环境读取运行中的模块证据，刷新后仍可见。模型随后返回报告，支持从证据定位 Span 并打开对应 Skill 版本候选。隔离流程使用实际 OpenCode 与本机模型夹具。接口类型检查及 568 项单测通过，1 项打包用例跳过。43954 预览 API 更新，43953 浏览器复验已保存的三模块、13 步及旧归档回链。

### 2026-12-04 · 流程对齐的用例读回与失败反馈

- N06.1 对照 `3aedcc9ad` 的 `skill-eval/page.tsx:1357–1389,4281–4305`，恢复自动对齐结束后的结果刷新和按执行记录的失败提示。[轨迹评测](../../../apps/web/src/components/modules/evaluation/TrajectoryEvaluation.tsx)按执行编号提交现有对齐 REST，只刷新已打开且对应本次成功执行的详情，错误显示在失败行下方。同页切换批次期间，已开始的对齐继续运行。手动对齐成功后清除该行的失败提示。当前模型方法和 Skill 归因范围见 N06.1 待验项。
- 旧构建用延迟响应复现已打开的父执行详情未更新、子执行错误在表格外。生产候选用中英文 Chrome 验证父级成功读回、子级失败、切回原批次不重复提交及手动恢复，未展开的详情不发起额外读取。隔离 PostgreSQL、ClickHouse 和双实例环境评分已录制的 OpenCode 父子 Trace，验证不同执行编号的对齐和持久读回。模型使用本机夹具。生产构建、接口类型检查及 568 项单测通过，1 项打包用例跳过。60 项路由一致。43953 更新为 `fx6CUbiJaU0mEbVlEjY3d`，浏览器复验登录和轨迹批次空态。


### 2026-12-04 · Trace 行操作的轨迹评测回链

- M03.3 对照固定 master 的 `drill-trace-eval.ts` 及 `trace/page.tsx:2342`。[Trace 列表](../../../apps/web/src/components/modules/observation/TraceSearch.tsx)查询本行对应的轨迹实验用例，验证执行和 Trace 的归属后打开用例。无法匹配时打开原主执行或子执行的 Trace。新轨迹评分保存解析后的执行编号。历史任务号仍可用于可确认的回链，追加同一旧用例仍去重。
- 旧构建在同一 Chrome 样本打开了其他 Trace 的用例。生产构建中英文均通过同执行结果、无关结果、共用任务号的子执行及历史主执行的浏览器检查。双实例 PostgreSQL、ClickHouse 用真实索引及归档验证精确查询、旧结果读回和追加去重。构建、接口类型检查及 568 项单测通过，1 项打包用例跳过，60 条生产路由一致。预览 43953 和 API 43954 已更新。A02 的普通实验用例回链仍需对应接口。
- 同一预览复验两版 Skills 步骤核验、工作台历史消息位置及退役入口。隔离生产 Chrome 从 Trace 诊断打开已核验的 Skill v1 候选，在另一实例读取。模型挂起时两实例读到相同的已归档 Trace 步骤检查。真实 OpenCode A/B 使用本机模型夹具。旧版的实时诊断模块分析及优化工具过程仍见 M29–M30。


### 2026-12-04 · Skill 工作台历史会话切换

- M23 对照固定 master 的 `SkillWorkbenchShell.tsx:1129–1146,1256–1290`。在[工作台历史会话](../../../apps/web/src/components/modules/optimization/workbench/SkillWorkbench.tsx)读取目标成功后才切换 URL 和关闭面板。读取失败时保留原会话和历史列表，点击同一记录可重试。新选择或关闭历史取消待处理的读取。沿用已读取的会话渲染目标。
- 双版 Chrome 使用同一个 503 样本复现并验证历史切换。候选中英文复验失败重试、快速选择、Escape、浏览器前进后退和成功切换只读一次。预览 43953 更新为 `agMqAIMRDXhAx-mDNPzqn`。Chrome 从历史面板切换两条现有会话并回到原会话，也验证了 `/skills` 入口。生产构建和接口类型检查通过，568 项单测通过，1 项打包用例跳过，60 项路由一致。


### 2026-12-04 · 优化报告的来源诊断与复测证据

- M23、M30 对照固定 master 的 `OptimizationRecordsPanel.tsx:326–351`。[新版候选报告](../../../apps/web/src/components/modules/optimization/SkillCandidateRecords.tsx)恢复来源诊断链接及已完成复测的基线和候选分数。[现有候选查询](../../../apps/server/rest-interfaces/optimization/skill-candidates.openapi.json)从同一工作区、当前用户的候选记录读回来源和复测结果。发布时保留异步复测结果，旧记录可从已关联的任务读取。切换基线版本时只读对应版本的候选。
- 双版同源 Chrome 样本验证诊断链接与 0 → 100 分，原新版缺少两项。生产候选中英文复验刷新、切换版本及返回。隔离 PostgreSQL、ClickHouse 和双 REST 实例验证同步复测、异步复测后发布、旧记录兼容及真实 OpenCode。Chrome 从真实 Trace 诊断生成固定 v1 候选，再回到同一诊断。43953 更新为 `W68F5-YHD6Osm03-cAW3U`，43954 更新并复验旧诊断归档。预览账号下没有已有候选，候选及复测验收使用隔离数据。生产构建、接口类型检查及 568 项单测通过，1 项打包用例跳过，60 项生产路由一致。


### 2026-12-04 · 实验用例的原答案与 Trace 输出

- M11、M23 对照固定 master 的 `ExperimentCaseDetail.tsx:719–772` 与 `ExperimentReferenceOverride.tsx`。[用例详情](../../../apps/web/src/components/modules/evaluation/ExperimentCaseDetail.tsx)在预期输出被覆盖时恢复默认折叠的原答案，链接固定的评测集修订和原用例。工作台的监听及追加记录通过现有用例接口读回原评测集用例编号。Trace 链接保留评分时选定的输出 Span。原版的导入答案来源需要独立的答案来源记录，当前只在已有目录来源时链接到对应的固定用例。
- 双版同源 Chrome 验证原答案、实际采用的答案和对应版本链接。中英文候选覆盖普通用例、工作台用例及参考答案相同的用例。隔离 PostgreSQL、ClickHouse 和双实例验证普通覆盖、监听与追加、选中 Span 及固定评测集读回，工作台另用实际 OpenCode 验证 A/B 和生成。43953 更新为 `hSKI_enwJaVFAgcc52SDn`，43954 更新并复验旧诊断档案。Chrome 在预览打开已评分用例，保留报告分页并定位真实 Trace 的输出 Span。构建和接口类型检查通过，568 项单测通过，1 项打包用例跳过，60 条路由一致。


### 2026-12-04 · 实验得分的百分制显示

- M10–M11、M23 对照固定 master 的 `detail-agg.ts`、`ExperimentCaseDetail.tsx:337,831–837`。[实验前端](../../../apps/web/src/lib/modules/evaluation/experiment-score.ts)按评估器实际量程将机器分换算为百分制。用例卡、类目均分、报告用例、模型和 Skill 对比、诊断选择及人工表单使用同一口径。0 分计入，未评分项排除，人工分优先。REST 保留原始分数和量程。
- 同源 Chrome 样本中，原版用 72 和人工 80 得到 76，新版原构建把 0.72 和 80 混合得 40.4。修复后，中英文用例与报告都为 76，人工修正输入默认填 72。跨实例普通实验复验评论、人工改分、撤销、重评及诊断快照。43953 更新为 `oaH4QRBjVQxCxd7D2Z-Fy`，用实际保存的用例验证分数卡。构建、接口类型检查及 569 项单测通过，1 项打包用例跳过，60 项路由一致。
- 工作台原生人工改分、Case 和评分评论仍待评审。当前反馈表的外键指向普通实验表，工作台原生实验有独立记录和标识。恢复前需明确已有反馈的迁移、各范围评论的归属，以及重评完成后撤销旧人工修正的事务边界。


### 2026-12-04 · 实验报告用例页码和定位

- M10、M11、M23 对照固定 master 的 `use-experiment-case-pagination.ts` 和 `case-navigation.ts`。[用例查询](../../../apps/server/rest-interfaces/evaluation/experiment-management.openapi.json)按原版规则返回指定页，或定位到包含所选用例的页。报告保存页码和每页条数，刷新及从详情返回保持分页。越过尾页时回到有效尾页，用例已删除时提示。既有游标链接继续可读。
- 双版 Chrome 用同一批 22 条用例检查第 2 页。新版旧构建误读第一页。生产候选中英文复验翻页、刷新、用例直达和回跳、指定用例定位、缺失用例、尾页及游标链接。隔离 PostgreSQL、ClickHouse 和双实例验证普通实验 22 条用例、删除尾页、原生工作台监听用例分页和轨迹实验，工作台另用实际 OpenCode 复验 A/B 和生成。43953 更新到 `ChPxBnglohB2mwfPLXSt2`，并从现有真实报告复验尾页和用例返回。43954 更新并复验旧诊断归档。生产构建、接口类型检查及 570 项单测通过，1 项打包用例跳过，60 项路由一致。

### 2026-12-04 · 工作台静态评估和实验用例高亮

- M23 对照固定 master 的 `StaticEvaluationPanel.tsx:73–155`。[工作台静态评估](../../../apps/web/src/components/modules/optimization/workbench/WorkbenchStaticQuality.tsx)恢复原版状态文案、单个评估按钮、阻断项修复提示和四项编号检查。读取失败时显示重试。异步运行等待下一次读取时保留当前结果和检查。该次验收只覆盖结构、安全百分制及证据折叠。
- M10–M11 对照 `ExperimentDetail.tsx:448–459,724–726`。[实验报告](../../../apps/web/src/components/modules/evaluation/ExperimentReportAnalytics.tsx)定位用例时只滚动一次并高亮 2.5 秒，自动刷新保留阅读位置。失效用例保留一条提示。双版 Chrome 复现新版反复滚动、永久高亮，并验证修复后的中英文、自动刷新和缺失用例。上一批的数字页码、旧游标和回跳同批复验。
- Chrome 在隔离 PostgreSQL、ClickHouse 环境实际扫描正式版本和上传草稿，覆盖未运行、等待、阻断、通过、证据及真实修复回读，修复模型使用本机夹具。双实例系统测试核对复测、发布和权限，修正了旧测试替换已失效项目名导致没有真正访问外部项目的问题。生产构建及类型检查通过，570 项单测通过，1 项打包用例跳过，60 条路由一致。43953 已更新为 `rUBS1C7iLpPNffXFxpzkD`，Chrome 用已有实验确认从用例返回后正确定位且高亮消失。

### 2026-12-04 · 诊断至优化报告的定位

- M29–M30、M27 对照固定 master 的 `DiagnosisOptimizationCard.tsx:134–167` 和 `OptimizationRecordsPanel.tsx:218–243`。原版提交后打开对应工作台会话。现有[诊断草案入口](../../../apps/web/src/components/modules/diagnosis/DiagnosisOptimizationDraft.tsx)生成指定执行版本的候选后，[优化页面](../../../apps/web/src/components/modules/optimization/SkillCandidateRecords.tsx)等待真实记录读回，再滚动并聚焦链接指向的报告。链接无对应记录时给出提示，后续刷新保留阅读位置。提交与重试继续使用现有 REST。同一份发现和约束重试时复用提交编号，普通 HTTP 域名下可正常生成该编号。
- Chrome 复现了异步载入后未定位，以及非安全上下文无法提交。生产候选中英文验证宽屏和 390 像素定位、链接更换、失效引用、读取重试及 HTTP 失败重试。隔离 PostgreSQL、ClickHouse 和双实例真实 REST 从 Trace 诊断生成固定 v1 候选，浏览器定位后回到同一来源。另用实际 OpenCode v2.0.32 验证两侧调试执行，模型使用本机夹具。43953 更新为 `PVvePUKC5cG3_bbpZblNh`，实测账号登录、旧报告入口、3 个归档模块、13 步及节点定位。生产构建、类型检查及 570 项单测通过，1 项打包用例跳过，60 条生产路由一致。
- master 的计划审阅及实际工具、文件变动和自验证事件仍见 M29–M30。候选报告直达覆盖当前生成、浏览与回链流程。

### 2026-12-04 · 工作台优化计划的续读

- M23、M27 对照 master 的 `OptimizationConversation.tsx:379–411,703–706`。[优化计划面板](../../../apps/web/src/components/modules/optimization/SkillOptimizationSessions.tsx)在读取期间保留已显示的计划。归并中的计划遇到临时错误继续读回。首次读取失败可以重试，读取未确认时暂停归并、编辑和执行按钮。权限错误清除之前读到的计划并停查。
- Chrome 用中英文受控响应复现了计划消失及一次失败后停止更新，复验慢响应、503 后继续、首次失败后手动读取、403 停查，以及正常归并只提交一次计划、对话和草稿保存。隔离 PostgreSQL、ClickHouse 和双实例验证实际计划保存、读回、修改及候选复测。复测使用 OpenCode v2.0.32 和本机模型夹具。43953 更新为 `wiSXggoavQGljSiqR0Y6E`，从现有工作台会话实际打开已保存的计划。60 项生产路由一致，生产构建和类型检查通过，570 项单测通过，1 项打包用例跳过。

### M29–M30 · 诊断到工作台计划及过程

master 的 `diagnosis/service.ts:160–190` 在同一事务写入诊断优化会话、可审阅计划和工作台会话。前端 `OptimizationConversation.tsx:703–706` 展示发现证据与修改建议，等待用户确认。`OptimizationConversation.tsx:511–603` 再用工具回执和自验证事件更新对话。新版的 `proposeFromDiagnosis` 校验执行版本和发现后直接生成候选。普通 `createPlan` 的数据来源是当前版本的静态检查。恢复此入口需要把诊断发现交给工作台计划，并在人工确认后启动可续读的优化任务。

1. 工作台会话创建可接受诊断来源、执行版本摘要、所选发现和约束。诊断读取校验查阅权限，优化 Core 核验发现及历史 Skill 摘要。平台在同一事务保存工作台会话和关联计划。相同调用者、诊断、版本、发现和约束跨实例复用同一会话。
2. 点击确认后，平台在保存计划引用的同一事务登记任务并发送唤醒通知。现有作业租约限制领取与写回，后台低频扫描负责接管和补漏。OpenCode 在隔离副本中读取 Skill，只能修改审核计划中的文件。对话读回实际工具回执、文件变更和草案自验证事件。成功时在同一事务写入草案并结束任务，工作台右栏展示差异。
3. 优化完成后可从工作台保存与来源诊断及实验关联的待复测候选。诊断报告可重新打开已保存的计划与候选。复用现有 REST 路径及 JSON 字段保存，当前库可读取原有会话。

已验证在双实例并发导入及确认时复用会话和作业，第二实例可在模型结束前读取工具回执，停止后可重试。隔离预览从订单状态用例诊断在浏览器创建计划，验证确认前展示固定文件、运行中读回真实 OpenCode 读写回执、右栏差异、自验证和刷新回跳。由保存的 Copilot 草案复测获得 0 → 100 分，测试使用固定响应模型。生产构建、类型检查和 578 项单测通过，1 项跳过。
诊断计划原先误用了通用计划项编辑表单。对照 master 的 `OptimizationConversation.tsx:703–706`，诊断卡恢复为审阅发现、证据、目标文件和约束后确认。优化消息使用 Skill Copilot 标识，实际工具回执可展开。原报告顶部增加历史入口，会话列表显示更新时间并区分空态和读取失败。端口 65271 的浏览器验收覆盖同一报告的两条已保存会话、候选复测结果、待确认状态以及中英文工具和结果。
同源订单样本继续对照 master 的 `OptimizationConversation.tsx:784–816` 和 `OptimizationRecordsPanel.tsx:213–349`。恢复左栏四步进度及结果卡，步骤由确认证据、文件回执、自验证和最终报告的保存状态驱动。右栏同屏展示当前版本的所有可读优化记录及选中报告，按会话及文件差异把已保存的候选和草稿匹配为一条。复用现有候选操作和 Monaco 差异切换。65271 浏览器用 OpenCode 观察执行中、四步完成、保存同轮候选和刷新，已有两条历史之间可以切换，点击左栏可以重新定位本轮。质量步骤展示真实静态检查，行为复测保留在各候选结果，现有 REST 缺少统一的候选时间戳。


继续对照 `optimization-adapter.ts:209–269`、`OptimizationConversation.tsx:706,862–877` 和 `OptimizationRecordsPanel.tsx:213–272`。第三步完成静态检查后，沿用来源实验保存的用例、运行时和评估器进行行为复测。静态检查未通过或没有来源实验时显示跳过原因。候选与报告关联一同保存，右栏读回候选入库时间。确认计划和发布待验证用原版的实底主按钮，报告和手动复测用描边按钮。发布仍在候选通过复测后可用。

在 65271 从同一订单诊断报告创建计划并确认。真实 OpenCode 读写 `SKILL.md`，用本机固定响应模型重跑基线和候选。浏览器观察到第三步复测中和 0 → 100 分，验证右栏时间、发布确认弹窗、刷新后的唯一候选以及两条记录的内联和并排差异切换。隔离双实例用例验证没有来源实验时跳过、同轮自动归档、跨实例时间一致、重复确认和同步不重复建候选，以及停止后重试。
### 2026-12-04 · Skill 管理中心运行记录的首批范围

- M28 对照固定 master 的 `SkillCatalogV2.tsx:2673–2718` 和 `api/skills/[id]/runs/route.ts`。[运行记录](../../../apps/web/src/components/modules/optimization/library/SkillLibrary.tsx)打开抽屉后一次读取所选版本最近 200 条调用，与原版首批范围一致。状态、Agent 和统计使用已读记录。运行证据在展开行时渲染，超过首批可按现有游标继续读取。[现有 REST](../../../apps/server/rest-interfaces/optimization/skill-library.openapi.json)默认返回 50 条，接受最多 200 条。目录的激活筛选和七日全量汇总仍见 M28。
- 双版 Chrome 用同一批 202 条样本复现新版首批漏掉第 55 条失败记录和关联 Agent。中英文候选验证状态、Agent、两个版本范围、分页、390 像素及证据展开。隔离 PostgreSQL、ClickHouse 实际索引 202 条 OTLP 调用，双实例读回默认页、200 条首批和游标，201 的请求上限明确报错。Chrome 从真实 REST 读取两版本全部调用、失败行及 Trace 回链。43954 更新并读回归档诊断。43953 更新为 `FoGPgLMv-Z4zsrOX1A56K`，从预览已有 Skill 复验两种范围。生产构建和类型检查通过，60 条生产路由一致，570 项单测通过，1 项打包用例跳过。

### A03 · Trace 过滤候选及执行次数

- 对照固定 master 的 `TraceFilterSidebar.tsx:118–175` 与 `data-service.ts:1522–1558`，[左侧过滤器](../../../apps/web/src/components/modules/observation/TraceFilterBar.tsx)恢复 Skill 和子 Agent 类型的计数、多选和即时筛选，沿用原版候选行和计数样式。[现有观测数据 REST](../../../apps/server/rest-interfaces/observation/fault-history.openapi.json)按可见范围从 Trace 摘要聚合。Skill 按命中的执行计数，同次执行重复归档的 Skill 只计一次。子 Agent 类型只统计子执行，框架、Agent、模型和来源使用主执行。
- 受控 Chrome 复现候选行样式偏差，复验立即多选、含逗号的值、刷新恢复、子类型按需加载及失败重试，并在 390 像素验证英文模型候选。隔离 PostgreSQL、ClickHouse 用 OTLP 入库两个主执行和一个子执行，两个 REST 实例均返回同样的计数。覆盖同次执行重复 Skill、分页大小独立、搜索条件及主子范围。预览账号从现有 29 条索引执行复核摘要聚合，并读回既有诊断归档和 Skill 运行。全量单测 571 项通过、1 项打包用例跳过，Core/REST 类型检查和生产构建通过。完整观测系统测试首次尝试在 API 启动阶段超时，本批原生验证使用独立数据库的专项用例。 43953 更新至 `llm9-0dP1rTwpGZW3Kfjk`。60 条生产路由一致。Chrome 在新构建通过账户登录，使用真实模型候选计数并应用筛选。

### M29–M30 · 诊断发现的补充证据

- 对照固定 master 的 `AgentDebugCard.tsx:1005–1044` 与 `AgentDebugSupplementalEvidence.tsx:21–97`，[诊断报告](https://gitcode.com/openeuler/agent-insight/blob/c3f8b424a45cc808e67284647147f72ab3e1ca66/apps/web/src/components/diagnosis/AgentDebugReportContent.tsx)沿用原版证据区的分块和顺序。展开一次即可看到补充结论、诊断事实、故障机制、故障链、补充建议及证据节点。已记录 Span 的节点可以定位现有 Trace 树或从独立归档打开 Trace。缺少定位的节点保留报告中的标签。接口及存储沿用现有契约。
- 固定 master 与新版 Chrome 以同源样本覆盖中文、英文、默认折叠、编号、证据描述、未知节点和 390 像素视口。隔离库用真实 PostgreSQL、ClickHouse 和两套 REST 跑归档诊断并读回已保存的补充事实和 Span 标识。生产候选使用该原生报告核验渲染。全量单测 571 项通过、1 项打包用例跳过，Core/REST 类型检查、无持久构建缓存的生产构建通过，60 条生产路由一致。 43953 更新到 `9p9jqOXyXap3wg7exf9OA`，复验了账户登录、真实 Trace 筛选及已有归档。原版关联模块证据网格依赖每条发现的模块证据引用。当前报告未返回该关系，仍由报告的模块卡展示已归档证据。

### M28 · Skill 版本卡的七天调用

- 对照固定 master 的 `SkillCatalogV2.tsx:2113–2123`，[版本卡](../../../apps/web/src/components/modules/optimization/library/SkillCatalogVersionComparison.tsx)恢复每个版本有调用时的七天次数。概览、版本列表和对比读取同一批已有的版本统计，切换页签和进入对比复用已读数据。版本集合变化后更新统计。统计暂时失败时，重新进入概览或版本页即可重试。版本作者仍缺同口径数据。
- 双版 Chrome 用同源样本复现新版版本行缺少调用次数，复验有值、零值、同页切换、对比方向和临时失败重试。隔离 PostgreSQL、ClickHouse 入库三个带明确版本的 OTLP 执行，两套 REST 均按版本读回 1 次和 2 次。571 项单测通过，1 项打包用例跳过。Core/REST 类型检查、生产构建通过，60 条生产路由一致。43953 更新至 `a1qmvA6hqGkK2riM0Es2t`，Chrome 从现有 Skill 进入版本页并读回版本行。

### M23 · 工作快照变化后的质量门禁

- 对照固定 master 的 `SkillWorkbenchShell.tsx:830–864,930–937` 和 `SkillDetailWorkspace.tsx:64–74,121–143`。[工作台](../../../apps/web/src/components/modules/optimization/workbench/SkillWorkbench.tsx)按实际草稿文件变化更新评估区。文件内容变化后重新读当前门禁并使上次读取失效。内容相同的会话刷新沿用结果，保留正在进行的静态评估。[右栏状态按钮](../../../apps/web/src/components/modules/optimization/workbench/WorkbenchStaticQuality.tsx)恢复状态颜色、图标、待加载、文件变更和高风险问题数。发布条件继续由现有 Core 按当前快照校验。
- Chrome 用同一个 v0 快照复现文件已更新但旧门禁仍允许发布。中英文候选覆盖文件顺序变化、内容变化、新结果延迟及旧结果到期，中文候选从评估页实际触发新快照复评，验证通过后才重新可发布。隔离 PostgreSQL、ClickHouse 和两套 REST 验证同一工作版本的文件替换、报告变为待评估及新内容通过，双实例读回一致。生产构建和类型检查通过，60 条生产路由一致，571 项单测通过、1 项打包用例跳过。43953 更新到 `mSiw6S_ua-yk9QKujJIVE`，Chrome 读回实际会话的 `SKILL.md`，与 REST 一致。

### M36–M37 · 模型注册的保存确认与取消

- 对照固定 master 的 `ModelConfigManager.tsx:243–334,437–442`。[编辑表单](../../../apps/web/src/components/modules/platform/RegisteredModelEditor.tsx)区分连接失败、明确拒绝和保存结果无法确认。保存响应丢失时保留输入并提示查看列表。「返回列表」读取成功后展示当前配置，读取失败仍可检查或取消返回。取消连接测试后可立即重试，旧请求无法替换新请求的结果。沿用现有模型设置 REST。
- 同源 Chrome 复现保存已提交后把丢失的响应当作普通网络错误。中英文生产候选验证读回失败后重试、明确拒绝后的正常重试入口、取消连接测试后立即重试和旧响应迟到。隔离 PostgreSQL、ClickHouse 及两实例使用本机模型夹具，主动丢弃已提交的保存响应，从另一实例核对只存在一条新模型。生产构建及接口类型检查通过，571 项单测通过、1 项打包用例跳过，60 条生产路由一致。43953 更新到 `xgTHFL3-H1Ln4OgI5pCTx`，Chrome 读回预览已有模型并打开编辑表单，凭据仍以配置状态展示。

### M29 · 重新诊断的提交及报告切换

- 对照固定 master 的 `AgentDebugCard.tsx:290–309,450–454`。[执行诊断](https://gitcode.com/openeuler/agent-insight/blob/c3f8b424a45cc808e67284647147f72ab3e1ca66/apps/web/src/components/diagnosis/AgentDebugPanel.tsx)在重新提交后切换到本次任务，暂时隐藏上次报告、进度和优化入口。收到新任务后显示该任务的进度，完成后才从本次发现进入优化。Skills 步骤核验沿用独立提交。
- 组件验证复现了旧报告在新请求等待时残留。隔离浏览器用受控响应验证提交、独立 Skills 核验、本次模块进度及最终报告。572 项单测通过，1 项打包用例跳过，Web 及 Core/REST 类型检查通过。43953 的 REST 暂不可用，本次浏览器验证使用当前源码，尚待生产预览复验。

## 执行安排

验收单位为用户能看到和操作的子界面。先从固定 master 的路由定位实际渲染组件。能直接复用的 JSX、样式和交互沿用原版，只适配新版接口及其必要的状态边界。确需改写页面代码时，记录具体依赖或契约差异。每项记录固定 master 与新版渲染组件、使用同源样本操作的证据，以及仍有差异时的原因与确认结果。先处理已定位的诊断分析、Skill 工作台、Skill 管理中心和模型注册，再按页面盘点逐模块推进。既定下线范围沿用用户确认项。

当前按四个互不重叠的前端范围恢复。模型注册检查新增、编辑、请求头、协议超时、默认和健康面板。Skill 管理中心检查卡片动作及列表返回。Skill 工作台检查右栏资产与各页签的入口和内容。诊断检查报告所在的执行工作区、证据树和历史会话。以对照用例复现后改源码。同批迁移完成后，统一部署生产构建并验证正常路径和关键边界。现有 REST 无法提供的数据或状态在对应项补记，涉及新接口或数据结构时按评审流程推进。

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
| 观测集成 | `node --import tsx --test test/ST/observation/observation-multi-instance.test.mjs test/ST/observation/observation-indexed-no-mock.test.mjs` | 真写入及读回、主子 Trace、跨实例、筛选/权限。浏览器仍需核对用户看到的页面。 |
| 实验和评测集 | `node --import tsx --test test/ST/evaluation/experiment-multi-instance.test.mjs test/ST/evaluation/ordinary-experiment-watch.test.mjs test/ST/evaluation/dataset-multi-instance.test.mjs` | 真实 Trace 评分、监听和数据集版本。给实验测试配置 `EXPERIMENT_TEST_OPENCODE_BINARY` 并检查被跳过项，再记录真实 OpenCode 执行。Benchmark 用单独的 [benchmark-native](../../../test/ST/evaluation/benchmark-native.test.mjs)，实际部署额外核对设备和镜像。 |
| 诊断、Skill 和账号 | [诊断](../../../test/ST/diagnosis/agent-debug-native.test.mjs)、[故障](../../../test/ST/foundation/fault-injection/fault-lifecycle-native.test.mjs)、[Skill 目录](../../../test/ST/optimization/skill-catalog-multi-instance.test.mjs)、[工作台](../../../test/ST/optimization/workbench-repair-native.test.mjs)、[本地账号](../../../test/ST/project-auth/platform-local-accounts.test.mjs)、[外部登录](../../../test/ST/project-auth/platform-external-identity.test.mjs) | 按对应模块选择真实用例，记录角色、请求目标和可回读的结果。 |

### 每项结果记录

| 编号 | 双版版本和环境 | 样本/角色/入口 | 原版元素与操作结果 | 新版元素与操作结果 | 新 REST/Controller/Core 方法 | 状态/原因 | 证据/复核人/日期 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| M02.2 | 待填写 | 同一个主 Agent，设定明确的时间边界 | 待填写 | 待填写 | 待填写 | 待双版 | 待填写 |

## 新 REST 契约索引

| 标记 | 契约 |
| --- | --- |
| O1–O2 | [Trace 导入/详情/导出][O1]、[观测查询、任务统计和仪表盘](../../../apps/server/rest-interfaces/observation/observation-records.openapi.json)、[Agent 和看板分项][O2]。M03 当前列表请求使用 `GET /v1/projects/{projectId}/observation/observation-data`，控制器同时接收 `/observation/data`。M02 使用 `GET /v1/projects/{projectId}/observation/agents`。 |
| O3–O5 | [标签][O3]、[执行标签](../../../apps/server/rest-interfaces/observation/execution-tags.openapi.json)、[协作][O4]、[遥测接收][O5]。版本分析用 [观测对比接口][E5]。 |
| E1–E4 | [普通实验、数据集、评估器][E1]、[实验管理](../../../apps/server/rest-interfaces/evaluation/experiment-management.openapi.json)、[Benchmark][E2]、[数据集生成][E3]、[自定义评估器][E4]。 |
| E5–E6 | [质量与版本分析][E5]、[评测配置](../../../apps/server/rest-interfaces/evaluation/evaluation-config.openapi.json)、[旧评测记录](../../../apps/server/rest-interfaces/evaluation/evaluation-record.openapi.json)、[重评](../../../apps/server/rest-interfaces/evaluation/evaluation-requests.openapi.json)、[Agent 评测版本][E6]。 |
| E7–E8 | [专项评测][E7]、[轨迹与轨迹实验][E8]、[批评测](../../../apps/server/rest-interfaces/evaluation/evaluation-batches.openapi.json)、[工作台评测](../../../apps/server/rest-interfaces/evaluation/workbench-evaluation.openapi.json)。 |
| D1–D3 | [诊断运行][D1]、[用例诊断](../../../apps/server/rest-interfaces/diagnosis/experiment-case-diagnosis.openapi.json)、[故障记录][D2]、[故障注入](../../../apps/server/rest-interfaces/foundation/fault-injection/fault-injection.openapi.json)、[会话对话][D3]、[Trace 诊断](../../../apps/server/rest-interfaces/diagnosis/execution-trace-diagnosis.openapi.json)。 |
| S1–S5 | [Skill 库][S1]、[库写入](../../../apps/server/rest-interfaces/optimization/skill-library-writes.openapi.json)、[工作台][S2]、[Skill 工作流][S3]、[生成附件][S4]、[优化会话][S5]、[候选](../../../apps/server/rest-interfaces/optimization/skill-candidates.openapi.json)。 |
| P1–P6 | [登录][P1]、[账号][P2]、[引导][P3]、[模型配置][P4]、[客户端安装][P5]、[设备](../../../apps/server/rest-interfaces/foundation/device-management/platform-clients.openapi.json)、[用量][P6]。 |

[O1]: ../../../apps/server/rest-interfaces/observation/observation.openapi.json
[O2]: ../../../apps/server/rest-interfaces/observation/agent-overview.openapi.json
[O3]: ../../../apps/server/rest-interfaces/observation/trace-tags.openapi.json
[O4]: ../../../apps/server/rest-interfaces/observation/collaborations.openapi.json
[O5]: ../../../apps/server/rest-interfaces/observation/observation-ingestion.openapi.json
[E1]: ../../../apps/server/rest-interfaces/evaluation/evaluation.openapi.json
[E2]: ../../../apps/server/rest-interfaces/evaluation/benchmark.openapi.json
[E3]: ../../../apps/server/rest-interfaces/evaluation/dataset-generation.openapi.json
[E4]: ../../../apps/server/rest-interfaces/evaluation/custom-evaluators.openapi.json
[E5]: ../../../apps/server/rest-interfaces/evaluation/evaluation-insights.openapi.json
[E6]: ../../../apps/server/rest-interfaces/evaluation/agent-evaluation-versions.openapi.json
[E7]: ../../../apps/server/rest-interfaces/evaluation/specialized-evaluation.openapi.json
[E8]: ../../../apps/server/rest-interfaces/evaluation/trajectory-evaluation.openapi.json
[D1]: ../../../apps/server/rest-interfaces/diagnosis/diagnosis.openapi.json
[D2]: ../../../apps/server/rest-interfaces/observation/fault-history.openapi.json
[D3]: ../../../apps/server/rest-interfaces/diagnosis/diagnosis-conversation.openapi.json
[S1]: ../../../apps/server/rest-interfaces/optimization/skill-library.openapi.json
[S2]: ../../../apps/server/rest-interfaces/optimization/skill-workbench.openapi.json
[S3]: ../../../apps/server/rest-interfaces/optimization/skill-workflows.openapi.json
[S4]: ../../../apps/server/rest-interfaces/optimization/skill-generator-assets.openapi.json
[S5]: ../../../apps/server/rest-interfaces/optimization/skill-optimization-session.openapi.json
[P1]: ../../../apps/server/rest-interfaces/project-auth/login.openapi.json
[P2]: ../../../apps/server/rest-interfaces/project-auth/account-settings.openapi.json
[P3]: ../../../apps/server/rest-interfaces/foundation/quickstart/quickstart-guide.openapi.json
[P4]: ../../../apps/server/rest-interfaces/foundation/model-config/model-config.openapi.json
[P5]: ../../../apps/server/rest-interfaces/foundation/device-management/client-install.openapi.json
[P6]: ../../../apps/server/rest-interfaces/foundation/usage/usage-admin.openapi.json

### M26 · Skill 优化目录的搜索范围

- 对照固定 master 的 `src/app/(main)/skill-opt/page.tsx:44–97,157–180`。[优化目录](../../../apps/web/src/components/modules/optimization/SkillOptimization.tsx)沿用原版三栏和选择逻辑。通过现有优化目录 REST 搜索名称和描述，显示当前账号可见的匹配总数，按当前关键词分页。搜索过程中保留原 Skill、版本和文件预览。分页复用管理中心已有的游标读取。
- 隔离浏览器用同一份受控目录响应复现首批之外的结果漏搜，验证命中后续页中的 Skill、总数和历史版本预览保留。游标组件验证查询切换、迟到响应、分页失败后同游标重试和去重。572 项单测通过，1 项打包用例跳过，Web 及 Core/REST 类型检查通过。真实预览尚待复验。

### M23 · 工作台生成完成后的对话续读

- 对照固定 master 的 `GenerationConversation.tsx:330–341,428–460`。[工作台生成对话](../../../apps/web/src/components/modules/optimization/SkillGenerator.tsx)在生成完成时立即读取会话历史，右栏文件仍沿现有同步入口获取。临时读失败或响应尚缺本轮回复时保留已有对话和本轮诉求，提供单独的历史重试。确认新回复后由已保存的消息替换临时记录。使用消息 ID 区分重复诉求。已明确无权的历史不继续显示。
- 中英文浏览器使用相同的会话和流响应验证。修复前保持文件同步请求时不读取历史。组件回归另复现读回 503 后对话消失。修复后覆盖同步仍进行却读取历史、503、旧快照、重复诉求、最终读回和整个流程只提交一次生成。Web 和 Core/REST 类型检查及 572 项单测通过，1 项打包用例跳过。真实预览尚待复验。

### N06.1 · 用例分析重试的状态与流程对齐

- 对照固定 master 的 `skill-eval/page.tsx:4266–4295,1336–1389`。[轨迹评测执行区](../../../apps/web/src/components/modules/evaluation/TrajectoryEvaluation.tsx)点击重试后立即将对应行及执行计数切为进行中，收起上次失败并暂停该行的重试和删除。提交被拒绝时恢复原记录及操作。继续使用现有评测 REST，将结果版本变化作为本次读回的依据。指定 Skill 的流程对齐等待本次评测进入终态。
- 浏览器使用受控响应复现旧实现提交期间仍显示失败。新版验证慢提交、批次计数、旧快照、新评分和一次真实页面对齐请求，另用中文验证提交拒绝。572 项单测通过，1 项打包用例跳过，Web 和 Core/REST 类型检查通过。生产预览及真实模型评测尚待复验。
- 预览依赖恢复后，复用原 PostgreSQL、ClickHouse 容器及原预览数据库。43954 验证账号登录、诊断归档摘要和 Skill 运行数据。43953 更新到生产构建 `1fZRlfe-jzpsguqgsqz99`，构建路由清单 60 项一致。通过新前端读回已有诊断、Skill 搜索、工作台会话及 `SKILL.md`，浏览器读取到 25 条符合筛选的预览 Trace，包含 OpenCode。用例重试本轮以受控响应验证。

### N06.1、M29–M30 · 真实运行和候选复测

- 以隔离 PostgreSQL、ClickHouse 和两套 REST 运行 `experiment-multi-instance.test.mjs`，19 项通过。用例先返回失败，再用同一个请求键在两实例提交重试，读回结果分 0、轨迹分 67。实际 OpenCode v2.1.4 通过设备 WebSocket 接收完整任务，父 Agent 触发子 Agent 读取本地文件，同一 Trace 归档父子 Span。重复投递只确认已保存结果，未再次调用模型或工具。套件复验断线补发、两实例重启恢复和灰度对比。
- `agent-debug-native.test.mjs` 验证模型响应暂缓时，两实例可读到相同的已记录 Trace 检查进度，归档保持相同报告和 Span 证据。检验了完成、取消和失败后证据保留，以及独立 Skills 步骤核验的总结及建议。
- [Skill 跨实例系统测试](../../../test/ST/optimization/skill-catalog-multi-instance.test.mjs)补齐同一条路径的断言。诊断关联实际执行的 Skill v2，选择一项发现，生成的同一个候选随后在实际 OpenCode 中与基线分别执行同一固定用例。跨实例读取基线 0 分、候选 100 分及原诊断编号。模型使用本机固定响应。当前候选流程已验证，旧版工作台的计划审阅和工具过程仍见 M29–M30 的待评审方案。43953 和 43954 在系统测试后保持可访问。

### M27、M30 · 优化报告的复测状态

- 对照固定 master 的 `SkillWorkbenchShell.tsx:622–637` 和 `OptimizationRecordsPanel.tsx:240–246`，恢复点击后的复测提示及结果更新。候选的同步复测按租约、异步复测按任务状态投影为现有 REST 的「复测中」。报告打开时自动读回活跃候选，临时失败后继续读取，完成、失去访问权限或收起报告即停止。发布版本元数据单独读取。沿用现有复测入口及持久化结构。[优化报告](../../../apps/web/src/components/modules/optimization/SkillCandidateRecords.tsx)
- 在双实例系统测试中暂缓同一诊断候选的实际 OpenCode 模型响应。修复前两实例均读到「待复测」，修复后均读到「复测中」，完成后读回基线 0 分、候选 100 分。中英文浏览器受控响应覆盖自动刷新、新分数、503 恢复、权限撤销和收起后停止读取。572 项单测通过，1 项打包用例跳过。Web 和 Core/REST 类型检查及生产构建通过。43953 更新至 `pE66eqK8fVHM5Kf2Gv25Z`，60 条路由一致，账号登录、已有诊断归档、Skill 和工作台数据均从预览读回。[跨实例系统测试](../../../test/ST/optimization/skill-catalog-multi-instance.test.mjs)

### M29–M30 · 诊断模块的新进展提示

- 对照固定 master 的 `AgentDebugCard.tsx:552–630`、`agent-debug-presentation.ts:58–82` 与 `DiagnosisModuleStatus.tsx:36–60`。迁回新模块事件短暂高亮、可折叠卡及保留本次展开状态。模块按首条事件的到达顺序展示。同次诊断的短快照保留已有过程，只接受当前任务的事件。临时失败仍可查看已收到的过程，读取被拒绝后清除。不依赖新的 REST 事件或字段。[诊断模块与报告](https://gitcode.com/openeuler/agent-insight/blob/c3f8b424a45cc808e67284647147f72ab3e1ca66/apps/web/src/components/diagnosis/AgentDebugReportContent.tsx)
- 受控中文浏览器复现缺少高亮、错收另一任务的进展及权限失败后继续显示事件。中英文验证模块到达与短暂高亮、非当前快照、503 保留和 403 清除。575 项单测通过，1 项打包用例跳过，Web 和 Core/REST 类型检查通过。生产构建 `o0grBw8sRRFSazS_BDn_v` 已部署至 43953，60 项路由一致。账号登录及已有私有诊断归档用所属账号通过 HTTP 读回，浏览器使用另一账号访问同一归档返回不可见。实时外部运行器的模块产物与优化计划交接仍见 M29–M30。

### N06.1 · 流程语义对齐与归因证据

- 对照固定 master 的 `flow-parse-prompt.ts`、`flow-parser.ts:1237–1514` 与 `alignment-attribution.ts:220–335`。复用原版的 Skill 流程提取与语义匹配提示词，以及匹配、部分匹配和过渡步骤的分数口径。用现有工作区模型和当次执行记录的 Skill 版本，从已归档 Span 生成可核验的步骤映射。响应沿用现有 `analyze-match` 的 `match` 和 `attribution`，在诊断 Core 现有记录上保存。未配置模型时沿用标题比对。当前实际步骤来自已索引的 Span，子 Skill 委派分段、图形细节与将归因写入优化点仍待对齐。[流程对齐实现](../../../packages/core/diagnosis/application/workflow-alignment.ts)
- 隔离 PostgreSQL、ClickHouse 及双实例用本机固定模型响应复现只按标题比对，随后验证不同名称的步骤绑定到实际 Span、可选步骤不计缺失、覆盖率按实际映射计算为 0.25、外部故障和 Skill 改进分类。模型引用陌生执行编号时拒绝并保留上一份对齐，归因输出无效时仍读回本次已完成的对齐。套件也运行实际 OpenCode 基线及候选。中文浏览器提交复验局部 Trace 与归因不可用提示，英文浏览器读取校验错误提示。575 项单测通过，1 项打包用例跳过。43954 通过既有诊断归档和 Skill 数据复验，43953 更新至 `u5XoXkY_L0DhChiCeTVAc`，生产路由清单 60 项一致。[双实例系统测试](../../../test/ST/diagnosis/agent-debug-native.test.mjs)

### N06.1 · 父子执行的委派与独立对齐

- 对照固定 master 的 `flow-parser.ts:1111–1193,1237–1411,1526–1667`。按新版归档的 Span 父子链和观测执行编号分组，将一个已发生的委派交给主流程匹配。时间重叠的主流程步骤仍由主流程评估。子 Agent 内部步骤及嵌套委派保留各自证据和 Skill 引用。覆盖率按主流程的一次委派计数，避免随子 Agent 内部 Span 数增长而改变。这和 master 把子步骤展开计数的覆盖率口径有差异。单独打开子执行时使用该子 Agent 的已记录版本，或父调用中唯一带版本的 Skill 引用。[委派投影](../../../packages/core/diagnosis/application/workflow-delegation.ts)
- 隔离 PostgreSQL、ClickHouse 使用含嵌套子 Agent 和并行主步骤的 OTLP 归档。修复前无法按主流程委派记录读回，修复后双实例读到同一份映射。主流程 0.75 分，改进建议仅对应主 Agent 的并行动作。子执行按 v1 独立对齐，保留更深层委派。模型使用本机固定响应。系统套件也执行真实 OpenCode 的基线和候选。委派这组断言使用受控 OTLP 归档。沿用现有 REST 的对齐结果，普通读取和标题比对也保留对应边界。图形细节、直接加载后缺少树证据的 Skill 区间，以及写回优化点继续跟踪。[双实例系统测试](../../../test/ST/diagnosis/agent-debug-native.test.mjs)
- 575 项单测通过，1 项打包用例跳过，Core/REST 类型检查通过。43954 更新后以原账号读回已有诊断归档和 Skill 运行；43953 继续使用构建 `u5XoXkY_L0DhChiCeTVAc` 的用例对齐结果页。

### M28 · 预期执行链路的解析和重新解析

- 对照固定 master 的 `SkillCatalogV2.tsx:1461–1494`、`parse-flow/route.ts:30–72` 和 `flow-parser.ts:240–560`。保留原版的折叠入口和 React Flow 图形。复用原版提示词与静态图生成逻辑，用现有配置模型解析所选 `SKILL.md`，保存步骤、条件分支、可选步骤和循环。点击重新解析会实际请求模型。解析期间可读取旧结果，成功保存前核对版本摘要和前次读取状态。未配置模型时仍使用编号步骤。诊断的期望流程复用提取器，诊断与目录各自保存结果。[Skill 流程提取](../../../packages/core/optimization/application/skill-model-flow.ts)
- 双实例复现无编号说明无法解析，修复后验证正文提取、已归档流程、并发重新解析、迟到响应、非法分支引用和原结果保留。Skill 目录系统测试覆盖未配置模型的编号步骤和实际 OpenCode 候选复测。浏览器核对默认折叠入口和受控流程的三个图节点及缩放控件。抽屉提交受浏览器控制超时影响，按真实 REST 系统测试验收提交和保存。575 项单测通过，1 项打包用例跳过。Core/REST 类型检查和生产构建通过，43953 更新至 `RnvDwD1owahxujEbk5ZLM`，43954 同步更新并读回原有数据。[双实例系统测试](../../../test/ST/diagnosis/agent-debug-native.test.mjs)

### M23–M24、M30 · 草稿的文件保留和结构检查

- 对照固定 master 的 `skill-opt-bridge.ts:348–418` 和 `OptimizationConversation.tsx:739–740`。模型省略原有文件时，[优化 Core](../../../packages/core/optimization/application/skill-draft-verification.ts)补回原始内容并检查候选目录，核对文件引用及高风险静态发现。工作台在本轮回复下显示还原和结构检查结果，跨实例刷新后可读。诊断生成的候选在优化报告显示同样的检查结果。行为复测记录在报告的现有复测区域。
- [双实例系统测试](../../../test/ST/optimization/skill-catalog-multi-instance.test.mjs)先复现遗漏引用文件从草稿消失。修复后确认参考文件内容保留、缺失引用正确提示、会话及候选读回，实跑 OpenCode 基线和候选复测得分 0 和 100，模型使用本机固定响应。中英文浏览器用受控响应复验本轮回复、保存后不重复显示、历史位于输入框上方和诊断候选报告。575 项单测通过，1 项打包用例跳过，Web 和 Core/REST 类型检查通过。43953 更新至 `LhZ9fpBeN-t5_g0e0Xuka`，60 项生产路由一致。账号登录后从 43953 读回既有诊断归档及 Skill 数据，并检查旧通用评测地址回到工作台、轨迹和灰度深链仍可达。master 的计划审阅和 OpenCode 优化过程中逐条回执继续跟踪 M29–M30。

### N06.1 · 用例详情的失败提示与无 Trace 状态

- 固定 master 的 `ExecutionRecordsTable.tsx:324–343` 从评测行打开实验 Case 详情，`ExperimentCaseDetail.tsx:739–751` 在输入和输出之前显示失败原因，版式来自 `BenchmarkFailureNotice.tsx:54–75`。[新版 Case 详情](../../../apps/web/src/components/modules/evaluation/ExperimentCaseDetail.tsx)沿用提示位置、错误色和结构。轨迹评测从现有 Case REST 读已保存的原因、错误码和编号。普通实验复用报告中的作业故障编号，说明来源为实验。当用例当前从运行中变为失败时，继续读回该故障编号。未生成 Trace 的失败用例仍可读，须核实已纳入实验且与固定评测集条目一致。
- [双实例系统测试](../../../test/ST/evaluation/experiment-multi-instance.test.mjs)先复现已保存原因在 Case REST 消失，修复后验证两实例读回相同诊断、重试成功后清除失败，并实际运行 OpenCode 的正常、失败、取消及恢复。19 项通过。用例读取单测先复现缺 Trace 时误判为未纳入实验，中英文浏览器用受控 REST 复验失败提示在证据之前、无 Trace、从运行变失败、已完成及未纳入实验。576 项单测通过，1 项打包用例跳过，Web/Core 类型检查和生产构建通过。43953 更新至 `20mF81bG5-2amkMl8K1IB`，60 项生产路由一致，原账号读回既有诊断、Skill 和已完成实验用例。失败样本来自隔离系统测试及浏览器夹具。
- 复核流程对齐对应关系。固定 master 的 `skill-eval/page.tsx:1357–1389` 在后台完成对齐，`4331–4393` 展示汇总分，单条评测结果从行内进入实验 Case。新版的手动「流程对齐分析」区和 Mermaid 源码展示仍是界面差异。这里没有对应的 master 图形子界面。归因写入优化点、诊断后的计划审阅与优化工具回执继续按 N06.1、M29–M30 跟踪。

### M30 · 诊断报告的阶段时间和权限状态

- 对照固定 master 的 `DiagnosisRunPanel.tsx:30–81`、`AgentDebugCard.tsx:480–551` 和 `safe-uuid.ts`，在 [Case 诊断报告](../../../apps/web/src/components/modules/diagnosis/DiagnosisRunView.tsx)复用「诊断任务概况」。等待时间按已保存的任务入队时间计算，最近真实进展来自后台各阶段的状态更新时间，最近成功读取状态由浏览器单独记录。后台仅为实际执行的阶段记录时间。旧报告缺少时刻时仍可读原状态。
- 轮询短暂失败时保留本轮已收到的阶段证据。报告读取返回 401、403 或 404 时清除页面中的报告和输入快照，另一任务的响应也不会覆盖当前报告。迁入 master 的 HTTP 兼容 UUID，用于重新诊断、诊断与独立 Skills 核验的提交。重试复用原提交编号。
- 用例任务单测先复现阶段记录无时间。[双实例 Benchmark 系统测试](../../../test/ST/evaluation/benchmark-native.test.mjs)使用已注册设备和本地评分夹具，验证后台报告的入队时间、各阶段持久化时间及跨实例一致。中英文浏览器用受控响应复验等待时间、真实进展、最近读取、模拟普通 HTTP 缺少 `crypto.randomUUID` 时重试键复用、503 保留与 403 清除。577 项单测通过，1 项打包用例跳过，Web/Core 类型与生产构建通过。
- 宿主磁盘耗尽引发 Docker 停机。恢复本地运行中的预览数据卷后，按已有部署记录核对 PostgreSQL 和 ClickHouse 的数据库及 Docker 实际端口，43954 通过既有归档及 Skill 运行读回。43953 更新至 `sqtouYYq-GyXjZcuav2tI`，60 项生产路由一致，账号登录和已有数据读回通过。实际模型维度的中间产物、诊断到计划交接和 OpenCode 优化回执继续按 M29–M30 跟踪。

### M29–M30 · 模块进展的证据回链与归档前的分析

- 对照固定 master 的 `progress-observer.ts:48–92` 和 `DiagnosisProgressFeed.tsx:31–68`。[模块进展](../../../apps/web/src/components/modules/diagnosis/DiagnosisProgressFeed.tsx)复用来源分类、近期条目与「查看较早内容」，通过现有 Trace 定位入口链接归档 Span。静态检查先写入实际受检步骤。模型响应校验通过后，引用对应 Span 的发现按模块加入同一批进展，并在归档前保存。任务续跑可用已保存的报告草案完成归档，无需重发模型请求。[诊断 Core](../../../packages/core/diagnosis/application/native-agent-debug.ts)
- 单测先复现归档前查不到模型进展，验证归档启动前即可读取真正的模型发现及锚点、租约中断后从草案继续。双实例系统测试使用固定模型响应，从两套 REST 读相同静态证据引用，复验已校验的分析、失败及取消。同套件还实际运行 OpenCode 调试工作台。中文和英文受控浏览器分别验证 Trace 定位、原链接、多次更新及早期条目。578 项单测通过，1 项打包用例跳过，Core/REST 类型、Web 类型和生产构建通过。
- 系统测试期间 Docker 因宿主磁盘耗尽再次停止。恢复现有 PostgreSQL、ClickHouse 容器及预览后端连接，原预览数据库保留。43953 更新至 `40tNC2zPaPF1lLGNTZZIq`，路由清单 60 项一致。部署后使用 `http://localhost:43953` 通过账号登录并读回原 Trace 和诊断归档。当前预览的已配置账号登录源为 `localhost`。逐工具回执和工作台计划交接仍见 M29–M30。

### M29–M30 · 诊断报告底部的 Skill 执行版本

- 对照固定 master 的 `DiagnosisOptimizationCard.tsx:14–53,98–167`，从执行快照恢复 Skill 与版本的展示。没有可选诊断发现时仍能查看已核对的历史文件。历史版本的名称、版本号、修订号、摘要和文件内容核对一致后，才可按同一版本的诊断发现生成候选。多版本同名时选择具体执行的版本及其对应证据。沿用现有候选 REST。
- 受控浏览器复现未关联发现时隐藏执行版本、错误版本使用同一摘要仍被认为有效。中英文复验历史文件、缺失摘要与错误版本提示、多版本区分及提交所选执行版本。Web 和 Core/REST 类型检查通过，578 项单测通过，1 项打包用例跳过。双实例 Skill 系统测试用实际 OpenCode 和本机固定模型响应验证诊断候选及复测。首次并发验证未在时限内启动测试服务，生产构建完成后重新运行通过。
- 43953 更新至 `owEHxfYRIHPva5eOvJe_U`，60 项生产路由一致。账号登录后，通过预览读回既有 Trace、诊断归档和工作台会话。诊断进入工作台审阅计划及确认后运行的过程仍见 M29–M30 的待评审方案。

### M29–M30 · 重开诊断报告后查看已保存的优化草案

- 订单示例的同一诊断已有两条候选。重开报告时浏览器只有生成入口，候选编号原先只在生成后的当前页面状态中保存。Skill Copilot 的工作台会话列表为空，当前候选生成直接保存最终草案及复测结果。
- 诊断报告按选定的 Skill 执行版本显示同一诊断已保存的候选，沿用候选报告直达链接。候选列表在查询和限量前按诊断编号限定来源，保留当前账号和版本范围。普通工作台列表仍使用它的现有入口。诊断到工作台审阅计划及实际执行过程见 M29–M30 的待评审方案。
- 原示例在 49927 读到两条既有草案。点击已复测的草案定位到同一候选，返回诊断再刷新仍能查看，复测为 0 → 100 分。浏览器使用隔离示例的既有数据。双实例系统测试复验诊断来源过滤、未知来源为空及实际 OpenCode 复测，模型使用本地固定响应。生产 Web 构建、接口类型检查和 578 项单测通过，1 项打包用例跳过。

### M23 · 六维静态质量评估

- 静态评估和修复复测调用 OpenAI 兼容接口时默认由服务商决定输出上限。DeepSeek 官方服务的 V4 Flash、V4 Pro 和 Flash 使用非思考模式返回结构化评分。其他业务及自定义服务保留原请求参数。
- 每次模型调用最多等待 120 秒。截断或格式不完整时，保留原始评估材料与评分维度，要求模型精简表述，最多重试一次。所有分组和批次共享 240 秒上限，Web 代理另留 10 秒供结果保存和返回。单个样本超时仍使用同批有效样本，超时导致某批缺少评分时返回 `WORKBENCH_STATIC_MODEL_TIMEOUT`。用户取消和配置变更仍中断评估。
- [评测模块](../../../packages/core/evaluation/application/workbench-static-review.ts)恢复 master 的规则与模型结合检查。目的、结构、指令和一致性同组检查，工程健壮性和安全分别读取附属文件。各组取采样中位数，分批结果取最低分，规则命中限制对应维度的最高分。
- 工作台正式版本和草稿沿用原评估接口。完整评估按六项五分制显示问题证据、原因和建议。未启用注册模型时，新版保留两项百分制，并标记为仅规则检查。已启用模型但评估失败时保存错误编号，可从同一入口重新评估。草稿报告按会话保存，正式版本的评估历史只读对应的正式快照。
- 从六维评估发起的 AI 修复将候选按原模型配置复测。记录保存于原有评估和修复数据，不涉及数据库结构变更。

### M09 · 内置评估器的执行与评分明细

- 普通实验、监听和独立轨迹评测按注册的评估器版本调用评分实现。任务完成度按各关键观点的 0–1 显式得分取平均，结果卡展示百分制总分、覆盖情况和理由。历史记录仅保存理由时，卡片直接显示该理由。无参考答案的监听用例按固定 Trace 的任务输入与输出评分。
- 轨迹质量使用执行主 Skill 对应版本的关键动作。有可用关键动作时展示完整性、工具选择和冗余度；无关键动作时只将后两项计入加权总分。部分覆盖触发独立的 Skill 建议步骤，建议失败时保留已有评分。结果类评估器可以按需读取固定 Trace 中的工具证据。
- Exact Match 的多个候选参考答案共同产生一个评分点，ROUGE 展示三个重叠指标，实体 F1 展示精确率、召回率和 F1。新结果保存逐点评分，已有结果按实际保存的证据展示。
- 验收入口为 `test/UT/extensions/evaluation/`、`test/UT/core/evaluation/task-completion-evaluator.test.ts`、`test/UT/core/evaluation/trajectory-score-native.test.ts`、`test/ST/evaluation/ordinary-experiment-watch.test.mjs` 和 `test/ST/evaluation/experiment-multi-instance.test.mjs` 中的独立轨迹评测与批量评测用例。


### 预置评估器评分兼容约定

- 普通实验将 Case 保存的路由判定与 Trace 的会话标识核对。任务完成度复用参考评分点时校验参考答案摘要和缓存状态。轨迹评测入队时保存主 Skill 的版本、正文和关键动作，在同一任务重试时复用。
- 任务完成度在结果的 `rawAnalysis` 保留 `key_point_findings`、`result_issues`、模型建议分和等权计分明细。直接轨迹评测存于 `rawAnalysis.resultEvaluation`。普通实验卡片继续读取摘要和评分点。
- 指令遵循接收请求和响应中的系统消息。内容评估器允许历史 ID 查询，目录展示当前 ID。历史 Exact Match 缺少评分点时依照已保存的分数或候选计分配置展示。
- 普通实验的轨迹评分计时在完成评分后结束，Skill 附加建议使用独立时限。配置了 OpenCode 运行时时，建议可从只读工作区读取证据；任务完成度在未配置逐项重试且直连裁判失败时可通过 OpenCode 复评。


### M09 · 普通实验并发与重试

- 每个 Case 独立保存评估结果。接续执行按已保存的 Case ID 和失败记录确定剩余用例。同一实验中已有成功评分时，列表和报告按有效结果计算均分，0 分也计入。
- 重跑 Agent 时，报告从排队开始只展示本次尝试的 Trace 和评分。重评已有 Trace 时，保留选定的 Trace 版本和未重评的评分；只有本次选定的评估器会替换结果。报告的 `job.caseRetries` 按 Case 返回最近一次重试及其评估器范围。
- 仅需轨迹的评估器可使用已固定的 Trace 产物完成单项或 Case 重评。需要文本输出的评估器继续校验原始输出。
