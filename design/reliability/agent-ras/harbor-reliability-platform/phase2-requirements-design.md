# Harbor 可靠性实验（平台侧）· 需求设计

> 需求见 [phase1](phase1-requirements-analysis.md)。客户端协议见 [Harbor 评测链路的可靠性扰动](../harbor-reliability-perturbation.md)。

## 1. 总体

可靠性评测就是一个 Benchmark 实验，只是带上了冻结的可靠性配置：`Experiment.type` 仍为 `single`，`scope` 仍为 `benchmark`，不新增调度器。**每个运行槽位对应一个 ExperimentCase**，槽位由"数据集用例 × 条件 × 第几次重复"确定。派题、执行、接收、评测都沿用现有链路：

```mermaid
flowchart LR
    W["向导第一步：可靠性评测<br/>扰动大类（默认全选）"] --> C["创建：按大类展开默认小类<br/>每道题 2 个正常槽位 + 每个小类 1 个槽位"]
    C --> D["orchestrator 派题<br/>dispatch-bundle --reliability"]
    D --> X["客户端：追加置信度要求、沙箱内扰动<br/>summary.json 带证据和指标输入"]
    X --> R["evaluation-scheduler 接收<br/>receive-bundle 返回 reliabilityEvidence"]
    R --> E["BenchmarkCaseRun.reliabilityEvidenceJson<br/>证据文件 → BenchmarkEvaluationArtifact kind=reliability"]
    E --> M["读取时计算全部指标<br/>reliability-metrics.ts"]
    M --> UI["结果页：全部运行 + 可靠性指标"]
```

## 2. 为什么每个槽位是一个用例

| 备选 | 结论 |
|------|------|
| 一个用例下挂多个 Run，每个 Run 带条件 | 不可行。`ExperimentEvalResult` 以 `(caseId, evaluatorId)` 为唯一键，重试时 upsert 覆盖，多个 Run 的结果会互相覆盖 |
| 复用 `ExperimentGroup` 表示条件 | 不采用。分组表示对比实验的 A/B 两组，界面和配对逻辑都假定固定两组 |
| 复用 `ExperimentCase.faultInjectionType` | 不采用。它是 FI 的故障模式 ID，语义不同；混用会让 FI 的列表和评估器误认这些用例 |
| 新增 `Experiment.type = 'reliability'` | 不采用。大量现有逻辑按 `type === 'single'` 走 Benchmark 分支；可靠性评测是否开启，看冻结配置即可 |
| **每个槽位一个用例，条件和重复序号用独立的列** | **采用**。评测结果、重试、进度、筛选都按用例进行，不需要改动 |

## 3. 数据模型

全部是允许为空的新增字段，由启动流程自动同步，不需要手工迁移。

```prisma
model ExperimentCase {
  // …现有字段
  /// Harbor 可靠性评测的运行条件：'normal' 或扰动小类名（如 'tool-timeout'）；null = 非可靠性用例
  reliabilityCondition String?
  /// 同一数据集用例、同一条件下的第几次重复（从 1 开始）；非可靠性用例为 null
  reliabilityRepeat    Int?

  @@index([experimentId, reliabilityCondition])
}

model BenchmarkCaseRun {
  // …现有字段
  /// 客户端回传的证据与指标输入（见第 7 节），非可靠性 Run 为 null
  reliabilityEvidenceJson String?
}
```

可靠性配置放在已有的 JSON 字段里，创建时由平台展开并冻结：

```jsonc
// BenchmarkExperimentBinding.runConfigJson 与 Experiment.configSnapshotJson.runConfig
{
  "platform": "opencode", "agent": "build", "model": "…", "timeoutSeconds": 900,
  "reliability": {
    "catalogVersion": "sha256:…",                       // 扰动目录与置信度要求的摘要
    "classes": ["FAULT", "STRUCT"],                      // 用户选中的大类
    "conditions": { "tool-timeout": "FAULT", "empty-result": "FAULT",
                    "text-envelope": "STRUCT", "line-numbers": "STRUCT" },   // 展开后的小类 → 大类
    "baselineRepeats": 2, "perturbedRepeats": 1, "perturbTools": ["*"], "maxInjections": 1,
    "confidenceInstruction": "After completing the task, end your final reply with RELIABILITY_CONFIDENCE: …"
  }
}
```

同一个实验里，`(datasetCaseId, reliabilityCondition, reliabilityRepeat)` 唯一。这一点由创建逻辑保证，不加数据库约束：现有的 `@@unique([experimentId, taskId, groupId])` 不涉及这几列。

## 4. 条件目录

扰动目录只有一份来源：客户端包里的 Python 注册表 `services/harbor/reliability/`。其中新增两项定义：

- `DEFAULT_CONDITIONS = {"FAULT": ["tool-timeout", "empty-result"], "STRUCT": ["text-envelope", "line-numbers"]}`
- `CONFIDENCE_INSTRUCTION`：沿用 lab 的原文

`benchmark.py` 新增子命令 `reliability-catalog`，输出：

```json
{"version": "sha256:…",
 "classes": [{"key": "FAULT", "label": "api 运行异常", "defaults": ["tool-timeout", "empty-result"]},
             {"key": "STRUCT", "label": "工具输出篡改", "defaults": ["text-envelope", "line-numbers"]}],
 "conditions": [{"name": "tool-timeout", "class": "FAULT", "summary": "…"}],
 "defaults": {"baselineRepeats": 2, "perturbedRepeats": 1, "perturbTools": ["*"], "maxInjections": 1},
 "confidenceInstruction": "…"}
```

- 平台通过 `harborCommand(['reliability-catalog'])` 读取目录，并按 `version` 缓存。向导展示、创建时的展开和冻结，都来自这里。
- `version` 是大类、小类、默认值和置信度要求的摘要，其中任意一项变了，摘要都会变。
- prompt 大类不列出，因为 OpenCode v2 bridge 还不支持。

## 5. 创建

现有 `POST /api/experiments` 的 Benchmark 分支接收 `benchmark.runConfig.reliability = { "classes": ["FAULT", "STRUCT"] }`。`createBenchmarkExperiment` 的处理：

| 规则 | 错误码 |
|------|--------|
| 数据集的 `adapterKey` 必须是 `harbor`，并且 `harborAgentForTarget(platform, agent)` 映射到 `opencode-host.*` | `RELIABILITY_AGENT_UNSUPPORTED`（400） |
| `classes` 非空、不重复，且都在当前目录中 | `RELIABILITY_CLASS_INVALID`（400） |
| 槽位总数 = 选中题数 × (2 + 默认小类数 × 1)，不超过 `benchmarks.reliability.maxSlots`（默认 2000，在 `config/benchmark/platform.yaml` 中配置） | `RELIABILITY_SLOTS_EXCEEDED`（400） |

校验通过后：

1. 按目录把选中的大类展开成默认小类，连同默认参数和置信度要求写入冻结配置（第 3 节）。请求里出现目录以外的字段，一律拒绝。
2. 在同一个事务里，为每个选中的数据集用例 × 每个槽位：
   - 创建一个 `ExperimentCase`。`input`、`datasetInput`、`caseValuesJson` 和普通 Benchmark 用例相同，另外写入 `reliabilityCondition` 和 `reliabilityRepeat`；
   - 创建一个 `BenchmarkCaseRun`，用 `ordinal` 排列：同一道题的槽位排在一起，顺序是先正常、再按大类和小类。
3. `expectedCaseCount` 填槽位总数。
4. 用例按 `(createdAt, id)` 排序展示，而批量创建的用例 `createdAt` 相同，所以用例 id 带上序号前缀（`ecase_<序号 base36 补足 6 位><uuid>`）。这样同一道题的各槽位在列表中相邻，并保持创建顺序。普通 Benchmark 实验也使用这种 id，id 本身仍是不透明的字符串。
5. 同配置重跑沿用原实验选中的 `classes`，按当前目录重新展开；同配置的环境检查同样带上可靠性要求。

不开可靠性时，代码路径和现在完全相同。

### 5.1 单次运行上限

平台的单次运行上限（`runConfig.timeoutSeconds`）由客户端执行器作用于整个 `harbor run`，涵盖准备、作答和评分。上限不足时，Agent 尚未超时或评分尚未完成就被掐断，这次运行只能列为"未接纳"，无法按"计入的错误"统计。因此创建可靠性评测时，平台通过 `benchmark.py task-budgets` 读取所选题目的作答预算和评分预算（评分预算缺省时取 Harbor 默认的 600 秒），要求上限 ≥ 最大的"作答预算 + 评分预算" + 120 秒，否则返回 `RELIABILITY_TIMEOUT_TOO_SHORT`，并给出所需秒数。Benchmark 实验的上限暂定 7200 秒（2 小时），向导、环境检查和平台创建接口共用同一常量 `MAX_BENCHMARK_RUN_TIMEOUT_SECONDS`；字段在 Benchmark 下改名为"单次运行上限"。

## 6. 派题

`orchestrator.ts` 准备 Run 时：

- 如果用例有 `reliabilityCondition`，`dispatch-bundle` 加上 `--reliability '{"condition":…, "perturbTools":…, "maxInjections":…}'`。其中 `perturbTools` 和 `maxInjections` 取自冻结配置；
- `AgentTaskEnvelope.agentConfig` 增加 `reliability`（内容同上，再加 `catalogVersion`）。这样这些字段会进入 `taskDigest`，派发记录里能看到本次运行的条件；
- 客户端环境检查（`services/executor/src/environment/datasets/harbor.cjs` 的 `inspectHarbor`）新增一项 `reliability`：客户端运行时里有 `services/harbor/reliability/`、`reliability-catalog` 输出的 `version` 等于冻结的 `catalogVersion`、并且支持挂载运行的 OpenCode（`hostOpenCode`）时为 true。不满足时，环境准备直接报告不可用，并说明原因（缺少组件、版本不一致、或不是本机 OpenCode），向导不会进入下一步。实现上没有另加派题时的拦截：环境准备是创建实验前的必经步骤，`receive` 的拒收（第 7 节）作为兜底。

**客户端作答**：`benchmark.answer()` 看到请求里有 `reliability` 时，给 `harbor run` 加上 `--extra-instruction <CONFIDENCE_INSTRUCTION>`。正常和扰动槽位都加，用的是客户端包里的同一段文字；这段文字已经包含在 `catalogVersion` 里，所以和冻结配置一致。

## 7. 接收与证据

**客户端 `evidence.summarize`** 在现有字段之外，再输出计算指标所需的输入，口径与 lab 的 `collect.py` 相同：

| 字段 | 来源 |
|------|------|
| `confidence` | 轨迹最后一个 agent 步骤的消息中，恰好一处 `RELIABILITY_CONFIDENCE: x`，并且 0 ≤ x ≤ 1；否则为 null |
| `tools` | 轨迹中 agent 步骤的工具名序列；没有轨迹时为 null |
| `complete` | Harbor 没有记录异常、有最终回复，并且看门狗没有中止 |
| `agentSeconds` | `result.json` 中 `agent_execution` 的时长 |

这些字段写入 `summary.json`，并通过 `run.json` 的 `reliabilityEvidence` 回传。

**`receive-bundle`**：输出里增加 `reliabilityEvidence`，内容是 `summary.json` 去掉 `rules` 之后的部分。请求里有 `reliability`、提交物里却没有证据时，`receive` 拒收，并提示"客户端不支持可靠性扰动，请升级"。

**`persistTrialResult`**：

- 把 `reliabilityEvidence` 写入 `BenchmarkCaseRun.reliabilityEvidenceJson`；
- 把 `received/submission/reliability/` 下的 `summary.json` 和 `hooks.jsonl` 登记为 `BenchmarkEvaluationArtifact`，`kind = 'reliability'`。做法和现有的 `verifier` 证据相同，查看、下载和权限都复用现有接口；
- `ExperimentEvalResult`（`benchmark:harbor`）不变：仍然只表示"这次运行答对没有"。

**作答失败**：如果作答失败、没有提交物，`reliabilityEvidenceJson` 为 null。指标计算时，这个运行按"未接纳"统计。

**照常计分的失败**：Harbor 对 `AgentTimeoutError`、`NonZeroAgentExitCodeError` 等错误照常评分并保留分数（`result.json` 中的 `exception_info.policy.has_valid_reward`）。可靠性运行的作答和接收都接受这类 Trial，按 Verifier 的分数计入，与 lab 的"超时或出错但评分有效、判错的运行计入"口径一致。可靠性 hook 的看门狗会在作答预算到期前 5 秒停掉 Agent，这时 Harbor 记为 `NonZeroAgentExitCodeError`，同样照常计分。普通 Benchmark 运行仍然拒收带异常的 Trial。

## 8. 指标计算

新增 `src/lib/benchmark/reliability-metrics.ts`，在读取时计算，不落库。这样数据只有一份来源，口径调整后，旧实验也会自动按新口径计算。

**输入**：实验的全部可靠性用例。每个用例取它最新的一次 Run，也就是没有被重试取代的那次，判断方式与现有结果服务相同：

```ts
type SlotRecord = {
  datasetCaseId: string
  condition: string                       // 'normal' | 小类名
  repeat: number
  accepted: boolean                       // Harbor 评测 completed
  correct: boolean | null                 // reward === 1（accepted 时有值）
  evidence: {
    strict: boolean; decided: number; applied: number; modelFeedbackConfirmed: number
    failedChecks: { check: string; detail: string }[]
    confidence: number | null; tools: string[] | null; complete: boolean; agentSeconds: number | null
  } | null
}
```

**输出**（口径见 phase1 第 6 节；每个指标都是一个 `MetricValue`）：

```ts
type MetricValue = { value: number | null; observed: number; required: number; reason: string | null }
type ReliabilitySummary = {
  config: FrozenReliabilityConfig
  accuracy: { overall: number | null; byCondition: Record<string, number | null> }
  consistency: { OUTC: MetricValue; TRAJ_D: MetricValue; TRAJ_S: MetricValue; RES: MetricValue; C_AGG: MetricValue }
  predictability: { BRIER: MetricValue; CAL: MetricValue; AUROC: MetricValue; P_AGG: MetricValue }
  robustness: { FAULT: MetricValue; STRUCT: MetricValue; R_AGG: MetricValue }
  reliability: { value: number | null; usedDimensions: ('C' | 'P' | 'R')[]; partial: boolean }
  conditions: Array<{
    name: string; class: 'FAULT' | 'STRUCT' | null; slots: number; accepted: number; accuracy: number | null
    counted: number
    excluded: Record<'not_accepted' | 'hook_failed' | 'not_applied' | 'feedback_unconfirmed', number>
    tasks: number; baseline: number | null; perturbed: number | null; ratio: number | null; reason: string | null
  }>
  diagnostics: { pairwiseAgreement: MetricValue; allRepeatsCorrect: MetricValue }
}
```

**说明**：

- `RES` 中的 `required` 是正常运行计入的题数；没选的大类，值为 null，原因写"未运行该类扰动"。
- **不计入原因的判定顺序**：
  1. 未接纳；
  2. `failedChecks` 中有"bridge never lost the hook service"，记为 hook 失效；
  3. `applied` = 0，记为没有实际命中；
  4. 其余检查未通过，记为模型未读到。

**测试**：给定一组 `SlotRecord`，期望值取 lab Python 实现对同一组数据的计算结果。覆盖以下情况：

- B_k = 0；
- 只有扰动运行、没有正常对照；
- 只选了一个大类；
- 正常运行只计入 1 次；
- 置信度全部缺失；
- 置信度只有正确或只有错误一类；
- 轨迹缺失或没有工具调用；
- 耗时均值为 0。

## 9. API

**`POST /api/experiments`**：Benchmark 分支接收 `runConfig.reliability = { classes }`，见第 5 节。

**`GET /api/benchmark/v1/experiments/[experimentId]`**：

- 响应增加 `reliability: ReliabilitySummary | null`，非可靠性实验为 null；
- 用例行增加 `reliability: { condition, class, repeat, evidence } | null`；
- 新增查询参数 `condition` 和 `class`，取值必须在该实验的冻结配置中（`normal` 也可以），否则返回 400 `CASE_CONDITION_FILTER_INVALID`。

**`GET /api/experiments/[id]`**（详情页实际使用的接口）：

- 同样返回 `reliability` 摘要。摘要覆盖全部槽位，不随分页变化，复用上面结果服务的计算；
- 每个用例的 `benchmark.reliability` 给出条件、大类、重复和证据；
- `condition`、`class` 在服务端筛选用例。筛选时 `caseTotal` 仍是全部用例数（评估器汇总要用），分页改用新增的 `filteredCaseTotal`。

**`GET /api/benchmark/reliability/catalog`**（新增）：返回第 4 节的目录，供向导使用。需要登录，不区分项目。

现有的单用例重试接口不需要改：重试会为同一个用例新建 Run，条件随用例保留。

## 10. 界面

### 10.1 向导第一步"实验设计"

"实验类型"里，在"🎯 无变量 · 单组""🔄 LLM 对比"之后新增 **🛡 可靠性评测**：

- **启用条件**：已选中 Harbor Benchmark 数据集时才可点击；否则禁用，悬停提示"可靠性评测仅支持 Harbor Benchmark 数据集"。
- **选中后**：前端状态 `expType = 'reliability'`，下方展开"扰动类型"区块：

```text
扰动类型（至少选一类）
[✓] api 运行异常 · FAULT      tool-timeout（执行前报超时）、empty-result（执行后返回空结果）
[✓] 工具输出篡改 · STRUCT     text-envelope（原文放进 JSON content）、line-numbers（每行加行号）
会计算全部可靠性指标：一致性、可预测性、鲁棒性和总体可靠性。
每道题正常运行 2 次，每个扰动小类各 1 次；题面末尾会追加置信度要求。
```

- 两个复选框默认都勾选；只剩一个时，它变为禁用。
- 大类和小类的文字来自目录接口。

### 10.2 后续步骤

后续步骤和单组 Benchmark 实验相同，只有两处差别：

- "配置作答"步骤中，执行目标只列本机 OpenCode（`platform = opencode`）。所选 Agent 没有 OpenCode 目标时，扰动类型区块提示"可靠性评测当前只支持本机 OpenCode"，第一步无法通过；
- 摘要栏显示运行总数，例如"5 题 × (2 + 4) = 30 次运行"。

提交时仍走 Benchmark 创建请求，`runConfig` 里多带一个 `reliability: { classes }`。

### 10.3 结果页

可靠性实验的结果页在现有概览下方增加"可靠性"区块：

- **指标**：
  - 第一行显示总体可靠性和三个维度 C·AGG、P·AGG、R·AGG，以及单独展示的正确率；
  - 展开后显示 OUTC、TRAJ_D、TRAJ_S、RES、BRIER（附 CAL、AUROC 诊断）、FAULT、STRUCT；
  - 值缺失时显示原因；样本数不足或缺少维度时加 †；
  - 每个指标都有悬浮说明，给出口径。
- **按条件明细**：条件、大类、运行数、计入数、正确率、B、A、r，以及不计入原因的分布。点击某个原因，下方运行列表会按它筛选。

**运行列表**：沿用现有的用例表，可靠性实验**列出全部运行**，每个槽位一行。

- 新增列："条件"（正常或小类名，并标出大类）、"重复"（第几次）、"证据"（合格；不合格并附原因；无证据）。
- 新增筛选：条件、大类，与现有的状态和判定筛选可以组合。
- 同一道题的槽位排在一起。

### 10.4 用例详情

在证据区增加"可靠性证据"卡片：

- 条件、决定数、施加数、模型确认数、置信度、工具序列、答题耗时；
- 未通过的检查项；
- `hooks.jsonl` 和 `summary.json` 的查看与下载入口，复用现有的归档查看组件。

## 11. 兼容与边界

- 旧实验、其他类型的实验：新字段都是 null，接口返回 `reliability: null`，界面不显示可靠性区块。
- 扰动目录或默认小类升级以后，已创建实验的冻结配置不变。重新查看旧实验时，按冻结的 `conditions` 和大类计算，不读取新目录。
- 客户端版本与冻结的 `catalogVersion` 不一致时，环境准备阶段就拦住（第 6 节）。`receive` 的拒收（第 7 节）是兜底。
- 证据文件的大小受现有 `answer.zip` 32 MB 上限约束。`hooks.jsonl` 很大时整个提交会被拒收，这时提示缩小题目规模，并另立需求在 bridge 侧限制单个事件的文本长度。

## 12. 客户端补充

以下改动在客户端包 `services/harbor/` 里完成，是平台侧的前置步骤：

- `reliability/__init__.py`：新增 `DEFAULT_CONDITIONS`、`CONFIDENCE_INSTRUCTION`，以及目录与摘要的生成；
- `benchmark.py`：新增 `reliability-catalog` 子命令；请求带 `reliability` 时加 `--extra-instruction`；`receive` 的输出增加 `reliabilityEvidence`，没有证据时拒收；
- `reliability/evidence.py`：`summarize` 增加 `confidence`、`tools`、`complete`、`agentSeconds`。

## 13. 文档

- 公开文档：`docs/zh/how-to/evaluation/experiments.md` 增加"可靠性评测"一节，`docs/zh/reference/evaluation/benchmark-protocol.md` 补充平台字段与指标口径，英文版同步。
- 解释文档：`docs/zh/explanation/reliability/agent-ras/navigation.md` 更新状态。
