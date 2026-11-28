# Harbor 可靠性实验（平台侧）· 需求设计

> 需求见 [phase1](phase1-requirements-analysis.md)。客户端协议见 [Harbor 评测链路的可靠性扰动](../harbor-reliability-perturbation.md)。

## 1. 总体

可靠性实验就是一个 Benchmark 实验，只是带上了冻结的可靠性配置。不新增实验类型，也不新增调度器。**每个运行槽位对应一个 ExperimentCase**，槽位由"数据集用例 × 条件 × 第几次重复"确定。派题、执行、接收、评测都沿用现有链路，只在三处加字段：

```mermaid
flowchart LR
    W[向导：可靠性配置] --> C[创建：每个槽位一个 ExperimentCase<br/>reliabilityCondition / reliabilityRepeat]
    C --> D[orchestrator 派题<br/>dispatch-bundle --reliability]
    D --> X[客户端：沙箱内扰动 + 证据]
    X --> R[evaluation-scheduler 接收<br/>receive-bundle 返回 reliabilityEvidence]
    R --> E[BenchmarkCaseRun.reliabilityEvidenceJson<br/>证据文件 → BenchmarkEvaluationArtifact kind=reliability]
    E --> M[读取时计算指标<br/>reliability-metrics.ts]
    M --> UI[实验详情：可靠性区块]
```

## 2. 为什么每个槽位是一个用例

| 备选 | 结论 |
|------|------|
| 一个用例下挂多个 Run，每个 Run 带条件 | 不可行。`ExperimentEvalResult` 以 `(caseId, evaluatorId)` 为唯一键，重试时 upsert 覆盖，多个 Run 的结果会互相覆盖 |
| 复用 `ExperimentGroup` 表示条件 | 不采用。分组表示对比实验的 A/B 两组，界面和配对逻辑都假定固定两组 |
| 复用 `ExperimentCase.faultInjectionType` | 不采用。它是 FI 的故障模式 ID，语义不同；混用会让 FI 的列表和评估器误认这些用例 |
| **每个槽位一个用例，条件和重复序号用独立的列** | **采用**。评测结果、重试、进度、筛选都按用例进行，不需要改动 |

## 3. 数据模型

全部是允许为空的新增字段，由启动流程自动同步，不需要手工迁移。

```prisma
model ExperimentCase {
  // …现有字段
  /// Harbor 可靠性实验的运行条件：'normal' 或扰动名（如 'tool-timeout'）；null = 非可靠性用例
  reliabilityCondition String?
  /// 同一数据集用例、同一条件下的第几次重复（从 1 开始）；非可靠性用例为 null
  reliabilityRepeat    Int?

  @@index([experimentId, reliabilityCondition])
}

model BenchmarkCaseRun {
  // …现有字段
  /// 客户端回传的证据摘要（run.json 的 reliabilityEvidence，再加 failedChecks），非可靠性 Run 为 null
  reliabilityEvidenceJson String?
}
```

可靠性配置放在已有的 JSON 字段里，不新增列：

```jsonc
// BenchmarkExperimentBinding.runConfigJson 与 Experiment.configSnapshotJson.runConfig
{
  "platform": "opencode", "agent": "build", "model": "…", "timeoutSeconds": 900,
  "reliability": {
    "catalogVersion": "sha256:…",          // 创建时扰动目录的摘要
    "conditions": ["tool-timeout", "text-envelope"],
    "baselineRepeats": 2,
    "perturbedRepeats": 1,
    "perturbTools": ["*"],
    "maxInjections": 1,
    "classes": { "tool-timeout": "FAULT", "text-envelope": "STRUCT" }   // 冻结的条件 → 大类
  }
}
```

同一个实验里，`(datasetCaseId, reliabilityCondition, reliabilityRepeat)` 唯一。这一点由创建逻辑保证，不加数据库约束：现有的 `@@unique([experimentId, taskId, groupId])` 不涉及这几列。

## 4. 条件目录

扰动目录只有一份来源：客户端包里的 Python 注册表 `services/harbor/reliability/hook/perturbations`。为此 `benchmark.py` 新增子命令 `reliability-catalog`，输出：

```json
{"version": "sha256:…", "conditions": [{"name": "tool-timeout", "class": "FAULT", "classLabel": "api 运行异常",
  "summary": "…", "hook": "tool.before"}]}
```

- 平台通过 `harborCommand(['reliability-catalog'])` 读取目录，并按 `version` 缓存。向导展示的目录、创建时的校验和冻结的 `classes`，都来自这里。
- `version` 是条件名、大类和规则字段的摘要。只要目录变了，摘要就会变。
- 只列出 `cli = true` 的条件；prompt 类不列出，因为 OpenCode v2 bridge 还不支持。

## 5. 创建

现有 `POST /api/experiments` 的 Benchmark 分支接收 `benchmark.runConfig.reliability`：

```jsonc
{ "enabled": true, "conditions": ["tool-timeout"], "baselineRepeats": 2, "perturbedRepeats": 1,
  "perturbTools": ["*"], "maxInjections": 1 }
```

`createBenchmarkExperiment` 的校验规则：

| 规则 | 错误码 |
|------|--------|
| 数据集的 `adapterKey` 必须是 `harbor`，并且 `harborAgentForTarget(platform, agent)` 映射到 `opencode-host.*` | `RELIABILITY_AGENT_UNSUPPORTED`（400） |
| 条件非空、不重复，且都在当前目录中 | `RELIABILITY_CONDITION_INVALID`（400） |
| `baselineRepeats` ≥ 1，`perturbedRepeats` ≥ 1，`maxInjections` ≥ 1，均为整数 | `RELIABILITY_CONFIG_INVALID`（400） |
| `perturbTools` 是 `["*"]`，或者是不重复的工具名 | `RELIABILITY_CONFIG_INVALID`（400） |
| 槽位总数 = 选中题数 × (`baselineRepeats` + 条件数 × `perturbedRepeats`)，不超过 `benchmarks.reliability.maxSlots`（默认 2000，在 `config/benchmark/platform.yaml` 中配置） | `RELIABILITY_SLOTS_EXCEEDED`（400） |

在同一个事务里，每个选中的数据集用例 × 每个槽位：

- 创建一个 `ExperimentCase`。`input`、`datasetInput`、`caseValuesJson` 和普通 Benchmark 用例相同，另外写入 `reliabilityCondition` 和 `reliabilityRepeat`；
- 创建一个 `BenchmarkCaseRun`，用 `ordinal` 排列：同一道题的各槽位排在一起，正常运行排在前面；
- `expectedCaseCount` 填槽位总数。

不开可靠性时，代码路径和现在完全相同。

## 6. 派题

`orchestrator.ts` 准备 Run 时：

- 如果用例有 `reliabilityCondition`，`dispatch-bundle` 加上 `--reliability '{"condition":…, "perturbTools":…, "maxInjections":…}'`。其中 `perturbTools` 和 `maxInjections` 取自冻结的 `runConfig.reliability`；
- `AgentTaskEnvelope.agentConfig` 增加 `reliability`（内容同上）。这样这些字段会进入 `taskDigest`，派发记录里能看到本次运行的条件；
- 派题之前检查执行客户端上报的能力。客户端环境检查（`services/executor/src/environment/datasets/harbor.cjs` 的 `inspectHarbor`）新增一项 `reliability`：客户端运行时里有 `services/harbor/reliability/` 且支持挂载运行的 OpenCode（`hostOpenCode`）时为 true。为 false 时，环境准备阶段就提示，Run 进入 `blocked`，错误码为 `RELIABILITY_CLIENT_UNSUPPORTED`。这样不用等客户端作答时才报错。

## 7. 接收与证据

**`receive-bundle`**：输出里增加 `reliabilityEvidence`，取自 `run.json`，并附上 `received/submission/reliability/summary.json` 里的 `failedChecks`。请求里有 `reliability`、提交物里却没有证据时，`receive` 报错。

**`persistTrialResult`**：

- 把 `reliabilityEvidence` 写入 `BenchmarkCaseRun.reliabilityEvidenceJson`；
- 把 `received/submission/reliability/` 下的 `summary.json` 和 `hooks.jsonl` 登记为 `BenchmarkEvaluationArtifact`，`kind = 'reliability'`。做法和现有的 `verifier` 证据相同，查看、下载和权限都复用现有接口；
- `ExperimentEvalResult`（`benchmark:harbor`）不变：仍然只表示"这次运行答对没有"。

**作答失败**：如果作答失败、没有提交物，`reliabilityEvidenceJson` 为 null。指标计算时，这个运行按"未接纳"统计。

## 8. 指标计算

新增 `src/lib/benchmark/reliability-metrics.ts`，在读取时计算，不落库。这样数据只有一份来源，口径调整后，旧实验也会自动按新口径计算。

**输入**：实验的全部可靠性用例。每个用例取它最新的一次 Run，也就是没有被重试取代的那次（判断方式与现有结果服务相同），由此得到：

```ts
type SlotRecord = {
  datasetCaseId: string
  condition: string          // 'normal' | 扰动名
  repeat: number
  accepted: boolean          // Harbor 评测 completed
  correct: boolean | null    // reward === 1（accepted 时有值）
  evidence: { strict: boolean; decided: number; applied: number; modelFeedbackConfirmed: number;
              failedChecks: { check: string; detail: string }[] } | null
}
```

**输出**（各字段的口径见 phase1 第 5 节）：

```ts
type ReliabilitySummary = {
  config: FrozenReliabilityConfig
  conditions: Array<{
    name: string; class: 'FAULT' | 'STRUCT'; slots: number; accepted: number; accuracy: number | null
    counted: number                                   // 计入鲁棒性的运行数（扰动条件）
    excluded: Record<'not_accepted' | 'hook_failed' | 'not_applied' | 'feedback_unconfirmed', number>
    tasks: number; baseline: number | null; perturbed: number | null; ratio: number | null; reason: string | null
  }>
  metrics: {
    FAULT: MetricValue; STRUCT: MetricValue; R_AGG: MetricValue; OUTC: MetricValue
  }
}
type MetricValue = { value: number | null; observed: number; required: number; reason: string | null }
```

**不计入原因的判定顺序**：

1. 未接纳；
2. `failedChecks` 中有"bridge never lost the hook service"，记为 hook 失效；
3. `applied` = 0，记为没有实际命中；
4. `modelFeedbackConfirmed` < `applied`，或其余检查未通过，记为模型未读到。

**测试**：给定一组 `SlotRecord`，覆盖以下情况，期望值与 lab 的 Python 实现对同一组数据的计算结果一致：

- B_k = 0；
- 只有扰动运行、没有正常对照；
- 某个大类没有运行；
- 正常运行只跑了 1 次，此时 OUTC 无值。

## 9. API

**`GET /api/benchmark/v1/experiments/[experimentId]`**：

- 响应增加 `reliability: ReliabilitySummary | null`，非可靠性实验为 null；
- 用例行增加 `reliability: { condition, repeat, evidence } | null`；
- 新增查询参数 `condition`，按条件筛选用例。取值必须是该实验冻结配置中的条件或 `normal`，否则返回 400 `CASE_CONDITION_FILTER_INVALID`。

**`GET /api/benchmark/reliability/catalog`**（新增）：返回第 4 节的目录，供向导使用。需要登录，不区分项目。

**`POST /api/experiments`**：Benchmark 分支接收 `runConfig.reliability`，见第 5 节。

现有的单用例重试接口不需要改：重试会为同一个用例新建 Run，条件随用例保留。

## 10. 界面

**向导"配置作答"步骤**：Agent 是本机 OpenCode 时，显示"可靠性扰动"区块：

- 开关；
- 条件多选，按大类分组，每个条件显示一行说明；
- 正常重复次数、扰动重复次数；
- 高级选项：目标工具、干预次数；
- 运行总数的实时计算，例如"5 题 × (2 + 3×1) = 25 次运行"，超过上限时提示。

选了其他 Agent 时，区块显示为禁用，并说明"当前只支持本机 OpenCode"。

**实验详情**：在现有结果概览下方加"可靠性"区块：

- 指标卡片：R·AGG、FAULT、STRUCT、OUTC。缺失时显示原因；样本数不足时加 † 并给出说明；
- 按条件的明细表：条件、大类、运行数、计入数、正确率、B、A、r，以及不计入原因的分布（点击可以跳到对应筛选）；
- 用例表新增"条件""重复"两列和证据标记（合格、不合格并附原因、无证据），并支持按条件筛选。

**用例详情**：在证据区增加"可靠性证据"卡片，内容包括：

- 条件、决定数、施加数、模型确认数；
- 未通过的检查项；
- `hooks.jsonl` 和 `summary.json` 的查看与下载入口，复用现有的归档查看组件。

## 11. 兼容与边界

- 旧实验、不开可靠性的实验：新字段都是 null，接口返回 `reliability: null`，界面不显示可靠性区块。
- 扰动目录升级以后，已创建实验的冻结配置不变。重新查看旧实验时，指标按冻结的 `classes` 计算，不读取新目录。
- `dispatch-bundle` 和 `receive-bundle` 都在平台侧运行，和平台代码一起升级。旧版客户端会忽略请求里的 `reliability`，按普通方式作答；这时提交物里没有证据，`receive` 会拒收并提示"客户端不支持可靠性扰动，请升级"。第 6 节的能力检查通常在派题前就能拦住这种情况，这里是兜底。
- 证据文件的大小受现有 `answer.zip` 32 MB 上限约束。`hooks.jsonl` 很大时整个提交会被拒收，这时提示减少干预次数。

## 12. 文档

- 公开文档：`docs/zh/how-to/evaluation/experiments.md` 增加"可靠性实验"一节，`docs/zh/reference/evaluation/benchmark-protocol.md` 补充平台字段，英文版同步。
- 解释文档：`docs/zh/explanation/reliability/agent-ras/navigation.md` 登记。
