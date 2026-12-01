# Harbor 可靠性实验（平台侧）· 需求设计

> 需求见 [phase1](phase1-requirements-analysis.md)。客户端协议见 [Harbor 评测链路的可靠性扰动](../harbor-reliability-perturbation.md)。

## 1. 总体

可靠性评测就是一个 Benchmark 实验，只是带上了冻结的可靠性配置：`Experiment.type` 仍为 `single`，`scope` 仍为 `benchmark`，不新增调度器。**每个运行槽位对应一个 ExperimentCase**，槽位由"数据集用例 × 条件 × 第几次重复"确定。派题、执行、接收、评测都沿用现有链路：

```mermaid
flowchart LR
    W["向导第一步：可靠性评测<br/>扰动大类（默认全选）与小类（每类默认两个）"] --> C["创建：校验并冻结所选小类<br/>每道题 2 个正常槽位 + 每个小类 1 个槽位"]
    C --> D["orchestrator 派题<br/>dispatch-bundle --reliability"]
    D --> X["客户端：沙箱内扰动<br/>summary.json 带证据和指标输入"]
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
    "catalogVersion": "sha256:…",                       // 扰动目录的摘要
    "classes": ["FAULT", "STRUCT"],                      // 用户选中的大类
    "conditions": { "tool-timeout": "FAULT", "empty-result": "FAULT",
                    "text-envelope": "STRUCT", "line-numbers": "STRUCT" },   // 所选小类 → 大类（此处为默认选择）
    "baselineRepeats": 2, "perturbedRepeats": 1, "perturbTools": ["*"], "maxInjections": 1
  }
}
```

同一个实验里，`(datasetCaseId, reliabilityCondition, reliabilityRepeat)` 唯一。这一点由创建逻辑保证，不加数据库约束：现有的 `@@unique([experimentId, taskId, groupId])` 不涉及这几列。

## 4. 条件目录

扰动目录只有一份来源：客户端包里的 Python 注册表 `services/harbor/reliability/`。其中新增默认小类的定义：

- `DEFAULT_CONDITIONS = {"FAULT": ["tool-timeout", "empty-result"], "STRUCT": ["text-envelope", "line-numbers"]}`

`benchmark.py` 新增子命令 `reliability-catalog`，输出：

```json
{"version": "sha256:…",
 "classes": [{"key": "FAULT", "label": "api 运行异常", "defaults": ["tool-timeout", "empty-result"]},
             {"key": "STRUCT", "label": "工具输出篡改", "defaults": ["text-envelope", "line-numbers"]}],
 "conditions": [{"name": "tool-timeout", "class": "FAULT", "summary": "…"}],
 "defaults": {"baselineRepeats": 2, "perturbedRepeats": 1, "perturbTools": ["*"], "maxInjections": 1}}
```

- 平台通过 `harborCommand(['reliability-catalog'])` 读取目录，并按 `version` 缓存。向导展示、创建时的校验和冻结，都来自这里。
- `conditions` 列出每个大类的全部小类，向导用它生成小类列表；`defaults` 决定默认勾选哪些。
- `version` 是大类、小类和默认值的摘要，其中任意一项变了，摘要都会变。
- prompt 大类不列出，因为 OpenCode v2 bridge 还不支持。

## 5. 创建

现有 `POST /api/experiments` 的 Benchmark 分支接收 `benchmark.runConfig.reliability = { "classes": ["FAULT", "STRUCT"], "conditions": ["tool-timeout", "empty-result", …] }`。`conditions` 是所选小类名的列表，可以省略；省略时每个大类沿用目录中的默认小类，兼容只传大类的请求。`createBenchmarkExperiment` 的处理：

| 规则 | 错误码 |
|------|--------|
| 数据集的 `adapterKey` 必须是 `harbor`，并且 `harborAgentForTarget(platform, agent)` 映射到 `opencode-host.*` | `RELIABILITY_AGENT_UNSUPPORTED`（400） |
| `classes` 非空、不重复，且都在当前目录中 | `RELIABILITY_CLASS_INVALID`（400） |
| 传了 `conditions` 时：是不重复的字符串列表，每一项都属于某个已选的大类，且每个已选的大类至少有一项 | `RELIABILITY_CONDITION_INVALID`（400） |
| 槽位总数 = 选中题数 × (2 + 所选小类数 × 1)，不超过 `benchmarks.reliability.maxSlots`（默认 2000，在 `config/benchmark/platform.yaml` 中配置） | `RELIABILITY_SLOTS_EXCEEDED`（400） |

校验通过后：

1. 把所选小类（未传时为各大类的默认小类）连同默认参数写入冻结配置（第 3 节）。每个大类内默认小类在前，其余沿用目录顺序。请求里出现目录以外的字段，一律拒绝。
2. 在同一个事务里，为每个选中的数据集用例 × 每个槽位：
   - 创建一个 `ExperimentCase`。`input`、`datasetInput`、`caseValuesJson` 和普通 Benchmark 用例相同，另外写入 `reliabilityCondition` 和 `reliabilityRepeat`；
   - 创建一个 `BenchmarkCaseRun`，用 `ordinal` 排列：同一道题的槽位排在一起，顺序是先正常、再按大类和小类。
3. `expectedCaseCount` 填槽位总数。
4. 用例按 `(createdAt, id)` 排序展示，而批量创建的用例 `createdAt` 相同，所以用例 id 带上序号前缀（`ecase_<序号 base36 补足 6 位><uuid>`）。这样同一道题的各槽位在列表中相邻，并保持创建顺序。普通 Benchmark 实验也使用这种 id，id 本身仍是不透明的字符串。
5. 同配置重跑沿用原实验的 `classes`，并以冻结的 `conditions` 的键作为所选小类，恢复原选择；同配置的环境检查同样带上可靠性要求。
6. 一道题展开成哪些槽位由 `src/lib/benchmark/reliability-slots.ts` 决定：先是基准运行的各次重复，再按顺序是各小类的各次重复。向导第三步的逐行预览和平台创建共用这份规则，预览的行数就是实际运行数。

不开可靠性时，代码路径和现在完全相同。

### 5.1 单次运行上限

平台的单次运行上限（`runConfig.timeoutSeconds`）由客户端执行器作用于整个 `harbor run`，涵盖准备、作答和评分。上限不足时，Agent 尚未超时或评分尚未完成就被掐断，这次运行只能列为"未接纳"，无法按"计入的错误"统计。因此创建可靠性评测时，平台通过 `benchmark.py task-budgets` 读取所选题目的作答预算和评分预算（评分预算缺省时取 Harbor 默认的 600 秒），要求上限 ≥ 最大的"作答预算 + 评分预算" + 120 秒，否则返回 `RELIABILITY_TIMEOUT_TOO_SHORT`，并给出所需秒数。Benchmark 实验的上限暂定 7200 秒（2 小时），向导、环境检查和平台创建接口共用同一常量 `MAX_BENCHMARK_RUN_TIMEOUT_SECONDS`；字段在 Benchmark 下改名为"单次运行上限"。

## 6. 派题

`orchestrator.ts` 准备 Run 时：

- 如果用例有 `reliabilityCondition`，`dispatch-bundle` 加上 `--reliability '{"condition":…, "perturbTools":…, "maxInjections":…}'`。其中 `perturbTools` 和 `maxInjections` 取自冻结配置；
- `AgentTaskEnvelope.agentConfig` 增加 `reliability`（内容同上，再加 `catalogVersion`）。这样这些字段会进入 `taskDigest`，派发记录里能看到本次运行的条件；
- 客户端环境检查（`services/executor/src/environment/datasets/harbor.cjs` 的 `inspectHarbor`）新增一项 `reliability`：客户端运行时里有 `services/harbor/reliability/`、`reliability-catalog` 输出的 `version` 等于冻结的 `catalogVersion`、并且支持挂载运行的 OpenCode（`hostOpenCode`）时为 true。不满足时，环境准备直接报告不可用，并说明原因（缺少组件、版本不一致、或不是本机 OpenCode），向导不会进入下一步。实现上没有另加派题时的拦截：环境准备是创建实验前的必经步骤，`receive` 的拒收（第 7 节）作为兜底。

**客户端作答**：可靠性运行不修改题面。正常和扰动槽位的题面与普通 Benchmark 运行相同，扰动只发生在沙箱内的工具调用上。

## 7. 接收与证据

**客户端 `evidence.summarize`** 在现有字段之外，再输出计算指标所需的输入，口径与 lab 的 `collect.py` 相同：

| 字段 | 来源 |
|------|------|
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

**替换上限**：替换类扰动的结果超过 1000 行或 32 KiB 时不施加。Agent 会在模型读取前截断过长的工具结果（实测 OpenCode 2.2.0 为 2000 行或 50 KiB，截断发生在插件替换之后），改动无法原样进入模型请求，证据必然不合格。hook 运行时把这次调用记为 `intervention.skipped`（扰动方法、实际行数和字节数、上限），不计入干预次数，扰动顺延到下一次符合条件的调用。上限是平台统一的默认值 `DEFAULT_FEEDBACK_LIMIT`（`services/harbor/reliability/__init__.py`），经 hook 服务配置下发，不随 Agent 变化，也不进入 `catalogVersion`。整次运行的调用都超过上限时一次也不施加，按"扰动没有施加"统计。

**Agent 原始输出与日志**：OpenCode 运行的提交物带 `agent/opencode.txt`（完整 JSON 输出）和 `agent/opencode-server.log`（OpenCode 自身日志，作答结束后从沙箱会话的临时数据目录复制出来，复制不改变退出码）。超过 4 MiB 时只保留末尾，文件名为 `*.tail.*`；收入时把名称含 KEY、TOKEN、SECRET、PASSWORD 的环境变量值替换为 `[REDACTED]`。`receive` 只接受这四个文件名。平台把它们登记为 `kind = 'agent'` 的评分证据，评分失败时也保留，便于排查退出码和失败原因。OpenCode 以非零码退出时，错误信息开头写明它输出的最后一条 error 事件。

**Trace**：客户端在作答结束后把 ATIF 轨迹转成 Trace 异步上传。作答被拒收、没有提交物时，仍上传 Trial 中的 `agent/trajectory.json`。Trace 常晚于评分后的 Case 收尾到达；平台收到 `harborTraceStatus = accepted` 时，如果运行已到终态且 Case 尚未关联执行，就按链路 ID 补上关联（执行记录未入库时先记下链路 ID，读取时再解析），不覆盖收尾已写入的关联。

## 8. 指标计算

指标在读取时计算，不落库。这样数据只有一份来源，口径调整后，旧实验也会自动按新口径计算。实现按注册表组织在 `src/lib/benchmark/reliability/`，`reliability-metrics.ts` 只做转发：

```text
src/lib/benchmark/reliability/
├── base.ts          SlotRecord、MetricValue、MetricDefinition、MetricContext、可用值平均等
├── dimensions.ts    维度注册表：key、中文名、分数符号与指标名（C_AGG）、简写（C）、是否进入总体可靠性、是否在结果页列出
├── consistency.ts   METRICS = OUTC、TRAJ_D、TRAJ_S（group: trajectory）、RES
├── robustness.ts    按冻结配置中选中的大类生成指标，每类一个
├── diagnostics.ts   PAIR_AGREEMENT、ALL_REPEATS_CORRECT，不进入汇总
├── conditions.ts    按条件明细与不计入原因
└── summary.ts       通用汇总：aggregate 指标同 group 先平均 → 维度分数 → 总体可靠性 = M(inReliability 维度分数)
```

每个指标是一项 `MetricDefinition`：`name`、`dimension`（`dimensions.ts` 的 key）、`label`、`title` 与 `explain`（结果页显示的通俗名称和一句话说明）、`help`（悬浮显示的计算口径）、`aggregate`（是否进入维度分数）、可选的 `group`，以及 `compute(context)`。新增指标只需在对应维度文件中加一项；新增维度在 `dimensions.ts` 登记并把维度文件加入 `summary.ts` 的 `PROVIDERS`。汇总、结果页和接口的通用结构都从注册表生成。

**输入**：实验的全部可靠性用例。每个用例取它最新的一次 Run，也就是没有被重试取代的那次，判断方式与现有结果服务相同：

```ts
type SlotRecord = {
  datasetCaseId: string
  condition: string                       // 'normal' | 小类名
  repeat: number
  accepted: boolean                       // Harbor 评测 completed
  finished?: boolean                      // 运行已到终态；未结束的列为"未完成"
  correct: boolean | null                 // reward === 1（accepted 时有值）
  evidence: {
    strict: boolean; decided: number; applied: number; modelFeedbackConfirmed: number
    failedChecks: { check: string; detail: string }[]
    tools: string[] | null; complete: boolean; agentSeconds: number | null
  } | null
}
```

**输出**（口径见 phase1 第 6 节；每个指标都是一个 `MetricValue`）：

```ts
type MetricValue = { value: number | null; observed: number; required: number; reason: string | null }
type MetricSummary = MetricValue & { name: string; label: string; help: string; aggregate: boolean; group: string | null }
type ReliabilitySummary = {
  config: FrozenReliabilityConfig
  accuracy: { overall: number | null; byCondition: Record<string, number | null> }
  dimensions: Array<{                     // 按 dimensions.ts 的顺序
    key: string; label: string; symbol: string | null; help: string; inReliability: boolean; listed: boolean
    score: (MetricValue & { name: string }) | null   // 维度分数，如 C_AGG；诊断为 null
    metrics: MetricSummary[]
  }>
  reliability: { value: number | null; usedDimensions: string[]; partial: boolean }
  conditions: Array<{
    name: string; class: string | null; slots: number; accepted: number; accuracy: number | null
    counted: number
    excluded: Record<'pending' | 'not_accepted' | 'hook_failed' | 'not_applied' | 'feedback_unconfirmed', number>
    tasks: number; baseline: number | null; perturbed: number | null; ratio: number | null; reason: string | null
  }>
  // 兼容旧接口，按名称索引，内容与 dimensions 相同；新代码读 dimensions
  consistency: Record<string, MetricValue>          // OUTC、TRAJ_D、TRAJ_S、RES、C_AGG
  robustness: Record<string, MetricValue>           // 选中的各大类、R_AGG
  diagnostics: { pairwiseAgreement: MetricValue; allRepeatsCorrect: MetricValue }
}
```

**说明**：

- `RES` 中的 `required` 是正常运行计入的题数。
- 鲁棒性只为冻结配置中**选中的**大类生成指标；没选的大类不出现，R·AGG 的 `required` 为选中的大类数。大类类型 `ReliabilityClass` 为字符串，由扰动目录决定，创建时校验，新增大类不需要改平台代码。
- 结果页（`ReliabilityPanel.tsx`）遍历 `dimensions` 渲染：左边为总体可靠性（按 `inReliability` 维度生成分段条）、各维度与正确率，右边为选中项的详情；`listed` 维度的指标表列为名称（`title`）、得分、含义（`explain`），指标代号与 `help` 在悬浮提示中。
- **不计入原因的判定顺序**：
  1. 未接纳；
  2. `failedChecks` 中有"bridge never lost the hook service"，记为 hook 失效；
  3. `applied` = 0，记为扰动没有施加；
  4. 其余检查未通过，记为模型未读到。

**测试**：给定一组 `SlotRecord`，期望值取 lab Python 实现对同一组数据的计算结果。覆盖以下情况：

- B_k = 0；
- 只有扰动运行、没有基准运行；
- 只选了一个大类；
- 正常运行只计入 1 次；
- 轨迹缺失或没有工具调用；
- 耗时均值为 0。

## 9. API

**`POST /api/experiments`**：Benchmark 分支接收 `runConfig.reliability = { classes, conditions? }`，见第 5 节。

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
扰动类型 · 至少选一类
扰动就是我们故意给 Agent 制造的小意外……
┌ [✓] API 执行异常                                   [小类 · 已选 2/9 ▾] ┐
│     让工具超时、报错或返回空白……                                       │
│     (工具超时) (返回空结果)                                             │
└──────────────────────────────────────────────────────────────────────────┘
┌ [✓] 工具结果异常                                   [小类 · 已选 2/7 ▾] ┐
│     ……                                                                 │
└──────────────────────────────────────────────────────────────────────────┘
```

- 两个大类的复选框默认都勾选；只剩一个时，它变为禁用。
- 每个大类是一张卡片，右侧的「小类 · 已选 x/y」按钮在卡片内展开该类的全部小类（不用弹出框，宽度够放示例），默认勾选目录给出的两个；只剩一个时，它变为禁用。大类取消勾选时按钮禁用。收起时，大类说明下方用标签列出已选的小类。
- 展开后小类按两列卡片排列，选中的卡片高亮。每张卡片显示中文名、一句说明和示例：改动工具结果的小类分两行写"原本 / 变成"，工具不执行的小类只写 Agent"收到"的内容；示例用等宽字体，最多 3 行，完整内容悬浮显示。界面文案的读者不一定了解扰动的实现，示例比定义更容易理解。
- 大类和小类的名称、说明、示例是界面文案（`ReliabilityClassPicker.tsx` 的 `CLASS_COPY`、`SUBTYPE_COPY`），小类列表和默认勾选来自目录接口。目录中新出现、界面还没写文案的小类，显示目录自带的说明。
- `test/benchmark-reliability-ui.test.ts` 用客户端的 Python 扰动注册表核对：每个开放的小类都有文案，且每个示例的"Agent 实际看到"与扰动对同一输入的真实输出一致。

### 10.2 后续步骤

后续步骤和单组 Benchmark 实验相同，只有两处差别：

- "配置作答"步骤中，执行目标只列本机 OpenCode（`platform = opencode`）。所选 Agent 没有 OpenCode 目标时，扰动类型区块提示"可靠性评测当前只支持本机 OpenCode"，第一步无法通过；
- 第二步按所选小类显示运行总数，例如"5 题 × 6 = 30 次运行"；
- 第三步按题逐行预览每一次运行（基准运行与所选小类的每次重复），显示条件、重复序号和总数。普通 Benchmark 仍是每题一行。

提交时仍走 Benchmark 创建请求，`runConfig` 里多带一个 `reliability: { classes, conditions }`。

### 10.3 结果页

可靠性实验的结果页在现有概览下方增加"可靠性"区块：

- **布局：左边选、右边看**，面向不熟悉指标的用户：
  - 左边顶部是总体可靠性大数字，下面一根分段条：每个计入可靠性的维度一段、等宽，每段按该维度得分填充，整根条填满的比例就是总体可靠性（维度分数的平均）。不用圆环：两个接近的值（如 99.3% 和 100%）在圆环上分不出来。
  - 分段条下面是各维度的行（色块、名称、得分、一句说明），再往下隔开一行"额外参考（不计入可靠性）"的正确率。每一项都可以点击，选中项高亮。维度颜色取自已校验的分类色板（色盲可区分），深色主题用对应深色档。
  - 右边只渲染选中项的详情，默认是总体可靠性：怎么算、正确率为什么不计入。卡片高度随内容变化，不留空白。
  - 选中一致性：标题行只有名称和得分（一句话说明和数据提示已在左边，不重复），下面是"指标 / 得分 / 含义"表，指标用通俗名称（如"答案稳定性"）；值缺失时得分写"暂无"，含义下方写原因。
  - 选中鲁棒性：先是"什么是扰动？"一句定义。总体和每个大类都给鲁棒性分数："扰动类型 / 鲁棒性 / 是什么"表中每类一行，分数为百分比（没有数据写"暂无"），有运行异常时下方写"n 种扰动中 k 种运行出现异常"；"是什么"列是该类的说明和例子。每种扰动（小类）在每道题上只跑 1 次，所以小类不用正确率、保持率这些百分比，而是写答对/答错和"受没受影响"。
  - 选中正确率：按条件写是否答对，不写百分比（只跑一次的条件算百分比没有意义）。只跑 1 次的写"✓ 答对"或"✗ 答错"，基准运行拆成"基准运行"和"基准复测"两行，扰动行下面写所属大类；多题时每行写"答对 x / y 次"。数据来自汇总的 `accuracy.runs` 和按第几次拆开的 `accuracy.baselineRuns`。
  - 每一项下面都一直显示一句通俗说明；指标代号（OUTC 等）和计算口径（`help`）只在悬浮提示中；不放进度条和 † 等符号。维度只有部分指标有数据时写"只有 x/y 项指标有数据"。
- **不加扰动的运行**：统称"基准运行"。每题跑 2 次，在向导的待运行清单和 Case 明细中，第 1 次叫"基准运行"、第 2 次叫"基准复测"（同一道题再跑一遍，用来看结果稳不稳）；按条件统计和筛选时整组叫"基准运行"。Case 明细的条件列显示中文名，扰动运行下面再写大类名，代号在悬浮提示中；"重复"列改名为"第几次"。
- **解释"扰动"**：向导的扰动类型区和结果页鲁棒性详情的开头都显示同一句白话定义（`PERTURBATION_EXPLAIN`）：扰动就是故意给 Agent 制造的小意外——调用工具时让 API 执行异常，或把工具结果换个样子，看它还能不能把题做对。每个大类（`CLASS_COPY`）有名称、一句说明和一个具体例子；向导只显示名称和说明，例子只在结果页鲁棒性表的“是什么”列（API 执行异常：调用搜索工具收到"服务暂时不可用"；工具结果异常：文件内容 foo 变成 "1 | foo"）。结果页只介绍本次选中的大类；总体可靠性的说明里也用一句话讲鲁棒性怎么测。
- **每种扰动的结果**（鲁棒性详情中）：表格上方写基准运行（不加扰动）答对几次；表格三列——扰动（小类中文名，下面写大类）、扰动后（✓ 答对 / ✗ 答错，多题时写答对几次，来自 `ConditionSummary.countedCorrect`）、和基准运行比（"没受影响"、"受影响：基准能答对，扰动后答错了"、"部分受影响：只保住了基准正确率的 x%"，或"运行异常：原因"；还没跑完的写"还没跑完"）。界面不说"没算进去"，出现异常的运行直接写明是什么异常，不影响鲁棒性分数。
- **没算进去的原因**：还没跑完、评分无效、扰动服务失联、扰动没有施加、模型没读到改动。

**运行列表**：沿用现有的用例表，可靠性实验**列出全部运行**，每个槽位一行。

- 新增列："条件"（正常或小类名，并标出大类）、"重复"（第几次）、"证据"（合格；不合格并附原因；无证据）。
- 不提供按条件、按大类筛选运行列表的界面（筛选框放在哪里都和可靠性区块割裂）；接口仍保留 `condition`、`class` 参数。
- 同一道题的槽位排在一起。

### 10.4 用例详情

在证据区增加"可靠性证据"卡片：

- 条件、决定数、施加数、模型确认数、工具序列、答题耗时；
- 未通过的检查项；
- `hooks.jsonl` 和 `summary.json` 的查看与下载入口，复用现有的归档查看组件。

## 11. 兼容与边界

- 旧实验、其他类型的实验：新字段都是 null，接口返回 `reliability: null`，界面不显示可靠性区块。
- 移除可预测性之前创建的可靠性实验：冻结配置里的 `confidenceInstruction` 和证据里的 `confidence` 在读取时忽略，不显示。
- 扰动目录或默认小类升级以后，已创建实验的冻结配置不变。重新查看旧实验时，按冻结的 `conditions` 和大类计算，不读取新目录。
- 客户端版本与冻结的 `catalogVersion` 不一致时，环境准备阶段就拦住（第 6 节）。`receive` 的拒收（第 7 节）是兜底。
- 证据文件的大小受现有 `answer.zip` 32 MB 上限约束。`hooks.jsonl` 很大时整个提交会被拒收，这时提示缩小题目规模，并另立需求在 bridge 侧限制单个事件的文本长度。

## 12. 客户端补充

以下改动在客户端包 `services/harbor/` 里完成，是平台侧的前置步骤：

- `reliability/__init__.py`：新增 `DEFAULT_CONDITIONS`，以及目录与摘要的生成；
- `benchmark.py`：新增 `reliability-catalog` 子命令；`receive` 的输出增加 `reliabilityEvidence`，没有证据时拒收；
- `reliability/evidence.py`：`summarize` 增加 `tools`、`complete`、`agentSeconds`。

## 13. 文档

- 公开文档：`docs/zh/how-to/evaluation/experiments.md` 增加"可靠性评测"一节，`docs/zh/reference/evaluation/benchmark-protocol.md` 补充平台字段与指标口径，英文版同步。
- 解释文档：`docs/zh/explanation/reliability/agent-ras/navigation.md` 更新状态。
