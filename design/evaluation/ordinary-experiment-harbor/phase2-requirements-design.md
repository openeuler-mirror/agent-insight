# 普通实验接入 Harbor：Trial 内回调平台评分

用户在普通单组实验中选择数据集版本、Case、被测 Agent 和评估器，并选择 Harbor 作为执行方式。每条 Case 的一次执行尝试（Attempt）在所选客户端启动一次 `harbor run`。Harbor 让 Agent 作答，随后启动通用 Verifier。Verifier 请求 Agent Insight 用本次作答评分，取得逐项回执后结束 Trial。用户从普通实验详情查看回答、Trace、评分点和证据。

## 架构与部署

下图按执行位置划分职责。A、B 可以部署在同一台机器。图中展示的是 B 使用本机 Docker 时的部署方式。

```mermaid
flowchart TB
    subgraph Platform["A · Agent Insight 平台"]
        Exp["普通实验与 Case 快照"]
        Task["普通 Case → Harbor Task"]
        Ingest["Trace 接收与 Attempt 绑定"]
        Callback["Verifier 回调与评分回执"]
        Judge["现有评分引擎<br/>预置规则、LLM、自定义 Prompt / Skills"]
        Results["普通实验评分结果<br/>ExperimentEvalResult"]
        Exp --> Task
        Exp -->|冻结的评估计划与参考答案| Judge
        Ingest -->|本次作答证据| Judge
        Callback -->|领取本次评分| Judge
        Judge --> Results
        Results -->|逐项状态与结果引用| Callback
    end
    subgraph Client["B · 用户选定的执行客户端"]
        Trial["Harbor Trial"]
        Agent["被测 Agent 沙箱"]
        Hook["验证开始事件<br/>交付 Agent 证据"]
        Verifier["通用 Verifier<br/>发起评分、等候结果、写入 reward"]
        Trial --> Agent --> Hook --> Verifier
    end
    Task -->|任务包与执行配置| Trial
    Hook -->|轨迹或可核验的原生会话引用| Ingest
    Verifier -->|提交与查询| Callback
    Callback -->|评分回执| Verifier
    Trial -->|Trial 完成记录| Exp
```

**Harbor 决定何时进入验证以及何时结束 Trial；平台决定每项评分的内容和结果。** 预置评估器实现、私有 Skill 快照和评分模型凭据都在 A 侧。B 机需要被测 Agent 的运行环境、平台可达性，以及仅用于本次验证的回调权限。

## 普通数据集如何成为 Task

转换从已创建的 `ExperimentCase` 开始。现有创建入口已校验用户选定的版本、绑定数据集 Case、应用本次实验的参考答案覆盖、冻结评估器及其执行配置。生成 Task 时读取这份快照，避免用户编辑数据集后，一次重跑拿到另一道题。[普通实验创建入口](../../../src/app/api/experiments/route.ts) · [实验资产版本](../../../src/lib/evaluation-assets/experiment-versions.ts)

| 来源 | Task 或平台中的去向 |
|---|---|
| Case 的 `input` | 原文写入 `instruction.md`，保留换行、代码块和空格。 |
| Case 标识、模板版本 | 生成稳定的 Task 名称和 `task.toml`，由固定版本的 `environment/` 提供基础环境。保存模板与任务包摘要，以便复用配置和核验派题。 |
| 执行目标 | 冻结客户端、Agent、模型、并发和时限。每次派发关联实验、Case、Attempt 和命令，待 Harbor 创建 Trial 后绑定其 ID。 |
| 验证入口 | 模板内只有一份通用 `tests/test.sh`，由 Verifier 在验证阶段取得本次回调凭据。所选评估器数量与 Task 入口数量无关。 |
| `datasetInput`、生效的 `referenceOutput`、`caseValuesJson`、`evaluatorContextJson`、评估器与 Skill 快照 | 留在平台，用于组装评分上下文。Agent 只接收作答所需输入。 |

例如用户选了数据集 v3 中的一条 Case，并覆盖了这次实验的参考答案。B 机拿到 v3 的题目原文，A 机的答案匹配评估器读到覆盖后的答案，轨迹评估器读到这条 Case 冻结的工具目录。三个值各有来源，重跑时均可追溯。

现有 `dispatch_bundle` 从已导入的 Benchmark 版本目录读取 Task。建议增加从普通 Case 模板目录组包的入口，复用现有压缩、摘要、大小限制和客户端解包校验。普通实验继续使用普通数据集身份和所选评估器。向导、同配置实验、追加 Case 和重跑都应读取冻结的执行方式，并根据所选客户端的 Harbor 能力做预检。[Harbor 打包与派发](../../../services/harbor/benchmark.py) · [环境准备](../../../src/lib/engine/experiment/environment-preparation.ts)

首版范围为普通单组实验中需要生成新 Trace 的单轮 Case。已有 Trace 直接进入已有评分流程。多轮 Harbor 执行需要验证同一会话、同一工作区和逐轮完成回执，向导据此开放能力。

## 一次 Trial 的时序

```mermaid
sequenceDiagram
    participant P as A机 · 普通实验
    participant H as B机 · Harbor 客户端
    participant A as B机 · 被测 Agent
    participant V as B机 · Verifier
    participant J as A机 · 评分引擎
    P->>H: 派发冻结的 Task 与 Attempt 标识
    H->>A: 启动 Trial 并执行指令
    A-->>H: 作答结束，输出回答与轨迹
    H->>P: 验证开始，提交本次 Trial 的证据
    H->>V: 启动通用 Verifier
    V->>P: 提交本次 Attempt 的评分请求
    P-->>V: 返回可重复查询的回执 ID
    P->>P: 确认主 Trace 已入库，绑定 Case 并标记证据就绪
    P->>J: 领取评分任务，执行冻结计划
    J-->>P: 逐项写入普通实验结果
    loop 等待所选评估器进入终态
        V->>P: 查询回执
        P-->>V: 返回当前进度或终态明细
    end
    V-->>H: 写入 reward 和评分回执
    H->>P: 回传 Trial 完成记录，收敛实验状态
```

### 在 Verifier 等待评分前交付证据

当前 Harbor 客户端在 `harbor run` 返回后收集并上传轨迹；普通评分引擎要求最新 Attempt 的证据状态为 `ready`。沿用这个上传时点，会让 Verifier 和平台互相等待。仓库固定的 Harbor 0.27.0 在单步 Trial 中先同步 Agent 输出、收集产物，再触发 `VERIFICATION_START` 并执行 Verifier。建议让客户端加载作业插件，在这个事件中按 Trial ID 提交已收集的证据。[固定的 Harbor 版本](../../../services/executor/src/environment/benchmark-runtime.cjs) · [当前客户端归档与上传时点](../../../services/executor/src/harbor-backend.cjs)

ATIF 轨迹复用现有转换与上传能力，原生 OTLP 复用相应采集入口，企业版通过会话与请求标识解析所属主 Trace。平台核对用户、执行客户端、运行身份及当前 Attempt，确认主 Trace 与所需证据可读，再写入 Case 的 `executionId`、`taskId`、`actualOutput`，并将 Attempt 标记为 `ready`。上传已接收和评分证据就绪是两个独立状态。网络延迟期间 Verifier 可查询“等待证据”；超时则记录原因。首版按真实 Trial 验证的 Agent 与评估器组合开放，尤其要区分“确实未调用工具”和“未采集工具调用”。[普通 Case 绑定](../../../src/lib/engine/experiment/trace-generation.ts) · [已有 Harbor 轨迹交付](../../../services/executor/src/harbor-traces.cjs)

### 回调与评分复用

Verifier 执行两个操作：**提交评分**领取或取回当前回执，**查询回执**读取进度或终态。平台从派题记录解析所属用户、Case 和冻结的评估计划。回调凭据限制在当前 Attempt，评分模型凭据由平台保管。Verifier 断线后以同一身份续查，可避免长时间占用一个 HTTP 请求。

证据就绪后，由平台调用现有 `evaluateEvalExperimentCase`，传入该 Case 的评估器列表及 `settleExperiment: false`。这个入口已经支持按 Case 调度多个评估器、等待完成并返回结构化结果，Benchmark 的补充评估也在使用它。[普通评分引擎](../../../src/lib/engine/experiment/run-experiment.ts) · [已有调用实例](../../../src/lib/benchmark/experiment-lifecycle.ts)

| 所选评估器 | 平台复用的执行方式 |
|---|---|
| 预置确定性、LLM、工具与轨迹类 | 按现有评估器 ID 分派。结果类读取最终回答和有效参考答案；轨迹类读取本次主 Trace、交互及 Case 冻结的工具目录。沿用评估器已有的适用性和缺失证据规则。 |
| 自定义 Prompt | 从实验快照解析 Prompt、评分点、模型引用与运行配置，沿用现有 Judge。 |
| 带 Skills 的自定义评估器 | 在平台侧启动评估 Agent，加载被冻结的 Skill 文件，沿用现有超时、重试和评估链路记录。结果页分别关联被测 Agent 的执行链路与评估 Agent 的链路。 |

## 结果回到普通实验

普通实验以 `ExperimentEvalResult` 的 **Case × 评估器** 结果行为准。平台评分引擎直接写入 `status`、`score`、`verdict`、`summary`、评分点、证据和错误。回执引用这些结果行；Verifier 把有效分项写入 Harbor 数值 reward，把全部分项的状态与引用写入验证明细。Trial 完成回调核对运行身份和回执，再更新执行进度。普通实验页面沿用已有评分、人工复核与汇总口径。[结果模型](../../../prisma/schema.prisma) · [统一评分输出](../../../src/lib/evaluators/eval-output.ts)

例如两个评估器分别得到 80、90 分，第三个超时。平台保存两个有效分数和一条失败记录，Harbor 明细保留三项终态。若三项都无有效分数，现有 Harbor 接收器仍要求非空数值奖励。建议为普通 Task 约定单独的传输指标 `receipt_ack=1`，仅表达“Verifier 收到平台终态回执”。平台只从评估结果行汇总质量分数。此约定通过全项失败与全项不适用两类样本验收。[现有数值奖励校验](../../../services/harbor/benchmark.py)

### 重试、取消与恢复

| 场景 | 状态与处理 |
|---|---|
| 并发提交或回执响应丢失 | 按当前 Attempt 唯一保存回执，校验 Trial ID 与冻结计划摘要。事务领取成功者触发评分，后续相同请求取回同一回执。身份或摘要冲突时拒绝。现有评分入口会重置结果行，因此幂等检查必须发生在调用入口之前。 |
| 平台在评分中重启 | 建议增加与 `ExperimentTraceAttempt` 一对一的持久化回执，记录 Trial ID、计划与证据摘要、评分领取与完成状态、逐项结果引用、最终回传状态。恢复时对账已落库的终态项；运行中且外部 Judge 完成情况未知的项单独显示待恢复，避免盲目重发产生重复计费。 |
| Trace 已就绪，评分或回传还在进行 | `ready` 仅表示评分证据可用。实验收敛同时检查评估器终态和 Trial 回传状态。回传失败时保留已写入的有效分数，单独显示运行回传异常。 |
| 取消或 Case 重跑 | 取消通过现有实验取消机制传给执行端和平台评分任务。重跑分配新 Attempt；提交、结果写入和最终回传都检查当前 Attempt。旧 Trial 的迟到请求不能覆盖新结果。 |
| 用户主动单项重评 | 使用已绑定的回答、Trace 和冻结配置，走现有单项重评入口。首次 Trial 的回执保存当时的结果摘要，以便追溯。 |

普通实验现有运行与重跑入口都会在生成 Trace 后启动评分。Harbor 模式应将首次评分触发权交给 Verifier，运行和重跑入口只负责派发与收尾。作答、验证和外层命令分别预算时限，外层需覆盖准备、作答、证据入库、Judge 执行与结果回传。[普通实验启动](../../../src/app/api/experiments/[id]/run/route.ts) · [Case 重跑](../../../src/app/api/experiments/[id]/cases/[caseId]/retry/route.ts) · [单项重评](../../../src/app/api/experiments/[id]/results/[resultId]/retry/route.ts)

## 验收

1. **验证数据边界。** 选择历史版本 Case 并覆盖参考答案。核对 Task 中指令原文及摘要、平台评分读到的有效答案，并确认作答沙箱无参考答案、评估私有 Skills 或评分凭据。
2. **跑通正常路径。** 同一 Case 同时选择预置轨迹、自定义 Prompt、带 Skills 自定义评估器。一次 Trial 产生一份可打开的作答 Trace 和三条独立结果。记录每种 harness 在验证开始时实际可读的证据。
3. **验证重复与恢复。** 重复提交评分、在查询和最终回传时断线。确认作答一次、每个评估器仅按自身重试策略运行，查询恢复后能取回同一回执。平台重启后已完成项继续可读。
4. **验证失败与隔离。** 覆盖轨迹缺失、部分评估器失败、全项无分、执行取消、旧 Trial 迟到。区分质量零分、证据缺失、评分失败和回传异常，并确认旧结果无法覆盖新尝试。
5. **验证普通实验入口。** 从新建、同配置实验、追加 Case、Case 重跑及单项重评分别进入，检查冻结配置、Attempt 归属及评分次数。若实施时新增回执表，按仓库升级约定在含历史记录的 SQLite 副本上验证结构同步与重复启动。
