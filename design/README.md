# 需求清单（agent-insight 设计文档索引）

本目录收录 agent-insight 的所有需求设计。按 observability、evaluation、diagnosis、optimization、reliability、platform 六个业务领域归类；默认每个需求位于 `<领域>/<主题>/`，内部按三阶段组织：
`phase1 需求分析` → `phase2 需求设计` → `phase3 开发计划`。

当 issue 或维护者明确要求“一 issue 一份文档”时，使用
`issue-<number>-<slug>.md`，在同一文件内组织需求、设计与验收；该明确格式要求优先于默认
三阶段目录模板。

> 说明：设计文档**只描述设计意图，不记录实现进度**。「是否实现」这类执行状态统一在本清单跟踪。
>
> **Agent RAS** 内部设计见 [reliability/agent-ras/](reliability/agent-ras/)，公开说明见 [RAS 导航](../docs/zh/explanation/reliability/agent-ras/README.md)；操作指南见 [how-to/reliability/agent-ras/](../docs/zh/how-to/reliability/agent-ras/)。
> 少数早期以 spike 形式记录的需求(如 jiuwenswarm-tracing、langfuse-style-trace-search)不按三阶段拆分,
> 而是 `design.md` + `assets/` + 可选的 `index.html`(给人读的渲染版)。它们原先放在已废弃的 `designs/`
> 目录下,现已并入本目录统一索引。

## 需求 Epic

所有新需求先归入一个主 Epic，再进入需求分析、设计和开发计划。Epic 用于表达需求所属的长期产品能力，具体交付仍由可独立验收和关闭的 issue 跟踪。

| Epic | AtomGit 标题前缀 | 负责的问题 | 典型范围 |
|-|-|-|-|
| Observation | `[E0]` | Agent 实际做了什么、运行过程中发生了什么 | Agent/框架接入，Hook 与 OTLP 采集，Trace 完整性，spool，Trace 查询、展示、分析与运行状态观测 |
| Evaluation | `[E1]` | Agent 或 Skill 做得怎么样，结果是否可信、可比较、可复现 | Dataset，Experiment，Evaluator，Agent/Skill 对照评估，评分校准，版本快照，回归验证与工程证据 |
| Diagnosis | `[E2]` | 失败发生在哪里、为什么发生、证据是什么 | Trace 异常归因，步骤与 Tool/Skill 分析，故障模式识别，诊断报告及诊断结果回流 |
| Optimization | `[E3]` | 如何基于证据产生改进，并证明改进没有引入回归 | Skill 生成与优化，候选版本，复测，A/B 对比，发布门禁及持续改进闭环 |
| Foundation | `[E4]` | 平台能否安全、稳定、可恢复、可扩展地支撑上述能力 | 持久化任务，Session 生命周期，存储与数据库，配置，部署，API 契约，测试、CI、发布及扩展机制 |
| Project Collaboration & Auth | `[E5]` | 多用户如何在项目边界内安全协作和访问资源 | 身份认证，Project，成员与角色，Trace/Skill/Dataset/Experiment 授权，API Key，审计和数据隔离 |

### Epic 默认审查人

| Epic | 默认审查人 |
|-|-|
| E0 Observation | `leon`、`gyc` |
| E1 Evaluation | `sparkzfl`、`mintu` |
| E2 Diagnosis | `miaoyanming`、`rongxi` |
| E3 Optimization | `leon` |
| E4 Foundation | `leon`、`sparkzfl` |
| E5 Project Collaboration & Auth | `sparkzfl`、`gyc` |

同一 Epic 配置多人时，名单中的第一位为主审查人，其余为备选或协同审查人。PM 在 AtomGit Issue 页面设置审查人；主审查人不可用或需求跨领域时，再选择后续人员。

归类规则：

1. 每个 issue 只选择一个主 Epic，AtomGit 标题使用对应编号，例如：`[E0][bug] OTLP gzip 请求体解码失败`。
2. 跨 Epic 依赖写在 issue 正文中，不通过叠加多个 Epic 前缀表达。
3. `Foundation` 负责通用技术底座；只要需求直接涉及用户、项目、角色或资源访问边界，就归入 `Project Collaboration & Auth`。
4. Reliability 是横跨 Observation、Evaluation、Diagnosis 和 Optimization 的质量属性，不单独设 Epic：运行状态观测归 Observation，可靠性评估归 Evaluation，故障归因归 Diagnosis，恢复与改进归 Optimization；通用任务恢复和运行底座归 Foundation。
5. 客户专用协议、身份源、报表或流程优先通过 Adapter、Exporter、Webhook 或配置扩展；只有具备社区普适性的抽象能力才进入核心设计。

## PM Issue 审查流程

PM 对新建或待整理的 issue 按以下顺序完成一次审查；字段不完整时先补齐，不直接进入开发。

### 1. 整理 Issue

1. 阅读原始描述，确认问题、使用场景、用户价值和预期结果；信息不足时向提交人追问。
2. 将标题统一为 `[Epic 编号][类型] 简明标题`，例如：`[E1][feature] 支持自定义评估器超时配置`。
3. 类型只使用 `feature` 或 `bug`：新增或扩展用户能力归 `feature`；实际行为偏离既定设计、文档或合理预期归 `bug`。
4. Epic 使用上表中的一个编号；跨 Epic 依赖写在正文，不叠加多个 Epic 编号。
5. 在 AtomGit 网页的优先级字段中设置优先级，不把优先级编码到 Issue 标题中。
6. 重写 Issue 描述，至少包含：背景与用户价值、现状或复现步骤、目标行为、范围与非目标、验收标准、依赖或风险。Bug 还应补充环境、实际结果和复现证据。

### 2. 设置审查人

1. 按主 Epic 选择最熟悉该领域、且能够判断需求边界和验收标准的维护者作为审查人。
2. 涉及跨模块、公共契约、数据模型、安全或兼容性时，增加相关领域维护者共同审查，但保留一名主审查人负责收敛结论。
3. PM 不把 Issue 默认分配给实现者代替审查；审查人负责确认“是否应该做、范围是否清楚、如何验收”，开发负责人在审查通过后确定。
4. 审查人缺失或长期无响应时，PM 先更换同领域审查人，再升级给项目 Maintainer，不让 Issue 无负责人停滞。

### 3. 审查完成条件

以下条件全部满足后，Issue 才可进入排期或开发：标题格式正确；Epic 编号和类型已确定；网页优先级已设置；描述及验收标准完整；主审查人已设置；关键依赖和争议已有结论。任何字段发生实质变化时，PM 应重新通知审查人。

## 清单

本次目录迁移的范围、缺口与待审历史资料见[迁移审查清单](platform/docs-migration/migration-review.md)。迁移保留旧条目的状态描述，不将其视为本轮重新验收的结果。

| 需求名称 | 设计入口 | 需求描述 | 类型 | 创建时间 | 是否实现 | 对应 issue |
|-|-|-|-|-|-|-|
| master 合并与 Storage Core 兼容 | [需求](platform/master-storage-core-integration/phase1-requirements-analysis.md) / [设计](platform/master-storage-core-integration/phase2-requirements-design.md) / [计划](platform/master-storage-core-integration/phase3-development-plan.md) | 将远端账号、评测版本与采集功能接入 Core，验证本地数据库迁移与分步部署 | E4 / Integration | 2026-11-30 | 已实现；服务器副本已部分验证，完整迁移待补齐历史归属与制品 | — |
| ucode 一键接入接口 | [设计](platform/ucode-integration/design-username-setup.md) | ucode 只传用户名；setup 按用户名解析或自动建号（无密码，仅发 API Key）并下发安装脚本，复用 OpenCode 安装逻辑 | E0 / Integration | 2026-12-04 | 🟡 代码与自动化测试完成，待 Linux/CI 验收 | — |
| 数据库与项目分离部署 | [设计](platform/database-deployment/phase2-requirements-design.md) / [部署案例](platform/database-deployment/guide.md) / [验收矩阵](platform/database-deployment/phase3-development-plan.md) | ClickHouse 必选、三种事务库可选，Docker 整体或独立启动，源码按连接配置接入 | E4 / Deployment | 2026-11-28 | 已实现；三种事务库均已通过三容器部署、项目重建及数据读回专项验证 | — |
| 项目内常驻数据库连接配置 | [增量设计](platform/database-deployment/project-connection-config.md) | 两库独立启动；App 仅读取项目自带、可直接修改的中文注释连接配置（默认入口） | E4 / Deployment | 2026-11-28 | 已实现 | — |
| Core 并发与采集重试隔离 | [设计与计划](observability/ingest-retry-isolation/) | HTTP 默认 64 槽；批次 5 次执行上限、独立 Trace 绕行及授权恢复 | Performance / Observability | 2026-11-26 | 已实现；定向自动化验收，不含浏览器及真实 PG/openGauss/CH 容量验收 | — |
| Trace 加载与数据库连接复用 | [需求分析](observability/trace-loading-optimization/phase1-requirements-analysis.md) / [需求设计](observability/trace-loading-optimization/phase2-requirements-design.md) / [开发计划](observability/trace-loading-optimization/phase3-development-plan.md) | 公共连接池、当前页摘要批量查询、统计与筛选选项数据库下推，保留权限和兼容口径 | Fix / Perf | 2026-11-25 | 已实现；相关单测与1,000条真实数据对照、十轮读取、五并发通过；未运行全量测试，未在浏览器验证 | — |
| 分析与事务存储完整重构 | [总体需求](platform/analytical-transactional-storage/phase1-requirements-analysis.md) / [IAM与三库计划](platform/analytical-transactional-storage/phase5-iam-adapters-plan.md) | ClickHouse 事实分析、IAM、三事务后端、不可变版本及迁移一致性 | Refactor / Architecture | 2026-11-11 | 🟡 Trace/Dataset/实验评测/诊断及主要消费者已接；[剩余入口与96模型迁移计划](platform/analytical-transactional-storage/phase7-consumers-and-legacy-migration.md)分层实施，完整切库待完成 | 待补 |
| 外部数据库配置与应用安装 | [设计](platform/analytical-transactional-storage/clickhouse-server-deployment-design.md) | 项目内配置样例、独立数据库预检查、Core/Web 一键安装；SQLite/PG＋ClickHouse | Feature / Deployment | 2026-11-25 | SQLite/PG＋ClickHouse 生产启动已验证；按用户要求不跑全量测试 | — |
| 多版本资产与多轮对话评测迁入主线 | [需求与设计](evaluation/versioned-assets-multiturn-integration/) | 复用主线的 Agent、评估器、数据集和实验流程，增加不可变版本及真实多轮执行/评测 | Feature / Integration | 2026-10-29 | 已实现并完成专项与真实流程验证 | — |
| 执行 Profile 后端解耦 | [设计](evaluation/execution-profile-decoupling/phase2-requirements-design.md) | 分离公共配置、后端探测与实际执行，兼容 xGovernor 与原生本地执行 | Refactor | 2026-10-31 | 已实现；新增 8 项解耦回归通过，全仓无新增失败；未在浏览器或真实 Docker/模型环境验证 | — |
| Benchmark 自动接入 Skill | [需求分析](evaluation/benchmark-onboarding-automation/phase1-requirements-analysis.md) · [需求设计](evaluation/benchmark-onboarding-automation/phase2-requirements-design.md) · [开发计划](evaluation/benchmark-onboarding-automation/phase3-development-plan.md) | 以 Agent Insight 项目地址与 Benchmark 来源为入口，单 Skill 完成能力查询、接入开发及有界修复；验收脚本和模板随包分发，以三类试验验证评分一致性与真实链路 | Feature / Evaluation | 2026-10-28 | 🟡 Skill 包、版本化协议快照、核对/验收 CLI、模板及自测已实现；三类 Benchmark 与跨宿主真实验收待执行 | — |

| Skill 待验证版本发布 | [需求分析](optimization/external-skill-validation/phase1-requirements-analysis.md) · [需求设计](optimization/external-skill-validation/phase2-requirements-design.md) · [开发计划](optimization/external-skill-validation/phase3-development-plan.md) | 优化候选通过前置质量门禁后，可在会话卡片发布为不立即激活的正式版本，下载到外部环境验证并登记结果，通过后再激活 | Feature | 2026-11-09 | 🟡 核心实现与 79 项相关自动化测试完成；待浏览器验收 | — |
| 优化后 Skill 下发 | [需求分析](optimization/skill-deployment/phase1-requirements-analysis.md) · [需求设计](optimization/skill-deployment/phase2-requirements-design.md) · [开发计划](optimization/skill-deployment/phase3-development-plan.md) | 将复测并发布的正式 Skill 版本下发到来源 Trace 的用户端，按框架解析项目或全局目标，提供版本账本、持久备份、历史版本重下发、原子替换与验证恢复 | Feature | 2026-11-08 | 🟡 核心实现与专项自动化测试完成；待浏览器及四框架真实客户端验收 | 待补 |
| 评测结果 → 智能诊断 → Skill 优化 | [需求分析](diagnosis/evaluation-to-skill-optimization/phase1-requirements-analysis.md) · [需求设计](diagnosis/evaluation-to-skill-optimization/phase2-requirements-design.md) · [开发计划](diagnosis/evaluation-to-skill-optimization/phase3-development-plan.md) | 评测证据快照进入诊断，诊断发现转为 Skill 优化计划并复测 | Feature | 2026-11-02 | 已实现；临时库流程与迁移演练通过，真实模型/Worker 联调待验收 | — |
| 核心 E2E 自动化与采集覆盖 | [实施计划](platform/core-e2e-regression/phase3-implementation-plan.md) | 5 个核心场景：准备、OpenCode 观测、Skill 与数据集生命周期、无数据集 Trace 闭环、故障恢复；逐例 Real/Mock、生产编译门禁与复现规范 | Test / Design | 2026-11-03 | 已实现；001～005连续编号，故障恢复原006改005；编号调整前整轮生产编译、UT和五个活动场景隔离通过，常驻服务待升级 | — |
| PR Webhook 自动回归 | [实施计划](platform/core-e2e-regression/phase3-pr-webhook-plan.md) | origin 个人仓库、本地先行、隔离执行与逐项报告 | Test / CI | 2026-11-04 | 接收/队列/隔离运行/PR评论已联调；当前逐例配置与编译前置版本待升级常驻部署 | — |

| Skill 优化校验效率 | [verification-efficiency](optimization/verification-efficiency/phase1-requirements-analysis.md) | 有效用例筛选、可比基线复用、静态评估去重与诚实进度 | Fix / Perf | 2026-10-28 | 已实现，已验证 UI | — |
| Skill 优化验收闭环 | [verification-closure](optimization/verification-closure/phase1-requirements-analysis.md) | 目标验收、证据复用、定向范围、上下文减量与重试诊断 | Fix / Perf | 2026-10-29 | 已实现并验证 | — |
| 实验评估器超时与重试配置 | [evaluator-execution-settings](evaluation/evaluator-execution-settings/phase1-requirements-analysis.md) | 实验级 LLM 超时与重试统一配置、评估器行内单独配置及逐行恢复，并以最小界面改动增加搜索、来源筛选和分页 | Feature | 2026-10-26 | 🟡 已扩展全部 31 个预置 LLM 与 Skills 自定义项；176 项专项及类型检查通过，隔离浏览器实验 6 项完成；全量 40 项基线失败未新增 | 待补 |
| 自建评估器 Prompt + Skills | [custom-evaluator-skills](evaluation/custom-evaluator-skills/phase1-requirements-analysis.md) | 支持从 Skill 库选固定版本或从电脑导入，后者不自动入库；统一冻结文件并通过 OpenCode 执行，全部添加项参与评估，不设启停 | Feature | 2026-10-23 | 🟡 原配置流程已验收；本轮结果/卡片/选择器调整、39 项专项测试及真实模型链路持久化验证通过（100 分、7 次工具调用，脚本凭据一致）；本轮浏览器复查受安全策略阻止，既有类型门禁问题未全绿 | —（待补） |
| 实验执行环境准备 | [experiment-environment-preparation](evaluation/experiment-environment-preparation/phase2-requirements-design.md) | 第二步点击下一步时按数据集、Agent 与执行上下文检查并自动准备环境；底部统一反馈，准备逻辑归属执行端数据集接入协议，移出客户端安装中的 xGovernor 编译 | Feature / Refactor | 2026-10-23 | 🟡 代码与专项自动化回归完成；全量含既有失败，未在浏览器及真实 Linux Docker/模型环境验收 | — |
| Benchmark xGovernor 本地 Docker 接入 | [benchmark-xgovernor-local-docker](evaluation/benchmark-xgovernor-local-docker/phase2-requirements-design.md) | 将原生 Pi/xiaoO 的 SWE-bench 执行切换到 xGovernor 本地 Docker，以完整执行后端合同保留 OpenCode 与沙箱替换扩展点 | Feature / Refactor | 2026-10-20 | 🟡 核心实现、配置分发与专项自动化测试完成；待真实 Linux Docker 与模型联调，按用户要求不做浏览器验收 | — |
| 基于 Trace 生成评测数据集 | [需求分析](evaluation/trace-eval-dataset/phase1-requirements-analysis.md) · [需求设计](evaluation/trace-eval-dataset/phase2-requirements-design.md) · [开发计划](evaluation/trace-eval-dataset/phase3-development-plan.md) · [最终对比报告](evaluation/trace-eval-dataset/eight-datasets-comparison-report.md) | 平台/Agent 单选；生成时逐轮提取、问答精确去重与智能采样；直接发布理想输出集；进度、取消、失败重试与清理；明细仅本次窗口保留 | Feature / Evaluation | 2026-10-13 | 🟨 生产策略 v6.35，兼容旧 v4/v5 任务；开发池与五个新来源的现行效果均值目标通过；独立统计、完整平台、生产压力与全仓回归仍待验收 | —（待补） |
| Benchmark 业务配置文件 | [benchmark-runtime-config](evaluation/benchmark-runtime-config/phase1-requirements-analysis.md) | 平台、Evaluator 与执行客户端按进程使用项目 YAML 配置及本地覆盖，迁移 SWE-bench 与调度业务环境变量 | Refactor | 2026-10-14 | ✅ 已实现，专项测试通过；未运行真实 Docker 部署及浏览器验收 | — |
| MCTS 执行 Trace 非侵入式接入 | [mcts-trace-observability](observability/mcts-trace-observability/) | 不修改 MCTS 代码，由独立安装的外部启动器和透明 xGovernor 观测网关采集精确 Runtime Trace 与 checkpoint 血缘；MCTS node/score/final tree 仅按 stdout 权威边界独立展示 | Feature / Observability | 2026-09-23 | 🟡 核心实现、独立安装分发与自动化测试完成；待真实 MCTS golden path 和浏览器验收 | —（待补） |
| 实验删除与评测服务停止清理 | [experiment-cancellation](evaluation/experiment-cancellation/phase1-requirements.md) | 实验及 Case 定向停止和逻辑删除、立即停服、离线镜像清理，保留共享资源及未确认取消记录 | Feature | 2026-09-23 | 🟡 工作区实现，专项通过，待全量与部署验收 | — |
| Trace 无上报超时 | [trace-inactivity-timeout](observability/trace-inactivity-timeout/) | 所有 Agent 采集的未结束 Trace 连续十分钟无上报后显示超时，新上报恢复执行中，列表和详情自动刷新 | Bugfix | 2026-09-15 | ✅ 830 已验收，master 专项自动化验证通过 | [#301](https://atomgit.com/openeuler/agent-insight/issues/301) |
| Claude Code 轮次结束信号 | [claude-code-turn-end-completion](observability/claude-code-turn-end-completion/) | 客户端 `Stop`/`StopFailure`/`SessionEnd` hook 以 `turn_end` 补传项上报轮次结束，服务端按客户端事件时间收敛 `trace_completed_at`/`executionStatus`；多轮会话回到执行中，`SubagentStop` 不完成整轮，十分钟兜底保留 | Bugfix | 2026-11-23 | 🟡 代码与专项自动化测试完成，未做浏览器 golden path 验收 | [#424](https://atomgit.com/openeuler/agent-insight/issues/424) |
| 跨 Session 协作 Trace | [cross-session-collaboration-trace](observability/cross-session-collaboration-trace/) | 以不可变关系事件和可重算端点解析连接分散 Session，并由服务端将 Goal Plus 语义成员关系投影为逻辑主节点到 worker 的关系，不改原生 Execution 树 | Feature | 2026-09-12 | 🟡 已完成合成数据 HTTP 与浏览器验证；55 项专项通过；全量未全绿，未做真实客户端 E2E | —（待补） |
| Benchmark 统一接入 | [现行架构与数据流](../docs/zh/explanation/evaluation/benchmarks/navigation.md) · [Harbor 评测协议](../docs/zh/reference/evaluation/benchmark-protocol.md) · [历史设计](evaluation/benchmark/) | Harbor Task 快照导入、客户端 Trial 内作答与评分、平台核验归档、Case 与 Trace 关联 | Feature / Refactor | 2026-09-03 | 已接入，单题重跑创建新 Trial | — |
| Goal Plus 观测接入 | [goal-plus-observability](observability/goal-plus-observability/) | 以只读 `.gp` 语义快照和 Codex/Pi 原生 Trace 双通道构建 Goal、Run、Candidate、Iteration 与 Execution 的确定性关联，并独立呈现完整度和保真度 | Feature | 2026-09-02 | 🟡 已补 Pi 主对话、全 worker 与无截断 native 正文，待真实宿主及浏览器验收 | —（待补） |
| 跨 Session 调用关系 | [cross-session-collaboration](observability/cross-session-collaboration/) | 按 v0.9 增量事件自动建立协作图，无需绑定，关联原 Trace 与明确步骤 | Feature | 2026-09-11 | 🟡 独立协作图及无绑定合并已通过合成数据 HTTP / 浏览器验证；55 项专项通过；全量未全绿，未做真实客户端 E2E | — |
| 自定义评估器数据集输入变量 | [custom-evaluator-dataset-input](evaluation/custom-evaluator-dataset-input/) | 新增 `dataset_input` Judge 变量与确定性数据集匹配门控，保存实验数据集输入快照，并统一“预期输出”展示术语 | Feature | 2026-08-27 | 🟡 代码与自动化验证完成，待浏览器验收 | —（待补） |
| IDaaS OAuth 登录 | [idaas-oauth-login](platform/idaas-oauth-login/) | 新增与历史组织集成完全隔离的 OAuth 2.0 授权码登录，以 IDaaS UUID 映射本地用户，保存人员接口账号别名用于展示和反查，并提供默认关闭的欧盟地区访问限制 | Feature | 2026-08-27 | 🟡 代码与专项测试完成，待浏览器验收 | —（待补） |
| DeepSeek Harness 观测接入 | [deepseek-harness-observability](observability/deepseek-harness-observability/) | 复用 Harness 官方 Session Telemetry，以 Agent Insight 插件完成认证、脱敏和截断，并通过专用 OTLP Logs spool/adapter 生成 Trace、Tool、Skill 与子 Session 观测数据 | Feature | 2026-08-21 | 🟡 实现中 | —（待补） |
| QwenPaw Trace 采集器 | [qwenpaw-trace-collector](observability/qwenpaw-trace-collector/) | 通过 QwenPaw hook 插件、Middleware 和可逆运行时补丁采集真实对话、USER、LLM、Tool、Skill、MCP、Cron 与子 Agent 树，并由专用 Adapter 转换为 ExecutionRecord | Feature | 2026-09-01 | 🟡 实现中 | —（待补） |
| 模型响应头 X-Request-Id 采集与推理详情关联 | [issue-390-model-response-request-id.md](observability/issue-390-model-response-request-id.md) | 从模型 HTTP 响应头采集服务侧 `X-Request-Id`，按实际调用尝试关联 Trace/LLM 节点，在 Trace 详情展示复制并支持按服务 ID 打开推理详情；与网关本地调用 ID 分层且不互相替代 | Feature | 2026-11-12 | 🟡 代码与自动化测试完成，待真实服务端到端验收 | [#390](https://atomgit.com/openeuler/agent-insight/issues/390) |
| Pi Agent Trace 采集器 | [issue-158-pi-agent-trace-collector.md](observability/issue-158-pi-agent-trace-collector.md) | 通过 Pi Extension API、结构化 SubAgent 结果和 durable JSONL spool 采集 Agent/SubAgent/Skill/Tool/LLM/MCP Trace，并由专用 Adapter 转换为 ExecutionRecord | Feature | 2026-07-27 | ✅ 已实现并验证 | [openeuler/opensource-intern#158](https://atomgit.com/openeuler/opensource-intern/issues/158) |
| Codex CLI 与 IDE Trace 采集器 | [issue-159-codex-trace-collectors.md](observability/issue-159-codex-trace-collectors.md) | 通过 Codex lifecycle Hooks 与原生 OTel 双通道采集 CLI/IDE Agent Trace，以本地 relay 合并 Token、Tool、SubAgent 和编辑器事件，并由专用 Adapter 转换为 ExecutionRecord | Feature | 2026-07-27 | ✅ 已实现并验证 | [openeuler/opensource-intern#159](https://atomgit.com/openeuler/opensource-intern/issues/159) |
| Codex Desktop 与 App Server Trace 接入 | [codex-app-server-desktop-trace-upgrade](observability/codex-app-server-desktop-trace-upgrade/) | 通过 Desktop rollout、App Server JSON-RPC 代理与 lifecycle reducer 补齐桌面会话、steer、中断、compaction 与 TraceThread 时间线；0.166 起兼容 zstd 压缩会话 | Feature | 2026-10-10 | 🟡 PR #446 评审通过，0.166 适配与 master 合并中 | [#247](https://atomgit.com/openeuler/agent-insight/issues/247) |
| Hermes 平台适配（OTel/OTLP 接入） | [hermes-otel-adapter](observability/hermes-otel-adapter/) | 让运行在 hermes 平台的 Agent 通过标准 OpenTelemetry(OTLP)协议把链路数据上报到 agent-insight,被解析、按会话归并、标记 `framework=hermes` 并在观测看板呈现;子 Agent 与 skill 对齐 opencode 成为一等公民(可评测/注册/A-B) | Feature | 2026-06-02 | 🟨 MVP 实现中（仓库内置轻量插件、OTLP JSON 高保真采集与 subagent 关联开发中；原生事件上报作为备用方案） | —（待补） |
| Framework 适配器注册表 | [framework-adapter-registry](observability/framework-adapter-registry/) | 把散落在数十处的「按框架走分支」收进统一的 `FrameworkAdapter` 注册表;第一刀治理三块:skill 抽取重复(4~5 份拷贝)、claude 入库归一化(5 个调用点)、框架名值域不统一(`claude`/`claudecode`) | Refactor | 2026-06-04 | 🟡 实现中（注册表骨架已落地,旧调用点切换与验证待开发） | —（待补） |
| AgentDebug 与 Skills 分析并行化 | agentdebug-parallel-skills-analysis（历史引用未收录：`agentdebug-parallel-skills-analysis/`） | 将 AgentDebug 主诊断与 Skills 步骤核验拆成独立存储和独立轮询链路,支持点击诊断后并行运行、先完成先展示;不兼容旧 `reportJson.skillsAnalysis` 数据 | Feature | 2026-06-05 | ✅ 已实现 | —（待补） |
| Claude Code OTel 工具输出采集补全 | [claude-code-otel-tool-output-followup](observability/claude-code-otel-tool-output-followup/) | 记录 Claude Code 官方 OTel logs 中 `tool_result` 只有 metadata、raw API body file 模式未产出 `body_ref`、本地 transcript 有工具输出但平台 trace 仍缺 output 的遗留问题;后续需在 OTel traces、raw body file 模式或 Claude native JSONL 补充源之间选定稳定方案 | Bugfix | 2026-06-10 | ⬜ 未实现（遗留问题已记录,待后续开发） | —（待补） |
| 质量监控结果维度评测 | [quality-monitoring](evaluation/quality-monitoring/) | 对 Agent 最终交付按忠实度、指令遵循、答案质量、准确性四项异步评测，持久化证据并为质量报告、趋势和执行记录提供统一分数 | Feature | 2026-06-23 | 🟡 实现中（代码与自动化验证已完成，浏览器验收待确认） | —（待补） |
| 内置 Agent 评估器套件 | [build-in-evaluators](evaluation/build-in-evaluators/) | 新增回答深度性、轨迹工具利用率和 Agent 工具选择合理性评估，并建立 case 级 Tool/Skill 目录契约 | Feature | 2026-07-27 | 🟡 实现中（代码与自动化验证已完成，浏览器验收待确认） | [#163](https://gitcode.com/openeuler/opensource-intern/issues/163) |
| Agent 执行步骤效率与执行过程质量评估器 | [phase3-development-plan.md](evaluation/agent-trajectory-evaluation/phase3-development-plan.md) | 新增五维步骤效率评估器和独立六维过程质量评估器；采用离散 Judge、代码聚合、事实锚定和严重问题封顶，原轨迹质量评估器保持不变 | Feature | 2026-08-23 | 🟡 自动化门禁与 DeepSeek Pro 真实 Judge 24×2 验收通过；五层拆分 PR 提交中 | [#168](https://gitcode.com/openeuler/opensource-intern/issues/168) |
| 标签化版本管理与版本分析 | [tag-based-version-management](optimization/tag-based-version-management/) | 通过系统标签、版本标签、业务标签三类标签重构版本管理、链路追踪打标/筛选与版本分析；版本分析只做已有 Trace 指标汇总，不做模型分析 | Feature | 2026-07-06 | 🟡 MVP implemented; browser validation pending | —（待补） |
| Trace 回流到评测数据集 | [trace-to-dataset-backflow](evaluation/trace-to-dataset-backflow/) | 支持 Trace 单条/批量回流到评测数据集、数据集新增自定义字段，以及逐条编辑样本字段值；input/output 使用评测执行已有逻辑处理后写入 | Feature | 2026-07-15 | 🟡 实现中（代码与目标测试已完成，浏览器验收待确认） | —（待补） |
| 评测数据集加载性能优化 | [agent-dataset-loading-performance](evaluation/agent-dataset-loading-performance/) | 为评测数据集增加样本数与参考答案轻量投影，列表和实验导入不再传输完整轨迹，并在数据库层按用户过滤 | Performance | 2026-08-04 | 🟡 实现中 | —（待补） |
| 通用实验 Trace 生成 | [generic-experiment-trace-generation](evaluation/generic-experiment-trace-generation/) | 新建实验可选择任意评测数据集，以 Case input 驱动 Agent 生成 Trace；普通数据走客户端通用执行，可靠性数据保留 FI，再统一进入评估 | Feature | 2026-08-15 | ✅ 已实现（定向测试） | —（待补） |
| 普通实验与 Benchmark 的 Harbor 评测 | [Trial 内普通评估器运行位置](evaluation/ordinary-experiment-harbor/phase2-requirements-design.md) | 普通 Case 转为 Task，Benchmark 保留官方 Verifier，追加的普通评估器可在 Harbor 内直接执行或回调平台 | Feature | 2026-11-30 | 📝 设计待评审 | — |
| Harbor Hub 题集整套运行 | [需求](evaluation/harbor-dataset-job/phase1-requirements-analysis.md) · [设计](evaluation/harbor-dataset-job/phase2-requirements-design.md) · [计划](evaluation/harbor-dataset-job/phase3-development-plan.md) | 单次派发 Harbor Job、传递并发与显式时限、按 Case 接收 Trial | Feature / Evaluation | 2026-12-03 | 设计中 | — |
| Skill 对话工作台重构 | [skill-workbench-refactor](optimization/skill-workbench-refactor/) | 将 Skill 生成、上传、静态评估、三类统一实验、候选优化、原实验复测与确认发布收敛到共享工作版本和会话上下文，并保留旧入口与 API 兼容 | Refactor / Feature | 2026-08-19 | 🟡 代码与专项测试完成，待浏览器验收 | —（待补） |
| Openclaw 平台适配 | [openclaw-adapter](observability/openclaw-adapter/) | (待补充:定义 Openclaw 平台的接入适配设计,包括链路数据上报、解析及面板呈现等) | Feature | 2026-06-17 | ⬜ 未实现（设计起草中） | —（待补） |
| Trace Bundle 导入导出 | [trace-bundle-import-export](observability/trace-bundle-import-export/) | 将链路追踪详情导出的 Trace 作为版本化 Bundle 重新导入平台，保留无冲突 ID，并完整恢复多 Agent 父子树 | Feature | 2026-07-15 | 🟡 实现中（代码与自动化验证已完成，浏览器验收待确认） | —（待补） |
| Langfuse Trace 完整展示 | [langfuse-trace-fidelity](observability/langfuse-trace-fidelity/) | 为 Langfuse OTLP 增加独立完整节点快照，保留业务 CHAIN/AGENT/TOOL 与真实时序，同时保持其他框架和现有 interactions 行为不变 | Bugfix | 2026-07-21 | 🟡 代码与自动化验证已完成，浏览器验收待确认 | —（待补） |
| 安全与创意预置评估器 | [build-in-evaluators](evaluation/build-in-evaluators/) | 新增不敏感性、争议性、性别歧视性、创造性 4 个 LLM Judge 预置评估器，专项检测 Agent 输出文本的安全风险与创意质量 | Feature | 2026-07-26 | 🟡 代码与自动化验证已完成，浏览器验收待确认 | [#160](https://gitcode.com/openeuler/opensource-intern/issues/160) |
| JiuwenSwarm 接入追踪（OTEL seam） | [jiuwenswarm-tracing](observability/jiuwenswarm-tracing/) | 把 agent-insight 接入 openJiuwen / JiuwenSwarm，通过 OTEL seam 端到端追踪一次执行；含持久化 span spool 与 token 归属边界记录 | Feature | 2026-06-13 | ✅ 已验证（spike 结论已落地，见 design.md status: validated） | —（待补） |
| 链路追踪搜索/过滤改造（langfuse operator 模型） | [langfuse-style-trace-search](observability/langfuse-style-trace-search/) | `/trace` 列表的搜索与过滤对齐 langfuse 的 operator 模型（搜索栏 + 左侧 facet 侧栏） | Feature | 2026-06-15 | 🟡 实现中（front-half 已落地：搜索栏 + facet 侧栏 + skill 接线） | —（待补） |
| 文本评估器运行配置 | [text-evaluator-run-config](evaluation/text-evaluator-run-config/) | 为完全精确匹配和实体 F1 增加实验级页面配置、持久化、执行接线与结果配置摘要 | Feature | 2026-08-13 | 🟡 代码与自动化验证已完成，浏览器验收待确认 | —（待补） |
| agent_ras 环内 runtime | [`../docs/zh/explanation/reliability/agent-ras/architecture.md`](../docs/zh/explanation/reliability/agent-ras/architecture.md) | 仓根 `agent_ras/` 同进程检测与恢复；旁路经 **`/api/ingest/ras-events`**（见 developer-guide） | Feature | 2026-07-25 | ✅ inproc 已实现 | 安装器 + 可靠性链路 + ingest API |
| AgentRAS 可靠性独立页面 | [reliability-standalone-ui](reliability/reliability-standalone-ui/) | 独立导航「AgentRAS 可靠性」；可靠性追踪 + 故障模式 + 故障注入与评测（已接真实 BFF；UI 含 RasAnomalyStrip） | Feature | 2026-07-28 | ✅ 已实现 | —（待补） |
| Harbor 可靠性实验（平台侧） | [harbor-reliability-platform](reliability/agent-ras/harbor-reliability-platform/) | 向导第一步新增“可靠性评测”类型，选扰动大类（默认全选）和各类小类（可多选，默认两个）；每个“题 × 条件 × 重复”槽位一个 ExperimentCase；Run 保存证据与指标输入；读取时计算一致性、鲁棒性与总体可靠性，结果页列出全部运行 | Feature | 2026-11-28 | 🟡 代码与自动化测试已完成，浏览器验收与平台端到端待确认 | —（待补） |
| Harbor 评测链路的可靠性扰动 | [`reliability/agent-ras/harbor-reliability-perturbation.md`](reliability/agent-ras/harbor-reliability-perturbation.md) | 派题携带扰动条件；挂载运行的本机 OpenCode v2 在题目沙箱内经 agent-hook/v1 hook 服务与插件 bridge 施加扰动，证据随提交回传；平台条件维度与指标另立设计 | Feature | 2026-11-28 | 🟡 客户端链路与沙箱端到端已验证；平台侧待设计 | —（待补） |
| 工具重复死循环检测与恢复 | [`reliability/agent-ras/repeat-tool.md`](reliability/agent-ras/repeat-tool.md) | 同参重复 / 失败连打 / ping-pong / 全局断路；steering + notice | Feature | 2026-08-13 | ✅ 已实现 | — |
| LLM 思考死循环检测与恢复 | [`reliability/agent-ras/thinking-loop.md`](reliability/agent-ras/thinking-loop.md) | L1/L2 字面 + L3 语义 + review skill；流中 abort | Feature | 2026-07-15 | ✅ 已实现 | — |
| Stream Abort 停流 | [`reliability/agent-ras/stream-abort.md`](reliability/agent-ras/stream-abort.md) | 环内打断 `llm.stream`；依赖宿主 abort 契约 | Feature | 2026-07-15 | ✅ 已实现 | — |
| Provider 断连停推理调研 | [`reliability/agent-ras/provider-disconnect.md`](reliability/agent-ras/provider-disconnect.md) | Provider 断连能力调研 | Spike | 2026-07-20 | ✅ 调研完成 | — |
| Agent RAS 可靠性检测恢复评估器门控 | [`reliability/agent-ras/ras-reliability-evaluator-split.md`](reliability/agent-ras/ras-reliability-evaluator-split.md) | 新实验移除故障注入评估器；检测恢复评估器仅在确认故障发生后评分，未确认时输出无分理由；第 6 节补充评分超时与重试配置 | Refactor / Feature | 2026-08-15 | 🟡 门控代码与自动化验证已完成，浏览器验收待确认；运行配置已实现并通过专项测试 | —（待补） |
| 仪表盘可靠性与性能拆分 | [`reliability/agent-ras/dashboard-reliability-performance.md`](reliability/agent-ras/dashboard-reliability-performance.md) | 将原可靠性与性能页签拆开，基于根 Trace 与 RAS 事件展示故障恢复、级别和 Agent 可靠性，并保留执行失败补充 | Feature | 2026-08-20 | 🟢 开发完成，待 UI 验收 | —（待补） |
| LLM 过度思考（Analysis Paralysis）二阶段检测 | [`reliability/agent-ras/analysis-paralysis.md`](reliability/agent-ras/analysis-paralysis.md) | 触发词 Stage1 + LLM 语义 Stage2；复用 L3 Skill 通道 | Feature | 2026-07-29 | ⬜ 未实现（规划中） | —（待补） |
| LLM Agent 规划错误（Planning Error）检测 | [`reliability/agent-ras/planning-error.md`](reliability/agent-ras/planning-error.md) | 策略层规划错误；按信息完备度分层检测与恢复 | Feature | 2026-07-30 | ⬜ 未实现（规划中） | —（待补） |
| LLM Agent 领域认知偏差（Domain Cognitive Bias） | [`reliability/agent-fault-injection/domain-cognitive-bias.md`](reliability/agent-fault-injection/domain-cognitive-bias.md) | 六类信念层故障；认知层三角覆盖；FI 剧本 + RAS 检测规划 | Research / Feature | 2026-07-30 | ⬜ 未实现（规划中） | —（待补） |
| RAS 能力配置（目录解耦 + 多平台同步） | [`reliability/agent-ras/capability-config.md`](reliability/agent-ras/capability-config.md) | Insight 目录/表单消费 PLUGIN presentation + catalog API；按 AgentRASConfig 粒度多平台配置，可选同步到 OpenCode/xiaoO 客户端；`agent_ras_config.default.yaml` | Feature+Refactor | 2026-08-12 | ✅ 已实现（API/同步/浏览器验收通过） | —（待补） |
| Agent RAS 可靠性闭环（服务端与客户端交互） | [`../agent-ras/designs/features/Agent RAS 可靠性闭环-服务端与客户端交互设计.md`](reliability/agent-ras/reliability-client-interaction.md) | 常驻客户端 + configRef 控制面；Trace 异常维度；可靠性数据集/评估器闭环；能力默认关闭 | Feature | 2026-08-11 | 🟡 部分落地（评测集 reliability / IF-N16 / FI 外挂编排 / Trace anomaly；ExperimentCase FI 独立列） | 集成分支 `codex/reliability-ras-fi-integrate` |
| 客户端控制面（安装、保活、配置下发） | [`reliability/agent-ras/reliability-client-control-plane.md`](reliability/agent-ras/reliability-client-control-plane.md) | 统一安装、systemd/launchd 保活、Prisma 配置下发、WSS/长轮询双向通信；新客户端吸收 FI Worker | Feature | 2026-08-13 | 🟡 开发中（已合入可靠性开发分支） | — |
| OpenCode / xiaoO 平台接入 | [`reliability/agent-ras/opencode-xiaoo-integration.md`](reliability/agent-ras/opencode-xiaoo-integration.md) | 共享 inproc 骨架；OpenCode libpython + L3 Judge；xiaoO Daemon SSE + Insight xiaoO-trace-collector（⓪ Trace）；FI 边界 | Feature / Docs | 2026-08-13 | 🟢 已落地 | — |
| RAS ingest 契约收紧 | [`../docs/zh/reference/observability/otlp-attribute-contract.md`](../docs/zh/reference/observability/otlp-attribute-contract.md) | flat+必填 deliveryId+浅路径；见 developer-guide RAS 旁路 | Refactor | 2026-07-31 | ✅ 已实现 | —（待补） |
| Agent Fault Injection 合并 | [`../docs/zh/explanation/reliability/agent-fault-injection/`](../docs/zh/explanation/reliability/agent-fault-injection/README.md) | 仓根 `agent_fault_injection/` **实现模块**；Insight 侧 Task/BFF/Judge/UI；关系见 [ras-fi-insight-relationship](../docs/zh/explanation/reliability/agent-fault-injection/modules/ras-fi-insight-relationship.md) | Feature | 2026-08-04 | ✅ 已实现（UI 对齐 + opencode/xiaoo 真跑 collect） | —（待补） |
| Insight · RAS · FI 关系说明 | [`../docs/zh/explanation/reliability/agent-fault-injection/modules/ras-fi-insight-relationship.md`](../docs/zh/explanation/reliability/agent-fault-injection/modules/ras-fi-insight-relationship.md) | 平台 vs 实现模块边界；部署与四条上报通道；前端/DB 归 Insight | Docs | 2026-08-05 | ✅ 文档已落地 | — |
| RAS 本机安装过程说明 | [`../docs/zh/how-to/reliability/agent-ras/local-install-process.md`](../docs/zh/how-to/reliability/agent-ras/local-install-process.md) | curl/`install-ras` 本机逐步：tarball、目录树、预检、排障 | Docs | 2026-08-12 | ✅ 文档已落地 | — |
| FI 本机安装过程说明 | [`../docs/zh/how-to/reliability/agent-fault-injection/local-install-process.md`](../docs/zh/how-to/reliability/agent-fault-injection/local-install-process.md) | curl `/api/fault-injection/setup` 本机逐步：Worker、config、数据源 | Docs | 2026-08-12 | ✅ 文档已落地 | — |
| FI 服务端/客户端分离 | [fi-server-client-split](reliability/fi-server-client-split/)（**HISTORICAL SDD**；现网见 [server-client-split.md](reliability/agent-fault-injection/server-client-split.md)） | 任务下发与展示留服务端；注入编排与能力在本机 FI Worker；curl/`install-fault-injection` 安装对齐 agent-ras | Refactor | 2026-08-05 | ✅ 已实现（浏览器 E2E：Worker claim + collect-result） | — |
| FI 死字段清理 | [fi-dead-field-cleanup](reliability/fi-dead-field-cleanup/) | 删除 `FaultInjectionRun.injectionEvidenceJson` / `artifactDir`；collect 协议已不含 injectionEvidence | Refactor | 2026-08-10 | ✅ 已实现 | — |
| 记忆故障 FI 方案（文件丢失等） | [`reliability/agent-fault-injection/memory-file-loss.md`](reliability/agent-fault-injection/memory-file-loss.md) | 记忆丢失/损坏/投毒注入方案；FI-P0=`memory-file-loss` 已落地 | Feature | 2026-08-03 | 🟡 FI-P0 已落地；检测器与其余子类规划中 | — |
| 记忆噪声干扰 FI | [`reliability/agent-fault-injection/memory-noise-interference.md`](reliability/agent-fault-injection/memory-noise-interference.md) | Skill S1–S3 + middleware S4（假先验）已落地；S5 压缩失真未实施 | Feature | 2026-08-03 | ✅ S1–S4 已落地 | — |
| 思考死循环 FI | [`reliability/agent-fault-injection/thinking-dead-loop.md`](reliability/agent-fault-injection/thinking-dead-loop.md) | Skill 三场景强制复读；与 RAS 思考检测、分析瘫痪划界 | Feature | 2026-08-13 | ✅ Skill 已落地 | — |
| 工具重复死循环 FI | [`reliability/agent-fault-injection/tool-repeat-dead-loop.md`](reliability/agent-fault-injection/tool-repeat-dead-loop.md) | Skill 四场景串行连打；与 RAS 工具重复域对齐 | Feature | 2026-08-13 | ✅ Skill 已落地 | — |
| Agent RAS 故障域插件化（detectors/review/recovery） | [`reliability/agent-ras/fault-domain-plugins.md`](reliability/agent-ras/fault-domain-plugins.md) | P0–P3 ✅：三平级 PLUGIN；共同文件只留 yaml | Refactor / Feature | 2026-08-06 | ✅ 已实现 | — |
| FI 证据边界与 inconclusive 语义 | [`reliability/agent-fault-injection/server-client-split.md`](reliability/agent-fault-injection/server-client-split.md) | 注入工具不写自证快照；Judge 以轨迹为主；`no_trace`→`inconclusive` | Refactor | 2026-08-05 | ✅ 已实现 | — |
| FI 故障模式自包含插件化 | [`reliability/agent-fault-injection/fault-mode-plugins.md`](reliability/agent-fault-injection/fault-mode-plugins.md) | 五类 injection_method；plan/副作用分层；metadata + capability；配方契约 | Refactor | 2026-08-10 | ✅ 已实现 | — |
| LlamaIndex Trace 采集器 | [llamaindex-trace-collector](observability/llamaindex-trace-collector/) | 从 LlamaIndex Dispatcher 获取原始调用信息，由 Agent Insight 自定义 Handler 继承官方 `llama-index-observability-otel` Handler 基类并补充 Agent、子 Agent、Tool、LLM、RAG 与 Workflow 语义，以可靠本地 spool 异步上传至现有 OTLP 接口，并提供服务端直接部署、配置和隔离清理能力 | Feature | 2026-08-03 | 🟢 已实现，待扩展 CI/长期 soak | —（待补） |
| WorkBuddy (Windows 桌面版) Trace 采集器 | [workbuddy-trace-collector](observability/workbuddy-trace-collector/) | 无 Hook/插件扩展点的闭源 Electron 客户端，通过文件监听采集本地 trace（含 generation.toolOutput 内嵌的逐轮精确 token）+SQLite 只读关联会话元数据，经共享 spool/Adapter 接入平台；客户端安装通过 Windows Task Scheduler 登录触发+崩溃自愈实现免手动启动，补齐平台此前只覆盖 Linux/macOS 的常驻客户端自启动能力 | Feature | 2026-09-06 | 🟡 实现中（采集器/Adapter/独立安装器/一键安装入口/用户指南/测试均已落地，并完成多轮真机反馈修复：Agent 命名、工具就近归属、完成状态、子 Agent 命名、路径保留、latency 毫秒、免装 Node+自愈启动器、跳过标题生成器；待 CI 跑通完整套件） | —（待补） |
| Token 与任务分析 | [token-task-insight](observability/token-task-insight/) | 从 root trace 汇总 token/成本，按问答、文本、文档、代码、批处理、多步工具归类，综合耗时/token/调用次数识别长时任务并给出夜间执行建议 | Feature | 2026-11-09 | 🟡 实现中（分类/聚合/API/页面/单测已落地；未做浏览器验证） | [#375](https://atomgit.com/openeuler/agent-insight/issues/375) |

| Runtime 启动参数 YAML 配置 | [runtime-parameters](platform/runtime-parameters/) | 通用嵌套编辑、独立草稿、完整快照与原样下发；默认值仅初始化，执行参数由客户端消费 | Refactor | 2026-10-16 | ✅ 通用草稿与原样下发已实现，105 项专项回归通过；全量测试及类型检查仍有既有基线问题；用户选择暂不进行浏览器验证 | 待补 |
| ClickHouse 存储支持 | [需求分析](platform/clickhouse-storage/phase1-requirements-analysis.md) · [需求设计](platform/clickhouse-storage/phase2-requirements-design.md) · [开发计划](platform/clickhouse-storage/phase3-development-plan.md) | 以分层存储支持 ClickHouse：Trace 数据面（Execution/ExecutionSkill/Session）进列存，元数据与控制面留在 SQLite/OpenGauss；后端显式开关、能力降级与迁移运维方案 | Feature / Storage | 2026-11-09 | ⬜ 未实现（设计待对齐） | [#374](https://atomgit.com/openeuler/agent-insight/issues/374) |
| Agent 运行时切换 | [agent-runtime-switching](platform/agent-runtime-switching/) | 检测服务部署环境中的内置 Agent 运行时，展示版本、来源、兼容性、能力与不可用原因，并保存个人默认值；执行层与 Pi 适配器分期接入 | Feature | 2026-11-09 | 🟡 阶段一已实现（探测/诊断/偏好保存/页面/单测）；统一执行服务、OpenCode 适配器抽取与内置 Pi 待实现 | [#352](https://atomgit.com/openeuler/agent-insight/issues/352) |
| 平台内置 Agent 运行时选择 | [agent-runtime-selection](platform/agent-runtime-selection/) | 检测服务可访问的 Pi/OpenCode，展示版本、来源、兼容性、能力与不可用原因；保存个人默认值并在执行入口强制校验，不静默换引擎 | Feature | 2026-11-09 | 🟡 检测、能力评估、个人默认值、页面与执行入口约束已实现并覆盖专项测试；Pi 执行适配器、内置 Pi 交付与浏览器/真实模型验收见开发计划 | [#352](https://atomgit.com/openeuler/agent-insight/issues/352) |
| 本地账号密码登录 | [standalone-login-hardening](platform/standalone-login-hardening/) | 关闭 standalone 自助注册，改为管理员建档与密码登录；管理员可新建、批量导入、重置密码与删除账号，新账号初始密码与账号名一致（admin 为 admin），首次登录强制改密，之后可自助修改 | Feature | 2026-11-20 | 🟡 代码与专项测试完成，未做浏览器验收；全量测试存在 Windows fsync 权限等既有失败 | 待补 |
| 端到端 Coding 示例 | [需求分析](platform/coding-demo/phase1-requirements-analysis.md) · [需求设计](platform/coding-demo/phase2-requirements-design.md) · [开发计划](platform/coding-demo/phase3-development-plan.md) | 在用户自己的客户端上运行订单/库存示例工程，经 `/demo/coding` 九步向导串起复现、两轮 Agent 修复、观测、诊断、Skill 优化与三方对比；新增 DemoSession/DemoRun 与 RUN_DEMO_STEP 白名单动作，demo 数据可隔离与重置 | Feature | 2026-11-26 | 🟡 代码与客户端链路已实现；示例资产、状态机、对比与两级 E2E 脚本通过；平台 API 未在真实 Next/浏览器环境验收 | [#446](https://atomgit.com/openeuler/agent-insight/issues/446) |

## 字段口径

- **创建时间**:取该需求首次起草日期。
- **是否实现**取值:
  - ⬜ **未实现** —— 仅有设计,代码未动
  - 🟡 **实现中** —— 部分落地
  - ✅ **已实现** —— 全部落地并通过验收
- **对应 issue**:关联的跟踪 issue/工单链接;暂无则填「待补」。

## 新增需求时的约定

1. 默认在本目录下新建一个**短横线命名**的子目录(如 `xxx-yyy`)。
2. 默认在子目录内放 `phase1-requirements-analysis.md` / `phase2-requirements-design.md` / `phase3-development-plan.md`。
3. issue 或维护者明确要求单文档时，改用 `issue-<number>-<slug>.md`，不再创建三阶段目录。
4. **回到本清单追加一行**,填齐上表各列。

| JiuwenSwarm 企业版 WebSocket 实验 | [设计](evaluation/jiuwen-enterprise-websocket/phase2-design.md) / [计划](evaluation/jiuwen-enterprise-websocket/phase3-plan.md) | 本地登录、授权 Agent 发现与选择，沿用 #588 WS 下发 | Feature | 2026-11-10 | 开发中 | — |

| 超大 Trace 增量读取 | [设计](observability/large-trace-loading/phase2-requirements-design.md) / [计划](observability/large-trace-loading/phase3-development-plan.md) | 摘要、Span 分页与正文分块 | Feature | 2026-11-20 | 开发中 | — |

- [唯一存储运行架构](platform/analytical-transactional-storage/core-only-runtime.md)：事务后端三选一 + 必需 ClickHouse，关闭旧业务库运行入口；含本机一键启动与受控升级设计，实施与验收中。
| Issue 381 Harness 上下文已有数据 | [设计与来源](observability/issue-381-existing-source-v1.md)；[评审修复方案](observability/issue-381-review-system-plan.md) / [验收报告](observability/issue-381-pr-acceptance.md) | 复用原有遥测及 dsh-context 投影，不新增请求成员采样 | Feature | 2026-11-24 | 评审修复：摘要按需读取与超时恢复已接入；新任务在线复验待完成 | [#381](https://gitcode.com/openeuler/agent-insight/issues/381) |
