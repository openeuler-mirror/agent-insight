# Harbor Trial 内评测：普通实验与 Benchmark 追加评估器

普通实验可以从冻结的 Case 生成 Harbor Task，Benchmark 实验使用已导入的官方 Task。两种入口均允许普通评估器在 **B 机的 Harbor Verifier 环境内直接执行评分代码**。另保留 Trial 内回调 A 机评分的路径，供依赖平台数据或私有运行环境的评估器使用。每条 Case 的一次执行尝试只让被测 Agent 作答一次，所有评估器使用同一次作答。

## 架构与部署

A 机在创建实验时冻结每个评估器的 ID、版本、运行位置、配置与所需证据。B 机的 Verifier 按清单逐项执行；平台根据冻结清单核验结果来源。两种位置可以在同一 Trial 中并用。旧 Benchmark 配置沿用已有的 Trial 后平台补充评估语义，新配置显式记录哪些项目由 Trial 接管。

```mermaid
flowchart TB
    subgraph Platform["A 机 · Agent Insight"]
        Exp["实验配置、数据版本、逐项评估计划"]
        Judge["平台回调接口与现有评分引擎"]
        Results["官方结果与普通评估结果行"]
        Exp -->|冻结配置| Judge
        Judge --> Results
    end
    subgraph Client["B 机 · Harbor Trial"]
        Agent["被测 Agent · 一次作答"]
        Verify["Verifier · 按冻结计划分派"]
        Official["仅 Benchmark：原题包 Verifier"]
        Local["B 机直接运行普通评估器<br/>预置规则 / 轨迹、自定义 Prompt / Skills"]
        Remote["回调项：发起评分请求、等待回执"]
        Bundle["验证明细：官方 reward、逐项输出与回执"]
        Agent -->|本次回答、轨迹与产物| Verify
        Verify --> Official --> Bundle
        Verify --> Local --> Bundle
        Verify --> Remote --> Bundle
    end
    Exp -->|普通 Case 生成的 Task 或官方 Task| Agent
    Exp -->|评估计划及 B 机所需的私有评分材料| Verify
    Remote -->|评分请求及证据引用| Judge
    Judge -->|终态回执| Remote
    Bundle -->|随 Trial 回传并校验| Results
```

**运行位置由实际执行评分代码的进程决定。** B 机上的 Prompt 评估器可以访问配置的模型服务，模型推理可以发生在其他机器；组装 Prompt、运行评分规则和生成结构化结果仍由 B 机完成。选择 A 机时，这些步骤由平台评分引擎完成。

## 普通数据集如何成为 Task

转换从已创建的 `ExperimentCase` 开始。现有创建入口已校验用户选定的版本、绑定数据集 Case、应用本次实验的参考答案覆盖、冻结评估器及其执行配置。生成 Task 时读取这份快照，避免用户编辑数据集后，一次重跑拿到另一道题。[普通实验创建入口](../../../src/app/api/experiments/route.ts) · [实验资产版本](../../../src/lib/evaluation-assets/experiment-versions.ts)

| 来源 | Task 或平台中的去向 |
|---|---|
| Case 的 `input` | 原文写入 `instruction.md`，保留换行、代码块和空格。 |
| Case 标识、模板版本 | 生成稳定的 Task 名称和 `task.toml`，由固定版本的 `environment/` 提供基础环境。保存模板与任务包摘要，以便复用配置和核验派题。 |
| 执行目标 | 冻结客户端、Agent、模型、并发和时限。每次派发关联实验、Case、Attempt 和命令，待 Harbor 创建 Trial 后绑定其 ID。 |
| 验证入口 | 模板内只有一份通用 `tests/test.sh`，由 Verifier 读取评估计划，启动 B 机评分运行时或向 A 机提交回调。所选评估器数量与 Task 入口数量无关。 |
| `datasetInput`、生效的 `referenceOutput`、`caseValuesJson`、`evaluatorContextJson`、评估器与 Skill 快照 | A 机保存冻结版本。仅将 B 机评分所需的字段与 Skill 快照在验证阶段交付到隔离的运行环境；A 机回调项在平台取数。Agent 只接收作答所需输入。 |

例如用户选了数据集 v3 中的一条 Case，并覆盖了这次实验的参考答案。B 机拿到 v3 的题目原文，所选位置的答案匹配评估器读到覆盖后的答案，轨迹评估器读到这条 Case 冻结的工具目录。三个值各有来源，重跑时均可追溯。

现有 `dispatch_bundle` 从已导入的 Benchmark 版本目录读取 Task。建议增加从普通 Case 模板目录组包的入口，复用现有压缩、摘要、大小限制和客户端解包校验。普通实验继续使用普通数据集身份和所选评估器。向导、同配置实验、追加 Case 和重跑都应读取冻结的执行方式，并根据所选客户端的 Harbor 能力做预检。[Harbor 打包与派发](../../../services/harbor/benchmark.py) · [环境准备](../../../src/lib/engine/experiment/environment-preparation.ts)

普通数据集首版范围为单组实验中需要生成新 Trace 的单轮 Case。已有 Trace 直接进入已有评分流程。多轮 Harbor 执行需要验证同一会话、同一工作区和逐轮完成回执，向导据此开放能力。

## Benchmark 默认评估器与追加的普通评估器

例如运行一道 SWE-bench 题并追加“Agent 轨迹质量”和自定义“修复说明质量”。官方脚本产生原始 reward，追加两项在 B 机的 Verifier 环境分别读取同一份作答轨迹和回答，独立给分。现有平台会在 Trial 后触发补充评分，扩展后该入口只领取明确配置为旧流程的项，避免再次执行已由 Trial 接管的评估器。[Benchmark 创建](../../../src/lib/benchmark/experiment-service.ts) · [现有补充评分](../../../src/lib/benchmark/experiment-lifecycle.ts)

单步 Harbor Task 有一个验证入口。建议派发时从官方快照生成本次运行的临时副本，为经验证兼容的题包在验证阶段加一层入口。入口先按原目录、解释器、环境和权限运行官方脚本，保留其 reward、日志、退出状态和异常，再运行追加项。官方文件与普通评估明细分别归档，官方 reward 的键、值和原始快照摘要保持可核验。另记派发副本及追加评估计划的摘要。给官方脚本单独保留原验证时限，给追加项分配独立预算。需要独立镜像、特殊验证模式或脚本路径无法保持原语义的题包，须先通过兼容性预检和黄金样本对照，再开放该组合。[当前 Task 快照、归档与奖励校验](../../../services/harbor/benchmark.py)

Benchmark 仍按自身契约检查评估器前置条件。当前 Benchmark 创建入口会拒绝依赖参考答案的普通评估器；切换到 B 机执行不会凭空提供标准答案。缺少某类工具证据、参考字段、私有 Skill 分发许可或评分模型连接时，创建前显示具体缺项，可显式改选可用的运行位置。[Benchmark 评估器选择](../../../src/app/api/experiments/route.ts)

## 一次 Trial 的时序

```mermaid
sequenceDiagram
    box A 机 · 平台
        participant P as 实验与评分服务
    end
    box B 机 · Harbor
        participant H as Trial 与被测 Agent
        participant V as Verifier 入口
        participant L as 普通评估器运行时
    end
    P->>H: 派发 Task 与冻结的逐项评估计划
    H->>H: 被测 Agent 作答一次
    H->>V: 进入验证，提供本次回答、轨迹和产物
    opt Benchmark Task
        V->>V: 运行原题包 Verifier，保存官方 reward 和日志
    end
    loop 每个选定的普通评估器
        alt 在 B 机直接执行
            V->>L: 交付该项的冻结配置和作答证据
            L->>L: 运行预置或自定义评估器
            L-->>V: 返回逐项分数、判定与证据
        else 回调 A 机
            V->>P: 提交评分请求与本次证据引用
            P-->>V: 返回回执 ID
            P->>P: 证据就绪后运行指定评估器
            V->>P: 按回执 ID 查询，等待终态
            P-->>V: 返回该项结果与回执
        end
    end
    V-->>H: 归档官方结果及逐项明细
    H->>P: 回传本次 Trial，导入 B 机评分并核对 A 机回执
```

### B 机直接运行预置和自定义评估器

将当前评分引擎中的取数、评分和结果持久化解耦。A 机和 B 机共享规则、Prompt 组装和输出校验实现。B 机通过版本固定的评估运行时接收显式输入，返回与普通实验相同的结构化输出。现有实现依赖 Prisma、平台模型连接或专用运行服务的部分需要逐类适配。[现有评分分派与上下文](../../../src/lib/engine/experiment/run-experiment.ts) · [带 Skills 的运行时](../../../src/lib/engine/evaluation/custom-evaluator-runtime.ts)

| 评估器 | B 机 Verifier 的输入与运行条件 |
|---|---|
| 预置规则、LLM 与轨迹类 | 按版本加载规则或 Judge 实现，读取有效答案、同次回答、工具目录及实际调用。依赖平台专属数据的规则须先定义可导出的上下文。 |
| 自定义 Prompt | 注入冻结的 Prompt、评分点、模型引用和验证阶段专用的模型连接，复用现有输出解析。 |
| 带 Skills 的自定义评估器 | 在与被测 Agent 隔离的评估环境内启动评估 Agent，按摘要加载获准分发的冻结 Skill，预检工具、依赖和凭据，并分别记录作答和评估链路。 |

预检按题包、harness、评估器版本和运行位置匹配能力。B 机返回评估器版本、运行时摘要、状态、可空分数、判定、评分点、证据及错误。平台核对这些字段与冻结清单的一致性，保留实际运行位置。B 机项初始化失败时标记该项失败；改在 A 机评分需要显式选择。

### 在 Verifier 等待评分前交付证据

B 机直接评分需要在验证开始时取得可读的 Trial 证据。优先从执行端已收集的回答、ATIF 或原生 OTLP 构造只读评估输入，注明证据完整度与 Trial 身份。只有平台侧可解析的会话引用，需要受权解析并交付证据后才能开放相应 B 机轨迹评估器。

对于 A 机回调项，当前 Harbor 客户端在 `harbor run` 返回后收集并上传轨迹；普通评分引擎要求最新 Attempt 的证据状态为 `ready`。沿用这个上传时点，会让 Verifier 和平台互相等待。仓库固定的 Harbor 0.27.0 在单步 Trial 中先同步 Agent 输出、收集产物，再触发 `VERIFICATION_START` 并执行 Verifier。建议让客户端加载作业插件，在这个事件中按 Trial ID 提交已收集的证据。[固定的 Harbor 版本](../../../services/executor/src/environment/benchmark-runtime.cjs) · [当前客户端归档与上传时点](../../../services/executor/src/harbor-backend.cjs)

ATIF 轨迹复用现有转换与上传能力，原生 OTLP 复用相应采集入口，企业版通过会话与请求标识解析所属主 Trace。平台核对用户、执行客户端、运行身份及当前 Attempt，确认主 Trace 与所需证据可读，再写入 Case 的 `executionId`、`taskId`、`actualOutput`，并将 Attempt 标记为 `ready`。上传已接收和评分证据就绪是两个独立状态。网络延迟期间 Verifier 可查询“等待证据”；超时则记录原因。首版按真实 Trial 验证的 Agent 与评估器组合开放，尤其要区分“确实未调用工具”和“未采集工具调用”。[普通 Case 绑定](../../../src/lib/engine/experiment/trace-generation.ts) · [已有 Harbor 轨迹交付](../../../services/executor/src/harbor-traces.cjs)

### A 机回调项的评分复用

对计划中指定在 A 机执行的项，Verifier 执行两个操作：**提交评分**领取或取回当前回执，**查询回执**读取进度或终态。平台从派题记录解析所属用户、Case 和冻结的评估计划。回调凭据限制在当前 Attempt，评分模型凭据由平台保管。Verifier 断线后以同一身份续查，可避免长时间占用一个 HTTP 请求。

证据就绪后，由平台调用现有 `evaluateEvalExperimentCase`，传入该 Case 中指定在 A 机执行的评估器列表及 `settleExperiment: false`。这个入口已经支持按 Case 调度多个评估器、等待完成并返回结构化结果，Benchmark 的补充评估也在使用它。[普通评分引擎](../../../src/lib/engine/experiment/run-experiment.ts) · [已有调用实例](../../../src/lib/benchmark/experiment-lifecycle.ts)

| 所选评估器 | 平台复用的执行方式 |
|---|---|
| 预置确定性、LLM、工具与轨迹类 | 按现有评估器 ID 分派。结果类读取最终回答和有效参考答案；轨迹类读取本次主 Trace、交互及 Case 冻结的工具目录。沿用评估器已有的适用性和缺失证据规则。 |
| 自定义 Prompt | 从实验快照解析 Prompt、评分点、模型引用与运行配置，沿用现有 Judge。 |
| 带 Skills 的自定义评估器 | 在平台侧启动评估 Agent，加载被冻结的 Skill 文件，沿用现有超时、重试和评估链路记录。结果页分别关联被测 Agent 的执行链路与评估 Agent 的链路。 |

## 评分结果回到实验

普通实验以 `ExperimentEvalResult` 的 **Case × 评估器** 结果行为准。B 机项由平台校验 Trial 归档后逐项导入；A 机项由平台评分引擎直接写入 `status`、`score`、`verdict`、`summary`、评分点、证据和错误。A 机回执引用对应结果行。普通数据集 Task 可将有效分项写入 Harbor 数值 reward；Benchmark 保留题包原始 reward，普通评估器的输出单独保存为验证明细。Trial 完成回调核对运行身份和回执，再更新执行进度。普通实验页面沿用已有评分、人工复核与汇总口径。[结果模型](../../../prisma/schema.prisma) · [统一评分输出](../../../src/lib/evaluators/eval-output.ts)

例如两个评估器分别得到 80、90 分，第三个超时。平台保存两个有效分数和一条失败记录，Harbor 明细保留三项终态。若三项都无有效分数，现有 Harbor 接收器仍要求非空数值奖励。建议为普通 Task 约定单独的传输指标 `receipt_ack=1`，仅表达“Verifier 已归档所选各项的终态”。平台只从评估结果行汇总质量分数。此约定通过全项失败与全项不适用两类样本验收。[现有数值奖励校验](../../../services/harbor/benchmark.py)

### 重试、取消与恢复

| 场景 | 状态与处理 |
|---|---|
| 并发提交或回执响应丢失 | 按当前 Attempt 唯一保存回执，校验 Trial ID 与冻结计划摘要。事务领取成功者触发评分，后续相同请求取回同一回执。身份或摘要冲突时拒绝。现有评分入口会重置结果行，因此幂等检查必须发生在调用入口之前。 |
| B 机评分结果重复上传 | 按运行类型、Attempt 或 Case Run、Trial、评估器 ID 与版本幂等导入，相同摘要返回原结果，冲突摘要拒绝。执行机暂存已完成分项，回传重试只补交归档。官方评分成功、普通 Judge 失败时分别保留各自状态。 |
| 平台在评分中重启 | 普通实验建议增加与 `ExperimentTraceAttempt` 一对一的持久化回执，Benchmark 按本次 `BenchmarkCaseRun` 关联，记录 Trial ID、计划与证据摘要、评分领取与完成状态、逐项结果引用、最终回传状态。恢复时对账已落库的终态项；运行中且外部 Judge 完成情况未知的项单独显示待恢复，避免盲目重发产生重复计费。 |
| Trace 已就绪，评分或回传还在进行 | `ready` 仅表示评分证据可用。实验收敛同时检查评估器终态和 Trial 回传状态。回传失败时保留已写入的有效分数，单独显示运行回传异常。 |
| 取消或 Case 重跑 | 取消通过现有实验取消机制传给执行端和平台评分任务。重跑分配新 Attempt；提交、结果写入和最终回传都检查当前 Attempt。旧 Trial 的迟到请求不能覆盖新结果。 |
| 用户主动单项重评 | 按冻结的位置和证据发起单项重评。A 机项复用现有入口；B 机项需保留所需证据、运行时与 Skill 摘要以支持仅重放评分。依赖已销毁工作区时提示重新执行 Case。首次 Trial 的回执保存当时的结果摘要，以便追溯。 |

普通实验现有运行与重跑入口都会在生成 Trace 后启动评分。Harbor 模式应将首次评分触发权交给 Verifier，运行和重跑入口只负责派发与收尾。作答、验证和外层命令分别预算时限，外层需覆盖准备、作答、证据入库、Judge 执行与结果回传。[普通实验启动](../../../src/app/api/experiments/[id]/run/route.ts) · [Case 重跑](../../../src/app/api/experiments/[id]/cases/[caseId]/retry/route.ts) · [单项重评](../../../src/app/api/experiments/[id]/results/[resultId]/retry/route.ts)

## 验收

1. **验证数据边界。** 选择历史版本 Case 并覆盖参考答案。核对 Task 中指令原文及摘要、相应评分位置读到的有效答案，并确认作答沙箱无参考答案、评估私有 Skills 或评分凭据。
2. **跑通正常路径。** 同一 Case 同时选择预置轨迹、自定义 Prompt、带 Skills 自定义评估器。一次 Trial 产生一份可打开的作答 Trace 和三条独立结果。记录每种 harness 在验证开始时实际可读的证据。
3. **验证重复与恢复。** 重复提交评分、在查询和最终回传时断线。确认作答一次、每个评估器仅按自身重试策略运行，查询恢复后能取回同一回执。平台重启后已完成项继续可读。
4. **验证失败与隔离。** 覆盖轨迹缺失、部分评估器失败、全项无分、执行取消、旧 Trial 迟到。区分质量零分、证据缺失、评分失败和回传异常，并确认旧结果无法覆盖新尝试。
5. **验证普通实验入口。** 从新建、同配置实验、追加 Case、Case 重跑及单项重评分别进入，检查冻结配置、Attempt 归属及评分次数。若实施时新增回执表，按仓库升级约定在含历史记录的 SQLite 副本上验证结构同步与重复启动。
6. **验收 Benchmark 的 B 机直接评分。** 先对冻结的官方 Task 单独运行 Verifier 取得基准，再在同一作答产物上加一个 B 机预置评估器和一个 B 机自定义评估器，核对官方原始指标及判定一致。屏蔽 A 机评分接口并保留结果上传、所需模型连接，验证两项普通评估仍能完成且具有 B 机运行证据。覆盖追加项超时、重复回传和旧平台补评流程，核对官方分数保留、没有重复 Judge 调用。
7. **验收混合运行位置。** 普通 Task 和 Benchmark Task 各运行一次，分别选择 B 机规则和 A 机带 Skills 的 Judge，验证作答一次、按清单各评分一次、两个结果可追溯至同一 Trial。另以 B 机获准运行的私有 Skill 验证快照、工具和评分凭据仅在验证阶段可用。
