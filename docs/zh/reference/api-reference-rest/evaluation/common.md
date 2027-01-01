# 评测 API 通用对象

下列对象被多个端点引用，统一在这里说明。各资源页遇到这些对象时链接到这里。

状态码与错误分类的对应关系见 [REST API 通用约定](../conventions.md#状态码与错误分类)。

## DatasetField（评测集字段对象）

```json
{
  "key": "task-completion",
  "label": "订单路由",
  "type": "text"
}
```

### 属性

- `key` (string)，必填，匹配 `^[a-zA-Z_][a-zA-Z0-9_.-]*$`，最大 80 个字符 — 字段名。
- `label` (string)，必填，最大 80 个字符 — 字段显示名称。
- `type` (enum)，必填，取值 `"text"`、`"number"`、`"boolean"`、`"json"` — 字段类型：`text` 文本，`number` 数值，`boolean` 布尔，`json` JSON。

## BenchmarkAgentOptions（Benchmark Agent 选项对象）

```json
{
  "version": 2,
  "runtimeKey": "opencode",
  "definitionDigest": "sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
  "values": {
    "order_id": "ord-1001"
  }
}
```

### 属性

- `version` (enum)，取值 `2` — 版本号。
- `runtimeKey` (string)，必填，范围 1 到 256 个字符 — 运行时标识，例如 `opencode`。
- `definitionDigest` (string)，必填，匹配 `^sha256:[0-9a-f]{64}$` — 参数定义的摘要。
- `values` (object)，必填 — 键值对形式的取值，键为字段名。

## BatchConfig（评测任务配置对象）

```json
{
  "sourceMode": "trace",
  "evaluators": [
    {
      "key": "task-completion",
      "version": "1"
    }
  ]
}
```

### 属性

- `sourceMode` 为 `"trace"`：
  - `sourceMode` (enum)，必填，取值 `"trace"` — 用例来源：`trace` 为来自 Trace，`dataset` 为来自评测集。
  - `evaluators` (array of object)，必填，最小 1 项 — 参与评分的评估器列表。
    - 每一项：
      - `key` (string)，必填，最小 1 个字符 — 评估器标识。
      - `version` (string)，必填，最小 1 个字符 — 评估器版本号。
- 或 `sourceMode` 为 `"dataset"`：
  - `sourceMode` (enum)，必填，取值 `"dataset"` — 用例来源：`trace` 为来自 Trace，`dataset` 为来自评测集。
  - `dataset` (object)，必填 — 评测集引用，由编号、版本和摘要组成。
    - `id` (string)，必填 — 编号。
    - `revision` (string)，必填 — 版本号，从 1 开始递增。
    - `digest` (string)，必填 — 内容摘要，格式为 `sha256:` 加 64 位十六进制。
  - `executionTarget` (string)，必填 — 执行目标，格式为 `<平台>:<Agent>`。
  - `autoEval` (boolean)，必填 — 执行完成后是否自动评分。
  - `evaluators` (array of object)，必填，最小 1 项 — 参与评分的评估器列表。
    - 每一项：
      - `key` (string)，必填，最小 1 个字符 — 评估器标识。
      - `version` (string)，必填，最小 1 个字符 — 评估器版本号。

## Experiment（实验对象）

```json
{
  "skill": {
    "name": "订单路由评测",
    "version": 0,
    "preset": "use-case",
    "model": "gpt-4o-mini"
  },
  "name": "订单路由评测",
  "plan": {
    "evaluators": [
      {
        "key": "task-completion",
        "version": "1"
      }
    ],
    "mode": "score_only",
    "evidence": [
      {
        "caseId": "case-1",
        "traceId": "a1b2c3d4e5f60718293a4b5c6d7e8f90",
        "revision": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
        "spanId": "0123456789abcdef"
      }
    ]
  },
  "id": "6e1b2c3d-4f5a-4b6c-8d7e-9f0a1b2c3d4e",
  "createdAt": "2026-05-12T09:00:00.000Z",
  "state": "completed"
}
```

### 属性

- `skill` (object) — 实验关联的 Skill；实验与 Skill 无关时省略。
  - `name` (string)，必填，最小 1 个字符 — Skill 名称。
  - `version` (integer)，必填，最小 0 — Skill 版本号。
  - `preset` (enum)，必填，取值 `"use-case"`、`"trigger"`、`"skill-ab"` — 实验预设：`use-case` 用例评测，`trigger` 触发评测，`skill-ab` Skill A/B 对比。
  - `disabled` (boolean) — 是否禁用 Skill。
  - `model` (string) — 执行使用的模型。
  - `failedCases` (integer)，最小 0 — 失败的用例数。
  - `draft` ([OptimizationRound](#optimizationround优化轮次对象)) — 当前草稿；没有草稿时为 `null`。
- `optimization` ([OptimizationRound](#optimizationround优化轮次对象))
- `name` (string)，必填，范围 1 到 100 个字符 — 实验名称。
- `plan` (`ExperimentPlan`)，必填 — 实验计划，固定评测集版本、评估器与运行配置。
- `id` (string)，必填，format uuid — 实验编号。
- `createdAt` (string)，必填，format date-time — 创建时间。
- `state` (enum)，必填，取值 `"draft"`、`"queued"`、`"running"`、`"completed"`、`"failed"`、`"cancelled"` — 实验状态。
- `listSummary` (object) — 列表页使用的摘要信息。
  - `caseCount` (integer)，必填，最小 0 — 用例数量。
  - `overallScore` (number)，必填，可为 null — Harbor 可靠性实验展示总体可靠性百分数（0–100），其他实验展示综合分。无可用结果时为 null。
  - `partial` (boolean)，必填 — 结果是否仅包含部分用例。
  - `belowMaxCaseCount` (integer)，最小 0 — 已完成轨迹实验中，至少一项有效评分低于满分的去重用例数，含人工改分。
  - `cancellationPending` (boolean) — 是否正在等待取消确认。
  - `watchMode` (boolean) — 普通实验当前是否正在监听新的 Trace。
  - `agentName` (string) — Agent 名称。

## OptimizationRound（优化轮次对象）

```json
{
  "taskId": "task-1",
  "round": 1,
  "maxRounds": 1,
  "sourceExperimentId": "exp-0"
}
```

### 属性

- `taskId` (string)，必填，最小 1 个字符 — 任务编号。
- `round` (integer)，必填，范围 1 到 10 — 当前优化轮次。
- `maxRounds` (integer)，必填，范围 1 到 10 — 最大优化轮次。
- `sourceExperimentId` (string)，必填，最小 1 个字符 — 来源实验编号。

## BatchTask（评测任务对象）

```json
{
  "id": "1",
  "kind": "batch",
  "taskName": "订单路由超时测试",
  "createdAt": "2026-05-12T09:00:00.000Z",
  "config": {
    "sourceMode": "trace",
    "evaluators": [
      {
        "key": "task-completion",
        "version": "1"
      }
    ]
  },
  "activeRun": {
    "id": "1",
    "state": "running"
  }
}
```

### 属性

- `id` (string)，必填 — 任务编号。
- `kind` (enum)，必填，取值 `"batch"` — 任务类别，固定为 `batch`。
- `taskName` (string)，必填，范围 1 到 120 个字符 — 任务名称。
- `createdAt` (string)，必填，format date-time — 创建时间。
- `config` ([BatchConfig](#batchconfig评测任务配置对象))，必填 — 评测任务配置。
- `activeRun` (object)，必填，可为 null — 当前正在进行的运行；没有时为 `null`。
  - `id` (string)，必填 — 编号。
  - `state` (enum)，必填，取值 `"running"`、`"evaluating"` — 状态。

## BenchmarkDatasetRevision（Benchmark 数据集版本对象）

```json
{
  "id": "1",
  "revision": "3",
  "digest": "sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
}
```

### 属性

- `id` (string)，必填，范围 1 到 256 个字符 — 编号。
- `revision` (string)，必填，匹配 `^[1-9][0-9]{0,18}$` — 版本号，从 1 开始递增。
- `digest` (string)，必填，匹配 `^sha256:[0-9a-f]{64}$` — 内容摘要，格式为 `sha256:` 加 64 位十六进制。

## OrdinaryCaseExecution（普通用例执行信息对象）

```json
{
  "phase": "agent",
  "startedAt": "2026-05-12T09:00:00.000Z",
  "updatedAt": "2026-05-12T09:10:00.000Z",
  "traceId": "a1b2c3d4e5f60718293a4b5c6d7e8f90",
  "actualOutput": "订单 ord-1001 路由至华东仓",
  "evaluators": [
    {
      "key": "task-completion",
      "version": "1",
      "state": "running"
    }
  ]
}
```

### 属性

- `phase` (enum)，必填，取值 `"agent"`、`"trace"`、`"evaluation"`、`"result"` — 当前阶段：`agent` 执行中，`trace` 等待 Trace，`evaluation` 评分中，`result` 已出结果。
- `startedAt` (string)，必填，format date-time — 开始时间。
- `updatedAt` (string)，必填，format date-time — 最近更新时间。
- `traceId` (string) — Trace 编号。
- `traceLinkPending` (boolean) — 本次作答仍在后台关联 Trace，评分结果可先行展示。
- `actualOutput` (string) — 设备或 Agent 完成后已保存的作答文本。
- `partialResults` (array of `ExperimentCaseResult`) — 用例仍在评分时已保存的单项评分。
- `failed` (boolean) — 用例执行是否失败。
- `failure` (object) — 执行失败的原因。
  - `code` (string) — 错误码。
  - `message` (string) — 说明信息。
- `evaluators` (array of object)，必填 — 各评估器的评分状态列表。
  - 每一项：
    - `key` (string)，必填 — 评估器标识。
    - `version` (string)，必填 — 评估器版本号。
    - `state` (enum)，必填，取值 `"pending"`、`"running"`、`"scored"`、`"unscored"`、`"failed"` — 状态。

## OrdinaryCaseRetry（普通用例重试信息对象）

同一普通实验用例最近一次重试的状态和评估器范围。

```json
{
  "id": "6e1b2c3d-4f5a-4b6c-8d7e-9f0a1b2c3d4e",
  "state": "completed"
}
```

### 属性

- `id` (string)，必填，format uuid — 重试记录编号。
- `state` (enum)，必填，取值 `"queued"`、`"running"`、`"completed"`、`"failed"` — 重试状态。
- `error` ([ApiError](../conventions.md#apierror错误对象)) — 重试失败的原因。
- `progress` ([OrdinaryCaseExecution](#ordinarycaseexecution普通用例执行信息对象)) — 执行进度。
- `evaluators` (array of object) — 参与重试的评估器列表。
  - 每一项：
    - `key` (string)，必填 — 评估器标识。
    - `version` (string)，必填 — 评估器版本号。

## Result（轨迹评分结果对象）

```json
{
  "id": "1",
  "evaluatorRunId": "eval-run-1",
  "datasetId": "6e1b2c3d-4f5a-4b6c-8d7e-9f0a1b2c3d4e",
  "caseId": "case-1",
  "executionId": "exec-1",
  "taskId": "task-1",
  "traceId": "a1b2c3d4e5f60718293a4b5c6d7e8f90",
  "status": "done",
  "createdAt": "2026-05-12T09:00:00.000Z",
  "updatedAt": "2026-05-12T09:10:00.000Z"
}
```

### 属性

- `id` (string)，必填，最小 1 个字符 — 编号。
- `evaluatorRunId` (string)，必填，最小 1 个字符 — 评估运行编号。
- `datasetId` (string)，可为 null — 评测集编号；没有时为 `null`。
- `caseId` (string)，可为 null — 用例编号。
- `executionId` (string)，可为 null — 执行编号。
- `taskId` (string)，可为 null — 任务编号。
- `traceId` (string)，可为 null — 归档 Trace 的 ID，可用于打开 Trace 详情。
- `traceInput` (string)，可为 null — Trace 的输入；没有时为 `null`。
- `traceOutput` (string)，可为 null — Trace 的输出；没有时为 `null`。
- `traceAgentName` (string)，可为 null — Trace 对应的 Agent 名称；没有时为 `null`。
- `status` (enum)，必填，取值 `"pending"`、`"running"`、`"done"`、`"failed"`、`"cancelled"` — 评分状态。
- `trajectoryScore` (number)，范围 0 到 1，可为 null — 预置轨迹质量评估器的比例分数，评估执行轨迹是否符合预期。页面乘以 100 展示。
- `resultEvaluationScore` (number)，范围 0 到 1，可为 null — 预置任务完成度评估器的比例分数，评估任务结果是否完成。页面乘以 100 展示。
- `customEvaluationScore` (number)，范围 0 到 1，可为 null — 各自定义评估器比例分数的平均值。页面乘以 100 展示。
- `errorMessage` (string)，可为 null — 评分失败的原因。
- `diagnostic` (`Diagnostic`) — 诊断信息。
  - `errorCode` (string)，必填，最小 1 个字符 — 错误码。
  - `userMessage` (string)，必填
  - `reason` (string) — 原因说明。
  - `nextAction` (string)
  - `retryable` (boolean) — 为 `true` 时可以按同一操作契约重试。
  - `errorId` (string)，format uuid — 错误定位编号。
  - `requestId` (string)，format uuid — 请求编号。
- `reasonText` (string)，可为 null — 评分理由。
- `dimensionScores` (object，值为 number)，可为 null — 各维度的得分，键为维度名；没有时为 `null`。
- `deviationSteps` (array of 任意) — 偏离预期轨迹的步骤列表。
- `rootCauseStep` (integer 或 string) — 根因步骤；没有判定时为 `null`。
- `customEvaluations` (array of object) — 自定义评估器的评分结果列表。
  - 每一项：
    - `evaluationTraceId` (string) — 评估器自身的评估链路编号。
    - `model` (string) — 评估使用的模型。
    - `durationMs` (integer)，最小 0 — 评估耗时，单位为毫秒。
    - `executionFailed` (boolean) — 评估器执行是否失败。
    - `output` (object) — 归一化的判分结论、摘要、百分制分数、评分点和证据。
    - `points` (array of object) — 各评分点的百分制评分及评分理由。
      - 每一项：
        - `label` (string)，必填 — 显示名称。
        - `score` (number)，必填，范围 0 到 100 — 得分。
        - `reason` (string)，必填 — 原因说明。
- `rawAnalysis` (object)，可为 null — 评估器的原始分析结果；没有时为 `null`。
- `createdAt` (string)，必填，format date-time — 创建时间。
- `updatedAt` (string)，必填，format date-time — 最近更新时间。
- `watchPlaceholder` (boolean) — 仅用于保存空批次或自动观测配置，无实际评分。

## RuntimeDefinition（运行时定义对象）

```json
{
  "runtimeKey": "opencode",
  "displayName": "OpenCode",
  "definitionDigest": "sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
  "templateRevision": "1",
  "targets": [
    {
      "platform": "opencode",
      "agent": "order-agent"
    }
  ],
  "parameters": [
    {
      "key": "task-completion",
      "label": "订单路由",
      "description": "检查订单路由 Skill 在工具超时时的恢复能力。",
      "type": "string",
      "default": "60"
    }
  ],
  "presets": [
    {
      "key": "task-completion",
      "label": "订单路由",
      "values": {
        "order_id": "ord-1001"
      }
    }
  ]
}
```

### 属性

- `runtimeKey` (string)，必填，范围 1 到 256 个字符 — 运行时标识，例如 `opencode`。
- `displayName` (string)，必填 — 运行时显示名称。
- `definitionDigest` (string)，必填，匹配 `^sha256:[0-9a-f]{64}$` — 参数定义的摘要。
- `templateRevision` (string) — 参数模板版本号。
- `targets` (array of object)，必填 — 执行目标列表。
  - 每一项：
    - `platform` (string)，必填，匹配 `^[a-z][a-z0-9-]{0,63}$` — 运行平台标识，例如 `opencode`。
    - `agent` (string)，必填，范围 1 到 256 个字符 — Agent 名称。
- `parameterGroups` (array of object) — 参数分组定义列表。
  - 每一项：
    - `key` (string)，必填，范围 1 到 256 个字符 — 分组标识。
    - `label` (string)，必填 — 分组显示名称。
    - `description` (string) — 分组说明。
- `parameters` (array of object)，必填 — 参数定义列表。
  - 每一项：
    - `key` (string)，必填，范围 1 到 256 个字符 — 参数名。
    - `group` (string)，范围 1 到 256 个字符 — 所属参数分组的标识。
    - `label` (string)，必填 — 参数显示名称。
    - `description` (string) — 参数说明。
    - `type` (enum)，必填，取值 `"integer"`、`"number"`、`"string"`、`"boolean"`、`"enum"` — 参数类型。
    - `required` (boolean) — 该参数是否必填。
    - `default` (string 或 number 或 boolean) — 参数默认值。
    - `minimum` (number) — 参数取值下限。
    - `maximum` (number) — 参数取值上限。
    - `minLength` (integer)，最小 0 — 字符串长度的下限。
    - `maxLength` (integer)，最小 0 — 字符串长度的上限。
    - `choices` (array of string 或 number 或 boolean) — 枚举类型参数的候选取值。
- `presets` (array of object)，必填 — 预设列表。
  - 每一项：
    - `key` (string)，必填，范围 1 到 256 个字符 — 预设标识。
    - `label` (string)，必填 — 预设显示名称。
    - `values` (object)，必填 — 键值对形式的取值，键为字段名。
- `configuration` (object) — 参数定义的配置版本与默认值。
  - `version` (enum)，必填，取值 `2` — 版本号。
  - `defaults` (object)，必填 — 默认取值，键为参数名。
  - `schema` (任意) — 设备声明的 JSON Schema，对象或布尔值。
  - `delivery` (string) — 参数下发方式。
  - `structure` (string) — 参数结构描述。

## Acceptance（验收状态对象）

```json
{
  "id": "1",
  "state": "running"
}
```

### 属性

- `id` (string)，必填 — 验收项编号。
- `state` (enum)，必填，取值 `"queued"`、`"running"` — 验收状态。

## DatasetReference（评测集版本引用对象）

```json
{
  "id": "1",
  "revision": "3",
  "digest": "sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
}
```

### 属性

- `id` (string)，必填，最小 1 个字符 — 编号。
- `revision` (string)，必填，最小 1 个字符 — 版本号，从 1 开始递增。
- `digest` (string)，必填，最小 1 个字符 — 评测集该版本的内容摘要。

## ExperimentReport（实验报告对象）

```json
{
  "experiment": {
    "skill": {
      "name": "订单路由评测",
      "version": 0,
      "preset": "use-case",
      "model": "gpt-4o-mini"
    },
    "name": "订单路由评测",
    "plan": {
      "evaluators": [
        {
          "key": "task-completion",
          "version": "1"
        }
      ],
      "mode": "score_only",
      "evidence": [
        {
          "caseId": "case-1",
          "traceId": "a1b2c3d4e5f60718293a4b5c6d7e8f90",
          "revision": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
          "spanId": "0123456789abcdef"
        }
      ]
    },
    "id": "6e1b2c3d-4f5a-4b6c-8d7e-9f0a1b2c3d4e",
    "createdAt": "2026-05-12T09:00:00.000Z",
    "state": "completed"
  },
  "results": [
    {
      "caseId": "case-1",
      "evaluator": {
        "key": "task-completion",
        "version": "1"
      },
      "status": "scored",
      "score": 85.5,
      "minimum": 1,
      "maximum": 1,
      "actualOutput": "订单 ord-1001 路由至华东仓",
      "traceId": "a1b2c3d4e5f60718293a4b5c6d7e8f90"
    }
  ]
}
```

### 属性

- `cancellationPending` (boolean) — 平台正在等待 Harbor 设备确认作业终止。
- `traceLinksPending` (boolean) — 一个或多个 Benchmark、普通实验或 Skill 工作台用例正在等待关联执行 Trace；实验可能已经完成。
- `experiment` ([Experiment](#experiment实验对象))，必填
- `job` (object) — 实验作业信息。
  - `id` (string)，必填，format uuid — 编号。
  - `state` (enum)，必填，取值 `"queued"`、`"running"`、`"completed"`、`"failed"`、`"cancelled"` — 状态。
  - `caseRetries` (object，值为 [OrdinaryCaseRetry](#ordinarycaseretry普通用例重试信息对象)) — 用例重试信息。
    - 每一项：
      - `id` (string)，必填，format uuid — 重试记录编号。
      - `state` (enum)，必填，取值 `"queued"`、`"running"`、`"completed"`、`"failed"` — 重试状态。
      - `error` ([ApiError](../conventions.md#apierror错误对象)) — 重试失败的原因。
      - `progress` ([OrdinaryCaseExecution](#ordinarycaseexecution普通用例执行信息对象)) — 执行进度。
      - `evaluators` (array of object) — 参与重试的评估器列表。
        - 每一项：
          - `key` (string)，必填 — 评估器标识。
          - `version` (string)，必填 — 评估器版本号。
  - `caseProgress` (object，值为 [OrdinaryCaseExecution](#ordinarycaseexecution普通用例执行信息对象)) — 用例进度。
    - 每一项：
      - `phase` (enum)，必填，取值 `"agent"`、`"trace"`、`"evaluation"`、`"result"` — 当前阶段：`agent` 执行中，`trace` 等待 Trace，`evaluation` 评分中，`result` 已出结果。
      - `startedAt` (string)，必填，format date-time — 开始时间。
      - `updatedAt` (string)，必填，format date-time — 最近更新时间。
      - `traceId` (string) — Trace 编号。
      - `traceLinkPending` (boolean) — 本次作答仍在后台关联 Trace，评分结果可先行展示。
      - `actualOutput` (string) — 设备或 Agent 完成后已保存的作答文本。
      - `partialResults` (array of `ExperimentCaseResult`) — 用例仍在评分时已保存的单项评分。
      - `failed` (boolean) — 用例执行是否失败。
      - `failure` (object) — 执行失败的原因。
        - `code` (string) — 错误码。
        - `message` (string) — 说明信息。
      - `evaluators` (array of object)，必填 — 各评估器的评分状态列表。
        - 每一项：
          - `key` (string)，必填 — 评估器标识。
          - `version` (string)，必填 — 评估器版本号。
          - `state` (enum)，必填，取值 `"pending"`、`"running"`、`"scored"`、`"unscored"`、`"failed"` — 状态。
  - `completedCases` (integer)，必填，最小 0 — 已完成的用例数。
  - `totalCases` (integer)，必填，最小 0 — 用例总数。
  - `errorId` (string)，format uuid — 错误定位编号。
  - `errorCode` (string) — 错误码。
- `skillComparison` (object) — Skill A/B 实验的版本与完整用例配对。版本为 null 表示该组不加载 Skill。
  - `versionA` (integer)，必填，可为 null — A 组的 Skill 版本；该组不加载 Skill 时为 `null`。
  - `versionB` (integer)，必填，可为 null — B 组的 Skill 版本；该组不加载 Skill 时为 `null`。
  - `casePairs` (array of object)，必填 — A/B 两组的用例配对列表。
    - 每一项：
      - `caseA` (string) — A 组用例编号；没有时省略。
      - `caseB` (string) — B 组用例编号；没有时省略。
- `baselineTrend` (array of `ExperimentBaselinePoint`)，最大 50 项 — 按时间从早到晚，最多 50 个点。普通实验对照模式、评测集版本、用例、参考答案配置、上下文来源和评估器版本。Benchmark 对照数据集摘要、适配器、官方评估器和用例集。
  - 每一项：
    - `experimentId` (string)，必填，最小 1 个字符 — 实验编号。
    - `name` (string)，必填 — 名称。
    - `agentName` (string) — Agent 名称。
    - `agentVersion` (string) — 该实验登记的 Agent 版本号。
    - `model` (string) — 模型名称。
    - `createdAt` (string)，必填，format date-time — 创建时间。
    - `value` (number)，必填 — 已评分结果的平均生效分，包含人工修正。
    - `scoredCases` (integer)，必填，最小 1 — 已评分的用例数。
    - `totalCases` (integer)，必填，最小 1 — 用例总数。
    - `isCurrent` (boolean)，必填
- `results` (array of `ExperimentCaseResult`)，必填 — 用例结果列表。

## ManagedResult（实验结果管理信息对象）

```json
{
  "caseId": "case-1",
  "evaluator": {
    "key": "task-completion",
    "version": "1"
  },
  "status": "scored",
  "score": 85.5,
  "minimum": 1,
  "maximum": 1,
  "actualOutput": "订单 ord-1001 路由至华东仓",
  "traceId": "a1b2c3d4e5f60718293a4b5c6d7e8f90",
  "id": "1",
  "humanScore": 0,
  "humanReason": "参考答案有误，按实际结果修正。",
  "humanBy": "user-1",
  "humanAt": "2026-05-12T09:00:00.000Z"
}
```

### 属性

- `id` (string)，必填 — 结果编号。
- `provisional` (boolean) — 已保存的单项评分。整条用例完成归档后可用于重评、修正或诊断。
- `humanScore` (number)，必填，范围 0 到 100，可为 null — 人工修正后的分数，范围 0 至 100；未修正时为 `null`。
- `humanReason` (string)，必填，可为 null — 人工修正的理由。
- `humanBy` (string)，必填，可为 null — 执行人工修正的用户。
- `humanAt` (string)，必填，format date-time，可为 null — 人工修正的时间。

## ResultList（轨迹评分结果列表对象）

```json
{
  "results": [
    {
      "id": "1",
      "evaluatorRunId": "eval-run-1",
      "datasetId": "6e1b2c3d-4f5a-4b6c-8d7e-9f0a1b2c3d4e",
      "caseId": "case-1",
      "executionId": "exec-1",
      "taskId": "task-1",
      "traceId": "a1b2c3d4e5f60718293a4b5c6d7e8f90",
      "status": "done",
      "createdAt": "2026-05-12T09:00:00.000Z",
      "updatedAt": "2026-05-12T09:10:00.000Z"
    }
  ]
}
```

### 属性

- `results` (array of [Result](#result轨迹评分结果对象))，必填 — 评分结果列表。

## RunList（轨迹评测运行列表对象）

```json
{
  "runs": [
    {
      "runId": "run-1",
      "taskTitle": "订单路由超时测试",
      "taskDescription": "验证工具超时后的恢复能力。",
      "skillName": "order-routing",
      "skillVersion": 3,
      "evaluatorIds": [
        "ev-1"
      ],
      "watchedAgent": "order-agent",
      "source": "standalone",
      "traceCount": 0,
      "doneCount": 0,
      "runningCount": 0,
      "failedCount": 0,
      "avgScore": 0,
      "createdAt": "2026-05-12T09:00:00.000Z"
    }
  ],
  "hasMore": true,
  "nextOffset": 0
}
```

### 属性

- `runs` (array of `Run`)，必填 — 评测运行列表。
  - 每一项：
    - `runId` (string)，必填，最小 1 个字符 — 运行编号。
    - `taskTitle` (string)，必填，最小 1 个字符 — 任务标题。
    - `taskDescription` (string) — 任务说明。
    - `taskScope` (string) — 任务范围。
    - `skillName` (string) — Skill 名称。
    - `skillVersion` (integer)，最小 0，可为 null — Skill 版本号。
    - `evaluatorIds` (array of string)，必填 — 评估器标识列表。
    - `executionAgent` (string) — 执行评估的 Agent。
    - `watchedAgent` (string) — 监听的 Agent 名称。
    - `autoWatch` (boolean) — 是否已开启自动监听。
    - `source` (enum)，必填，取值 `"standalone"`、`"grayscale-ab"` — 来源：`standalone` 为独立运行，`grayscale-ab` 为灰度 A/B 运行。
    - `traceCount` (integer)，必填，最小 0 — Trace 数量。
    - `doneCount` (integer)，必填，最小 0 — 已完成的 Trace 数。
    - `runningCount` (integer)，必填，最小 0 — 执行中的 Trace 数。
    - `failedCount` (integer)，必填，最小 0 — 失败的 Trace 数。
    - `avgScore` (number)，必填，范围 0 到 1，可为 null — 比例分数。页面乘以 100 展示。
    - `createdAt` (string)，必填，format date-time — 创建时间。
- `hasMore` (boolean)，必填 — 是否还有下一页。
- `nextOffset` (integer)，必填，最小 0，可为 null — 下一页的起始偏移量；没有更多数据时为 `null`。
