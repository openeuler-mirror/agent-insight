# 用例诊断

针对实验中的某次评分发起诊断。确认前支持预览：服务读取用例、已保存评分与 Trace 版本，返回待诊断的输入快照；确认时若证据发生变化或原版本不可读，则返回 409。

## Run（用例诊断任务对象）

```json
{
  "id": "case-diag-7",
  "state": "completed",
  "inputHash": "2c26b46b68ffc68ff99b453c1d30413413422d706483bfa0f98a5e886266e7ae",
  "createdAt": "2026-12-29T07:00:00.000Z"
}
```

### 属性

- `id` (string)，必填 — 诊断编号。
- `state` (enum)，必填，取值 `"queued"`、`"running"`、`"completed"`、`"failed"`、`"cancelled"` — `queued`、`running`、`completed`、`failed` 或 `cancelled`。
- `inputHash` (string)，匹配 `^[a-f0-9]{64}$` — 诊断输入快照摘要，用于同一用例、相同证据和评分的任务复用。
- `createdAt` (string)，必填，format date-time — 创建时间。

## Preview（诊断预览对象）

```json
{
  "inputHash": "2c26b46b68ffc68ff99b453c1d30413413422d706483bfa0f98a5e886266e7ae",
  "snapshot": {
    "experimentName": "订单场景回归",
    "input": "帮我查一下订单 A-1024 的状态",
    "actualOutput": "订单 A-1024 已发货。",
    "referenceOutput": "订单 A-1024 已发货，预计明天送达。",
    "traceId": "4bf92f3577b34da6a3ce929d0e0e4736",
    "trigger": {
      "description": "订单查询"
    },
    "skill": {
      "name": "order-lookup",
      "version": 3,
      "digest": "1a2b3c4d5e6f708192a3b4c5d6e7f8091a2b3c4d5e6f708192a3b4c5d6e7f809"
    },
    "interactionCount": 6,
    "results": []
  },
  "capability": {
    "available": true,
    "missingEvidence": []
  }
}
```

### 属性

- `inputHash` (string)，必填，匹配 `^[a-f0-9]{64}$` — 本次输入快照的摘要。确认诊断时通过 `expectedInputHash` 回传。
- `snapshot` (object)，必填 — 输入快照。
  - `experimentName` (string) — 实验名称。
  - `input` (string)，必填 — 用例输入。
  - `actualOutput` (string)，必填 — 实际输出。
  - `referenceOutput` (string)，必填，可为 null — 预期输出。参考答案缺失时为 null。
  - `traceId` (string) — 执行对应的 Trace。
  - `executionSpanId` (string)，匹配 `^[0-9a-f]{16}$` — 子 Agent 的根 Span。省略时保留整条 Trace 证据。
  - `trigger` (object) — 触发测试实际使用的 Skill 描述。
    - `description` (string)，必填 — 触发测试实际使用的 Skill 描述。
  - `skill` (object) — 服务端已核对实际执行文件的 Skill 版本。
    - `name` (string)，必填 — Skill 名称。
    - `version` (integer)，必填 — Skill 版本。
    - `digest` (string)，必填 — Skill 文件摘要。
  - `traceRevision` (string) — 确认诊断时使用的可读取 Trace 版本
  - `interactionCount` (integer)，必填，最小 0 — 交互轮数。
  - `results` (array of [Result](#result评分摘要对象))，必填 — 可供选择的评分。
  - `artifacts` (array of object) — 评分引用的产物。
    - 每一项：
      - `id` (string)，必填 — 评分引用的产物编号。
      - `name` (string)，必填 — 产物名称。
      - `digest` (string)，必填 — 内容摘要。
      - `evaluationId` (string) — 产生该产物的评测编号。
      - `mediaType` (string) — 产物的媒体类型。
      - `sizeBytes` (integer)，最小 0 — 产物的字节长度。
- `capability` (`DiagnosisCapability`)，必填 — 当前是否允许发起诊断。
  - `available` (boolean)，必填 — 当前是否允许发起诊断。
  - `missingEvidence` (array of string)，必填 — 缺失的证据类型；`available` 为 `false` 时列出。
  - `code` (string) — 不可用时的原因码，例如 `DIAGNOSIS_EVIDENCE_REQUIRED` 或 `DIAGNOSIS_ARTIFACTS_UNREADABLE`。

## Result（评分摘要对象）

```json
{
  "id": "result-1",
  "evaluator": "rubric",
  "version": "1",
  "score": 60,
  "humanScore": null,
  "humanReason": null,
  "summary": "回答缺少预计送达时间",
  "evidence": {
    "spanId": "0bf92f3577b34da6"
  }
}
```

### 属性

- `id` (string)，必填 — 评分编号。发起诊断时通过 `resultIds` 选择。
- `evaluator` (string)，必填 — 评估器名称。
- `evidence` (object) — 评分引用的证据。
- `humanScore` (number)，可为 null — 人工评分。
- `humanReason` (string)，可为 null — 人工评分的理由。
- `score` (number)，必填，可为 null — 机器评分。
- `summary` (string) — 评分摘要。
- `version` (string) — 评估器版本。

## 端点

### 列出用例诊断

`GET /v1/projects/{projectId}/diagnosis/experiments/{experimentId}/cases/{caseId}/diagnoses`

读取指定实验用例最近一次诊断记录及可供选择的评分，用于核对诊断输入与报告来源。响应返回最多 10 项最近的诊断任务以及可选择的评分列表。

#### 参数

- `projectId` (string)，路径，必填，最小 1 个字符 — 项目编号。
- `experimentId` (string)，路径，必填，最小 1 个字符 — 实验编号。
- `caseId` (string)，路径，必填，最小 1 个字符 — 用例编号。

#### 返回

- `200` — 最近记录
  返回一个对象，字段如下：
    - `runs` (array of [Run](#run用例诊断任务对象))，必填，最大 10 项 — 最近的诊断任务，最多 10 项。
    - `candidates` (array of [Result](#result评分摘要对象))，必填 — 可供选择的评分。
- 失败时返回 [ApiError](../conventions.md#apierror错误对象)：
  - 错误码见[错误码总表](error-codes.md)。

#### 示例

```sh
curl "https://<平台地址>/v1/projects/default/diagnosis/experiments/exp-8/cases/case-3/diagnoses"
  -H "Authorization: Bearer <项目令牌>"
```

响应：

```json
{
  "runs": [
    {
      "id": "case-diag-7",
      "state": "completed",
      "inputHash": "2c26b46b68ffc68ff99b453c1d30413413422d706483bfa0f98a5e886266e7ae",
      "createdAt": "2026-12-29T07:00:00.000Z"
    }
  ],
  "candidates": [
    {
      "id": "result-1",
      "evaluator": "rubric",
      "version": "1",
      "score": 60,
      "humanScore": null,
      "humanReason": null
    }
  ]
}
```

### 预览或发起用例诊断

`POST /v1/projects/{projectId}/diagnosis/experiments/{experimentId}/cases/{caseId}/diagnoses`

预览读取用例、已保存评分和 Trace 版本；确认时证据变化或原版本不可读则返回 409。确认提交需要 Idempotency-Key。普通实验以选定版本的 Trace 运行规则诊断，报告附上所选评分。

#### 参数

- `projectId` (string)，路径，必填，最小 1 个字符 — 项目编号。
- `experimentId` (string)，路径，必填，最小 1 个字符 — 实验编号。
- `caseId` (string)，路径，必填，最小 1 个字符 — 用例编号。
- `Idempotency-Key` (string)，请求头，由可见字符组成，范围 1 到 128 个字符 — 发起诊断时必填，1 到 128 个可见字符；预览时不适用。
- 请求体（JSON，必填）：
  - `preview` 为 `true`：
    - `resultIds` (array of string)，必填，范围 1 到 30 项 — 选用的评分编号，1 到 30 项。
    - `preview` (enum)，必填，取值 `true` — 为 `true` 时只返回预览。
  - 或 包含 `expectedInputHash`：
    - `resultIds` (array of string)，必填，范围 1 到 30 项 — 选用的评分编号，1 到 30 项。
    - `expectedInputHash` (string)，必填，匹配 `^[a-f0-9]{64}$` — 发起诊断时必填，预览返回的 `inputHash`。
    - `background` (boolean) — 后台执行并保留每个实际诊断模块的状态；省略时沿用请求内执行。

#### 返回

- `200` — 确认前的输入快照
  返回一个 [Preview](#preview诊断预览对象) 对象。
- `202` — 已受理的诊断编号
  返回一个对象，字段如下：
    - `id` (string)，必填 — 诊断任务的编号。
    - `state` (enum)，必填，取值 `"queued"`、`"running"`、`"completed"`、`"failed"`、`"cancelled"` — 任务状态。同步执行且在请求内完成时直接返回终态。
- 失败时返回 [ApiError](../conventions.md#apierror错误对象)：
  - 错误码见[错误码总表](error-codes.md)。

#### 示例

```sh
curl -X POST "https://<平台地址>/v1/projects/default/diagnosis/experiments/exp-8/cases/case-3/diagnoses"
  -H "Authorization: Bearer <项目令牌>"
  -H "Content-Type: application/json"
  -d '{
    "resultIds": [
      "result-1"
    ],
    "preview": true
  }'
```

响应：

```json
{
  "inputHash": "2c26b46b68ffc68ff99b453c1d30413413422d706483bfa0f98a5e886266e7ae",
  "snapshot": {
    "experimentName": "订单场景回归",
    "input": "帮我查一下订单 A-1024 的状态",
    "actualOutput": "订单 A-1024 已发货。",
    "referenceOutput": "订单 A-1024 已发货，预计明天送达。",
    "traceId": "4bf92f3577b34da6a3ce929d0e0e4736",
    "trigger": {
      "description": "订单查询"
    },
    "skill": {
      "name": "order-lookup",
      "version": 3,
      "digest": "1a2b3c4d5e6f708192a3b4c5d6e7f8091a2b3c4d5e6f708192a3b4c5d6e7f809"
    },
    "interactionCount": 6,
    "results": []
  },
  "capability": {
    "available": true,
    "missingEvidence": []
  }
}
```
