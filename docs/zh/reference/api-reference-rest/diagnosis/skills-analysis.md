# Skills 步骤核验

核对一次执行的各个步骤是否符合 Skill 约定的流程，并给出改进建议。读取和发起共用同一路径。

## SkillsResult（Skills 核验结果对象）

```json
{
  "row": {
    "id": "dbg-21",
    "status": "done",
    "ranAt": "2026-12-29T06:02:44.000Z"
  },
  "skillsAnalysis": {
    "status": "done",
    "generatedAt": "2026-12-29T06:02:44.000Z",
    "reasonText": "关键动作覆盖完整。",
    "keyActionResults": [
      {
        "actionId": "lookup_order",
        "actionContent": "调用订单查询工具",
        "coverage": "covered",
        "severity": "low",
        "traceComparisonAnalysis": "执行第 2 步调用了该工具。",
        "skillImprovementSuggestion": ""
      }
    ],
    "skillSuggestions": []
  },
  "progress": {
    "runId": "dbg-21",
    "events": []
  },
  "cached": false
}
```

### 属性

- `row` (`DebugRun`)，必填 — 任务行，结构同 Agent 调试结果对象的 `row`。
  - `id` (string)，必填，最小 1 个字符 — 任务编号。
  - `status` (enum)，必填，取值 `"pending"`、`"running"`、`"done"`、`"failed"`、`"skipped"` — `pending`、`running`、`done`、`failed` 或 `skipped`。
  - `ranAt` (string)，format date-time — 最近一次运行时间。
  - `error` ([ApiError](../conventions.md#apierror错误对象)) — 失败原因。
- `skillsAnalysis` (`SkillsCheck`)，必填 — 核验结果。
  - `status` (enum)，必填，取值 `"pending"`、`"running"`、`"done"`、`"failed"`、`"skipped"` — `pending`、`running`、`done`、`failed` 或 `skipped`。
  - `generatedAt` (string)，format date-time — 结果生成时间。
  - `reasonText` (string) — 总体说明。
  - `keyActionResults` (array of object)，必填 — Skill 中每个关键动作的核验结果。
    - 每一项：
      - `actionId` (string)，必填，最小 1 个字符 — 动作标识和内容。
      - `actionContent` (string)，必填 — 动作标识和内容。
      - `coverage` (enum)，必填，取值 `"covered"`、`"partial"`、`"missing"`、`"not_applicable"` — `covered`、`partial`、`missing` 或 `not_applicable`。
      - `severity` (enum)，必填，取值 `"low"`、`"medium"`、`"high"` — `low`、`medium` 或 `high`。
      - `traceComparisonAnalysis` (string)，必填 — 与执行对比的分析。
      - `skillImprovementSuggestion` (string)，必填 — 对 Skill 的修改建议。
  - `skillSuggestions` (array of object)，必填 — 对 Skill 的整体建议，包含 `category`、`severity`、`summary`、`evidence` 和 `improvementSuggestion`。
    - 每一项：
      - `category` (string)，必填
      - `severity` (enum)，必填，取值 `"low"`、`"medium"`、`"high"`
      - `summary` (string)，必填
      - `evidence` (string)，必填
      - `improvementSuggestion` (string)，必填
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
- `cached` (boolean) — 是否复用了已有结果。

## 端点

### 读取 Skills 步骤核验

`GET /v1/projects/{projectId}/diagnosis/executions/{executionId}/trace-diagnosis/skills-analysis`

按执行编号读取 Skills 步骤核验的进度或已完成报告。核验结果列出各步骤是否符合 Skill 约定的流程，并给出对应的证据引用。

#### 参数

- `projectId` (string)，路径，必填，最小 1 个字符 — 项目编号。
- `executionId` (string)，路径，必填，最小 1 个字符 — 执行编号。

#### 返回

- `200` — 读取Skills 步骤核验进度或报告
  返回一个 [SkillsResult](#skillsresultskills-核验结果对象) 对象。
- 失败时返回 [ApiError](../conventions.md#apierror错误对象)：
  - 错误码见[错误码总表](error-codes.md)。

#### 示例

```sh
curl "https://<平台地址>/v1/projects/default/diagnosis/executions/execution-1/trace-diagnosis/skills-analysis"
  -H "Authorization: Bearer <项目令牌>"
```

响应：

```json
{
  "row": {
    "id": "dbg-21",
    "status": "done",
    "ranAt": "2026-12-29T06:02:44.000Z"
  },
  "skillsAnalysis": {
    "status": "done",
    "generatedAt": "2026-12-29T06:02:44.000Z",
    "reasonText": "关键动作覆盖完整。",
    "keyActionResults": [
      {
        "actionId": "lookup_order",
        "actionContent": "调用订单查询工具",
        "coverage": "covered",
        "severity": "low",
        "traceComparisonAnalysis": "执行第 2 步调用了该工具。",
        "skillImprovementSuggestion": ""
      }
    ],
    "skillSuggestions": []
  },
  "progress": {
    "runId": "dbg-21",
    "events": []
  },
  "cached": false
}
```

### 发起或重跑 Skills 步骤核验

`POST /v1/projects/{projectId}/diagnosis/executions/{executionId}/trace-diagnosis/skills-analysis`

认证后根据执行编号和交互版本定位 Skills 步骤核验任务，同版本已完成结果可直接复用。强制重跑时重复的幂等键仍返回同一次提交。

#### 参数

- `projectId` (string)，路径，必填，最小 1 个字符 — 项目编号。
- `executionId` (string)，路径，必填，最小 1 个字符 — 执行编号。
- `Idempotency-Key` (string)，请求头，必填，最小 1 个字符 — 幂等键。
- 请求体（JSON，必填）：
  - `force` (boolean)，必填 — 是否强制重跑。

#### 返回

- `200` — 发起或重跑Skills 步骤核验
  返回一个 [SkillsResult](#skillsresultskills-核验结果对象) 对象。
- `202` — 新任务已受理，或返回同一执行上正在运行的任务
  返回一个 [SkillsResult](#skillsresultskills-核验结果对象) 对象。
- 失败时返回 [ApiError](../conventions.md#apierror错误对象)：
  - 错误码见[错误码总表](error-codes.md)。

#### 示例

```sh
curl -X POST "https://<平台地址>/v1/projects/default/diagnosis/executions/execution-1/trace-diagnosis/skills-analysis"
  -H "Authorization: Bearer <项目令牌>"
  -H "Content-Type: application/json"
  -H "Idempotency-Key: 7533ab15-e6c9-b13c-7aab-c8da2b3b2c73"
  -d '{
    "force": false
  }'
```

响应：

```json
{
  "row": {
    "id": "dbg-21",
    "status": "done",
    "ranAt": "2026-12-29T06:02:44.000Z"
  },
  "skillsAnalysis": {
    "status": "done",
    "generatedAt": "2026-12-29T06:02:44.000Z",
    "reasonText": "关键动作覆盖完整。",
    "keyActionResults": [
      {
        "actionId": "lookup_order",
        "actionContent": "调用订单查询工具",
        "coverage": "covered",
        "severity": "low",
        "traceComparisonAnalysis": "执行第 2 步调用了该工具。",
        "skillImprovementSuggestion": ""
      }
    ],
    "skillSuggestions": []
  },
  "progress": {
    "runId": "dbg-21",
    "events": []
  },
  "cached": false
}
```
