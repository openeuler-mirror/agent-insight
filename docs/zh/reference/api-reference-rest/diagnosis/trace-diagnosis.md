# Agent 调试诊断

对一次执行运行 Agent 调试诊断器，产出包含根因、发现与统计信息的报告。读取和发起共用同一路径：无报告或需重新发起时采用 POST；仅读取既有报告时采用 GET。

## DebugResult（Agent 调试结果对象）

```json
{
  "row": {
    "id": "dbg-17",
    "status": "done",
    "ranAt": "2026-12-29T05:40:12.000Z"
  },
  "report": {
    "executionId": "execution-1",
    "generatedAt": "2026-12-29T05:40:12.000Z",
    "interactionHash": "9f86d081884c7d659a2feaa0c55ad015",
    "modelLabel": "default",
    "rootCause": null,
    "findings": [
      {
        "id": "f-1",
        "severity": "high",
        "summary": "第 3 步调用了未登记的工具。",
        "evidence": "span 4bf92f3577b34da6 的工具名为 lookup_order_v2。",
        "correctionGuidance": "在 Skill 中登记该工具，或恢复使用 lookup_order。",
        "confidence": 0.86,
        "supplementalEvidence": []
      }
    ],
    "detectorFindings": [],
    "issues": [],
    "phase1Grid": [],
    "stepRecords": [],
    "stats": {
      "stepCount": 6,
      "candidateWindowCount": 2,
      "issueCount": 1,
      "llmCallCount": 3,
      "durationMs": 4210
    }
  },
  "progress": {
    "runId": "dbg-17",
    "events": []
  },
  "cached": false
}
```

### 属性

- `row` (`DebugRun`)，必填 — 任务行。
  - `id` (string)，必填，最小 1 个字符 — 任务编号。
  - `status` (enum)，必填，取值 `"pending"`、`"running"`、`"done"`、`"failed"`、`"skipped"` — `pending`、`running`、`done`、`failed` 或 `skipped`。
  - `ranAt` (string)，format date-time — 最近一次运行时间。
  - `error` ([ApiError](../conventions.md#apierror错误对象)) — 失败原因。
- `report` (`TraceDiagnosisReport`)，必填 — 任务完成后生成的报告。
  - `executionId` (string)，必填，最小 1 个字符 — 被诊断的执行。
  - `generatedAt` (string)，必填，format date-time — 报告生成时间。调用“从 Agent 调试报告创建诊断记录”接口时须回传该值。
  - `interactionHash` (string)，必填，最小 1 个字符 — 报告对应的交互版本。执行产生新交互后报告失效，须重新发起诊断。
  - `modelLabel` (string) — 生成报告使用的模型。
  - `skippedReason` (string) — 任务被跳过的原因。
  - `rootCause` (object)，必填，可为 null — 根因结论，包含 `criticalModule`、`criticalErrorType`、`summary`、`evidence` 和 `correctionGuidance` 五个字符串字段。
    - `criticalModule` (string)，必填
    - `criticalErrorType` (string)，必填
    - `summary` (string)，必填
    - `evidence` (string)，必填
    - `correctionGuidance` (string)，必填
  - `findings` (array of object)，必填 — 模型输出的发现项。
    - 每一项：
      - `id` (string)，必填，最小 1 个字符 — 发现编号。
      - `severity` (enum)，必填，取值 `"low"`、`"medium"`、`"high"` — `low`、`medium` 或 `high`。
      - `summary` (string)，必填 — 摘要、证据和修改建议。
      - `evidence` (string)，必填 — 摘要、证据和修改建议。
      - `correctionGuidance` (string)，必填 — 摘要、证据和修改建议。
      - `confidence` (number) — 置信度。
      - `supplementalEvidence` (array of `DebugSupplementalEvidence`) — 补充证据，包含 `summary`、`severity`、`facts`、`mechanism`、`faultChain`、`anchors`、`correctionGuidance`、`confidence` 和 `details`。
        - 每一项：
          - `summary` (string)，必填
          - `severity` (enum)，必填，取值 `"low"`、`"medium"`、`"high"`
          - `facts` (array of string)，必填
          - `mechanism` (string)，必填
          - `faultChain` (array of string)，必填
          - `anchors` (array of object)，必填
          - `correctionGuidance` (string)，必填
          - `confidence` (number)
          - `details` (object)，必填
  - `detectorFindings` (array of object) — 规则检测器输出的发现项，字段与 `findings` 一致。
    - 每一项：
      - `id` (string)，必填，最小 1 个字符
      - `severity` (enum)，必填，取值 `"low"`、`"medium"`、`"high"`
      - `summary` (string)，必填
      - `evidence` (string)，必填
      - `correctionGuidance` (string)，必填
      - `confidence` (number)
      - `supplementalEvidence` (array of `DebugSupplementalEvidence`)
        - 每一项：
          - `summary` (string)，必填
          - `severity` (enum)，必填，取值 `"low"`、`"medium"`、`"high"`
          - `facts` (array of string)，必填
          - `mechanism` (string)，必填
          - `faultChain` (array of string)，必填
          - `anchors` (array of object)，必填
          - `correctionGuidance` (string)，必填
          - `confidence` (number)
          - `details` (object)，必填
  - `issues` (array of object)，必填 — 执行中的问题步骤，包含 `id`、`module`、`step`、`errorType`、`severity`、`evidence`、`reasoning` 和 `spanId`。
    - 每一项：
      - `id` (string)，必填，最小 1 个字符
      - `module` (string)，必填
      - `step` (integer)，必填，最小 0
      - `errorType` (string)，必填
      - `severity` (enum)，必填，取值 `"low"`、`"medium"`、`"high"`
      - `evidence` (string)，必填
      - `reasoning` (string)，必填
      - `spanId` (string)，最小 1 个字符
  - `phase1Grid` (array of object) — 第一阶段逐步骤的检查结果。
    - 每一项：
      - `step` (integer)，必填，最小 0
      - `module` (string)，必填
      - `errorDetected` (boolean)，必填
      - `errorType` (string)，必填
      - `evidence` (string)，必填
      - `reasoning` (string)，必填
      - `spanId` (string)，最小 1 个字符
  - `stepRecords` (array of object) — 每一步的输入、输出和环境响应。
    - 每一项：
      - `step` (integer)，必填，最小 0
      - `title` (string)，必填
      - `inputContext` (string)，必填
      - `agentOutput` (string)，必填
      - `environmentResponse` (string)，必填
      - `spanId` (string)，最小 1 个字符
  - `stats` (object)，必填 — 统计信息，包含 `stepCount`、`candidateWindowCount`、`issueCount`、`llmCallCount` 和 `durationMs`。
    - `stepCount` (integer)，必填，最小 0
    - `candidateWindowCount` (integer)，必填，最小 0
    - `issueCount` (integer)，必填，最小 0
    - `llmCallCount` (integer)，必填，最小 0
    - `durationMs` (integer)，必填，最小 0
- `progress` (`DebugProgress`) — 执行进度。
  - `runId` (string)，必填，最小 1 个字符 — 任务编号。
  - `events` (array of object)，必填 — 进度事件，包含 `seq`、`at`、`title`、`summary`、`state`、`module`、`kind` 和 `refs`。`refs` 把事件关联到 Trace 步骤，每个引用包含 `traceStepIndex` 和 16 位十六进制的 `spanId`。
    - 每一项：
      - `seq` (integer)，必填，最小 0
      - `at` (string)，必填，format date-time
      - `title` (string)，必填
      - `summary` (string)，必填
      - `state` (string)，必填
      - `module` (string)
      - `kind` (enum)，取值 `"task"`、`"tool"`、`"evidence"`、`"analysis"`、`"stage"`
      - `refs` (array of object)，最大 12 项
        - 每一项：
          - `traceStepIndex` (integer)，必填，最小 1
          - `spanId` (string)，必填，匹配 `^[0-9a-fA-F]{16}$`
- `cached` (boolean) — 为 `true` 时返回的是同一交互版本下已有的结果，没有重新运行。

## 端点

### 读取 Agent 调试诊断

`GET /v1/projects/{projectId}/diagnosis/executions/{executionId}/trace-diagnosis`

按执行编号读取 Agent 调试诊断的进度或已完成报告。结果包含任务状态、阶段进度及带证据引用的调试结论；任务尚未受理或不存在时返回 404。

#### 参数

- `projectId` (string)，路径，必填，最小 1 个字符 — 项目编号。
- `executionId` (string)，路径，必填，最小 1 个字符 — 执行编号。

#### 返回

- `200` — 读取Agent 调试诊断进度或报告
  返回一个 [DebugResult](#debugresultagent-调试结果对象) 对象。
- 失败时返回 [ApiError](../conventions.md#apierror错误对象)：
  - 错误码见[错误码总表](error-codes.md)。

#### 示例

```sh
curl "https://<平台地址>/v1/projects/default/diagnosis/executions/execution-1/trace-diagnosis"
  -H "Authorization: Bearer <项目令牌>"
```

响应：

```json
{
  "row": {
    "id": "dbg-17",
    "status": "done",
    "ranAt": "2026-12-29T05:40:12.000Z"
  },
  "report": {
    "executionId": "execution-1",
    "generatedAt": "2026-12-29T05:40:12.000Z",
    "interactionHash": "9f86d081884c7d659a2feaa0c55ad015",
    "modelLabel": "default",
    "rootCause": null,
    "findings": [
      {
        "id": "f-1",
        "severity": "high",
        "summary": "第 3 步调用了未登记的工具。",
        "evidence": "span 4bf92f3577b34da6 的工具名为 lookup_order_v2。",
        "correctionGuidance": "在 Skill 中登记该工具，或恢复使用 lookup_order。",
        "confidence": 0.86,
        "supplementalEvidence": []
      }
    ],
    "detectorFindings": [],
    "issues": [],
    "phase1Grid": [],
    "stepRecords": [],
    "stats": {
      "stepCount": 6,
      "candidateWindowCount": 2,
      "issueCount": 1,
      "llmCallCount": 3,
      "durationMs": 4210
    }
  },
  "progress": {
    "runId": "dbg-17",
    "events": []
  },
  "cached": false
}
```

### 发起或重跑 Agent 调试诊断

`POST /v1/projects/{projectId}/diagnosis/executions/{executionId}/trace-diagnosis`

认证后根据执行编号和交互版本定位 Agent 调试诊断任务，同版本已完成结果可直接复用。强制重跑时重复的幂等键仍返回同一次提交。

#### 参数

- `projectId` (string)，路径，必填，最小 1 个字符 — 项目编号。
- `executionId` (string)，路径，必填，最小 1 个字符 — 执行编号。
- `Idempotency-Key` (string)，请求头，必填，最小 1 个字符 — 幂等键。
- 请求体（JSON，必填）：
  - `force` (boolean)，必填 — 是否强制重跑。

#### 返回

- `200` — 发起或重跑Agent 调试诊断
  返回一个 [DebugResult](#debugresultagent-调试结果对象) 对象。
- `202` — 新任务已受理，或返回同一执行上正在运行的任务
  返回一个 [DebugResult](#debugresultagent-调试结果对象) 对象。
- 失败时返回 [ApiError](../conventions.md#apierror错误对象)：
  - 错误码见[错误码总表](error-codes.md)。

#### 示例

```sh
curl -X POST "https://<平台地址>/v1/projects/default/diagnosis/executions/execution-1/trace-diagnosis"
  -H "Authorization: Bearer <项目令牌>"
  -H "Content-Type: application/json"
  -H "Idempotency-Key: fab2a655-669f-1fc3-4186-21046ca721b8"
  -d '{
    "force": false
  }'
```

响应：

```json
{
  "row": {
    "id": "dbg-17",
    "status": "done",
    "ranAt": "2026-12-29T05:40:12.000Z"
  },
  "report": {
    "executionId": "execution-1",
    "generatedAt": "2026-12-29T05:40:12.000Z",
    "interactionHash": "9f86d081884c7d659a2feaa0c55ad015",
    "modelLabel": "default",
    "rootCause": null,
    "findings": [
      {
        "id": "f-1",
        "severity": "high",
        "summary": "第 3 步调用了未登记的工具。",
        "evidence": "span 4bf92f3577b34da6 的工具名为 lookup_order_v2。",
        "correctionGuidance": "在 Skill 中登记该工具，或恢复使用 lookup_order。",
        "confidence": 0.86,
        "supplementalEvidence": []
      }
    ],
    "detectorFindings": [],
    "issues": [],
    "phase1Grid": [],
    "stepRecords": [],
    "stats": {
      "stepCount": 6,
      "candidateWindowCount": 2,
      "issueCount": 1,
      "llmCallCount": 3,
      "durationMs": 4210
    }
  },
  "progress": {
    "runId": "dbg-17",
    "events": []
  },
  "cached": false
}
```

### 删除 Agent 调试报告

`DELETE /v1/projects/{projectId}/diagnosis/executions/{executionId}/trace-diagnosis`

取消进行中的 Agent 调试诊断并拒绝迟到写入。任务已经结束时，取消当前报告在执行页的展示。

#### 参数

- `projectId` (string)，路径，必填，最小 1 个字符 — 项目编号。
- `executionId` (string)，路径，必填，最小 1 个字符 — 执行编号。

#### 返回

- `204` — 报告已删除或不存在
- 失败时返回 [ApiError](../conventions.md#apierror错误对象)：
  - 错误码见[错误码总表](error-codes.md)。
