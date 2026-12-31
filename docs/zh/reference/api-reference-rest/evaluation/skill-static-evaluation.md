# Skill 静态评测

## StaticEvaluation（静态评测对象）

```json
{
  "evaluationId": "eval-1",
  "ranAt": "2026-05-12T09:10:00.000Z",
  "status": "completed",
  "issuesCount": 0,
  "severityHistogram": {
    "high": 0,
    "medium": 0,
    "low": 0
  }
}
```

### 属性

- `evaluationId` (string)，必填，范围 1 到 256 个字符 — 评估编号。
- `ranAt` (string)，必填，format date-time — 执行时间。
- `status` (string)，必填 — 评估状态。
- `issuesCount` (integer)，必填，最小 0 — 发现的问题数量。
- `severityHistogram` (object)，必填 — 按严重级别统计的问题数。
  - `high` (integer)，必填，最小 0 — 高级别问题数。
  - `medium` (integer)，必填，最小 0 — 中级别问题数。
  - `low` (integer)，必填，最小 0 — 低级别问题数。
- `generator` (string)，可为 null — 评估器的生成方式；没有时为 `null`。
- `l2Scores` (object)，可为 null — 六维模型评分结果；没有时为 `null`。
  - `maximum` (enum)，取值 `5`、`100` — 六维模型评估为 5，仅规则检查为 100。
  - `scores` (object，值为 number) — 各维度的得分，键为维度名。
  - `comments` (object，值为 string) — 各维度的评语，键为维度名。

## StaticSummary（静态评测摘要对象）

```json
{
  "latest": {
    "evaluationId": "eval-1",
    "ranAt": "2026-05-12T09:10:00.000Z",
    "status": "completed",
    "issuesCount": 0,
    "severityHistogram": {
      "high": 0,
      "medium": 0,
      "low": 0
    }
  },
  "history": [
    {
      "evaluationId": "eval-1",
      "ranAt": "2026-05-12T09:10:00.000Z",
      "status": "completed",
      "issuesCount": 0,
      "severityHistogram": {
        "high": 0,
        "medium": 0,
        "low": 0
      }
    }
  ]
}
```

### 属性

- `latest` (object)，必填，可为 null — 最近一次评估；没有时为 `null`。
  - `evaluationId` (string)，必填，范围 1 到 256 个字符 — 评估编号。
  - `ranAt` (string)，必填，format date-time — 执行时间。
  - `status` (string)，必填 — 状态。
  - `issuesCount` (integer)，必填，最小 0 — 发现的问题数量。
  - `severityHistogram` (object)，必填 — 按严重级别统计的问题数。
    - `high` (integer)，必填，最小 0 — 高级别问题数。
    - `medium` (integer)，必填，最小 0 — 中级别问题数。
    - `low` (integer)，必填，最小 0 — 低级别问题数。
  - `generator` (string)，可为 null — 评估器的生成方式；没有时为 `null`。
  - `l2Scores` (object)，可为 null — 六维模型评分结果；没有时为 `null`。
    - `maximum` (enum)，取值 `5`、`100` — 六维模型评估为 5，仅规则检查为 100。
    - `scores` (object，值为 number) — 各维度的得分，键为维度名。
    - `comments` (object，值为 string) — 各维度的评语，键为维度名。
- `history` (array of [StaticEvaluation](#staticevaluation静态评测对象))，必填 — 历史评估列表。

## StaticIssue（静态评测问题对象）

```json
{
  "id": "1",
  "severity": "high",
  "summary": "执行成功，路由结果正确。",
  "dimension": "accuracy"
}
```

### 属性

- `id` (string)，必填 — 问题编号。
- `severity` (string)，必填 — 严重级别。
- `summary` (string)，必填 — 问题摘要。
- `dimension` (string)，必填 — 所属维度。
- `evidence` (string)，可为 null — 支撑该问题的证据。
- `reasoning` (string)，可为 null — 判定推理。
- `suggestedFix` (string)，可为 null — 建议的修复措施。

## StaticOverview（静态评测概览对象）

```json
{
  "skillName": "order-routing",
  "version": 0,
  "gate": {
    "state": "running",
    "highIssueCount": 0,
    "message": "服务暂时不可用。"
  },
  "evaluation": {
    "id": "1",
    "status": "completed",
    "ranAt": "2026-05-12T09:10:00.000Z",
    "durationMs": 0,
    "errorCode": "TOOL_TIMEOUT",
    "errorId": "err-1",
    "scores": {
      "task-completion": 0.85
    },
    "issues": [
      {
        "id": "1",
        "severity": "high",
        "summary": "执行成功，路由结果正确。",
        "dimension": "accuracy"
      }
    ]
  }
}
```

### 属性

- `skillName` (string)，必填，最小 1 个字符 — Skill 名称。
- `version` (integer)，必填，最小 0 — Skill 版本号，允许初始版本 0。
- `contentHash` (string)，最小 1 个字符 — 评估对象的正文摘要。
- `gate` (object)，必填 — 准入门禁的检查结果。
  - `state` (enum)，必填，取值 `"not_started"`、`"running"`、`"failed"`、`"stale"`、`"blocked"`、`"passed"` — 门禁状态。
  - `highIssueCount` (integer)，必填，最小 0 — 高级别问题数量。
  - `message` (string)，必填 — 门禁说明。
- `evaluation` (object)，必填，可为 null — 最近一次评估；没有时为 `null`。
  - `id` (string)，必填，最小 1 个字符 — 编号。
  - `status` (string)，必填 — 状态。
  - `ranAt` (string)，必填，format date-time — 执行时间。
  - `durationMs` (integer)，必填，最小 0，可为 null — 评估耗时，单位为毫秒；没有记录时为 `null`。
  - `errorMessage` (string) — 错误信息。
  - `errorCode` (string) — 错误码。
  - `errorId` (string) — 错误定位编号。
  - `scores` (object)，必填 — 六维模型评分结果。
    - `maximum` (enum)，取值 `5`、`100` — 六维模型评估为 5，仅规则检查为 100。旧记录可能省略该字段。
    - `scores` (object，值为 number) — 各维度的得分，键为维度名。
    - `comments` (object，值为 string) — 各维度的评语，键为维度名。
  - `issues` (array of [StaticIssue](#staticissue静态评测问题对象))，必填 — 发现的问题列表。

## StaticRun（静态评测运行对象）

```json
{
  "kind": "done",
  "reused": true
}
```

### 属性

- `kind` (enum)，必填，取值 `"running"`、`"done"`、`"failed"` — 运行类别。
- `overview` ([StaticOverview](#staticoverview静态评测概览对象))
- `task` (object) — 评估任务信息。
  - `id` (string)，必填 — 编号。
  - `type` (string)，必填 — 类型。
  - `status` (string)，必填 — 状态。
  - `skillName` (string)，必填 — Skill 名称。
  - `version` (integer)，必填，最小 0 — 版本号。
  - `resultId` (string) — 结果编号。
  - `targetRef` (string) — 评估对象的引用。
  - `errorCode` (string) — 错误码。
  - `errorId` (string) — 错误定位编号。
  - `errorMessage` (string) — 错误信息。
  - `createdAt` (string)，必填，format date-time — 创建时间。
  - `updatedAt` (string)，必填，format date-time — 最近更新时间。
- `reused` (boolean)，必填 — 是否复用了已有的评估结果。

## 端点

### 查询指定 Skill 版本的静态评测摘要

`GET /v1/projects/{projectId}/evaluation/skills/{name}/versions/{version}/evaluation-summary`

返回所选正式版本的最新记录和近期评估历史。未评估时 latest 为 null。

联调模式：EVALUATION_SPECIALIZED_MOCK=1；对已登记且可访问的 Skill 版本模拟静态检查和触发评测。

#### 参数

- `projectId` (string)，路径，必填，匹配 `^[A-Za-z0-9_-]{1,128}$` — 项目编号。
- `name` (string)，路径，必填，范围 1 到 256 个字符 — Skill 名称。
- `version` (integer)，路径，必填，最小 1 — Skill 版本号。

#### 返回

- `200` — 成功
  返回一个 [StaticSummary](#staticsummary静态评测摘要对象) 对象。
- 失败时返回 [ApiError](../conventions.md#apierror错误对象)：
  - `400` — 请求参数有误
  - `401` — 凭据无效
  - `403` — 权限不足
  - `404` — 资源不可见或不存在
  - `503` — 评测服务暂不可用

#### 示例

```sh
curl "https://<平台地址>/v1/projects/default/evaluation/skills/order-routing/versions/3/evaluation-summary"
  -H "Authorization: Bearer <项目令牌>"
```

响应：

```json
{
  "latest": {
    "evaluationId": "eval-1",
    "ranAt": "2026-05-12T09:10:00.000Z",
    "status": "completed",
    "issuesCount": 0,
    "severityHistogram": {
      "high": 0,
      "medium": 0,
      "low": 0
    }
  },
  "history": [
    {
      "evaluationId": "eval-1",
      "ranAt": "2026-05-12T09:10:00.000Z",
      "status": "completed",
      "issuesCount": 0,
      "severityHistogram": {
        "high": 0,
        "medium": 0,
        "low": 0
      }
    }
  ]
}
```

### 执行指定 Skill 版本的静态评测

`POST /v1/projects/{projectId}/evaluation/skills/{name}/versions/{version}/evaluate`

执行规则检查，使用账号当前启用的模型完成六维评估并保存结果。未启用模型时保存规则结果，模型评估失败时保存失败状态。重复的幂等键返回原评估编号。

联调模式：EVALUATION_SPECIALIZED_MOCK=1；对已登记且可访问的 Skill 版本模拟静态检查和触发评测。

#### 参数

- `projectId` (string)，路径，必填，匹配 `^[A-Za-z0-9_-]{1,128}$` — 项目编号。
- `name` (string)，路径，必填，范围 1 到 256 个字符 — Skill 名称。
- `version` (integer)，路径，必填，最小 1 — Skill 版本号。
- `Idempotency-Key` (string)，请求头，必填，范围 1 到 128 个字符 — 幂等键。相同请求重复提交时使用相同的值。

#### 返回

- `200` — 成功
  返回一个对象，字段如下：
    - `evaluationId` (string)，必填，范围 1 到 256 个字符 — 评估编号。
- 失败时返回 [ApiError](../conventions.md#apierror错误对象)：
  - `400` — 请求参数有误
  - `401` — 凭据无效
  - `403` — 权限不足
  - `404` — 资源不可见或不存在
  - `409` — 幂等或状态冲突
  - `503` — 评测服务暂不可用

#### 示例

```sh
curl -X POST "https://<平台地址>/v1/projects/default/evaluation/skills/order-routing/versions/3/evaluate"
  -H "Authorization: Bearer <项目令牌>"
  -H "Idempotency-Key: idem-key-1"
```

响应：

```json
{
  "evaluationId": "eval-1"
}
```

### 查看 Skill 静态评测与质量门禁

`GET /v1/projects/{projectId}/evaluation/skill-workbench/skills/{name}/versions/{version}/evaluations`

读取指定 Skill 的正式版本。内容变化后返回 stale。

联调模式：EVALUATION_WORKBENCH_MOCK=1；Skill 评测示例数据。

#### 参数

- `projectId` (string)，路径，必填，最小 1 个字符 — 项目编号。
- `name` (string)，路径，必填，最小 1 个字符 — Skill 名称。
- `version` (integer)，路径，必填，最小 0 — Skill 版本号。

#### 返回

- `200` — 请求成功
  返回一个 [StaticOverview](#staticoverview静态评测概览对象) 对象。
- 失败时返回 [ApiError](../conventions.md#apierror错误对象)：
  - 错误响应的状态码分类见[REST API 通用约定](../conventions.md#状态码与错误分类)。

#### 示例

```sh
curl "https://<平台地址>/v1/projects/default/evaluation/skill-workbench/skills/order-routing/versions/3/evaluations"
  -H "Authorization: Bearer <项目令牌>"
```

响应：

```json
{
  "skillName": "order-routing",
  "version": 0,
  "gate": {
    "state": "running",
    "highIssueCount": 0,
    "message": "服务暂时不可用。"
  },
  "evaluation": {
    "id": "1",
    "status": "completed",
    "ranAt": "2026-05-12T09:10:00.000Z",
    "durationMs": 0,
    "errorCode": "TOOL_TIMEOUT",
    "errorId": "err-1",
    "scores": {
      "task-completion": 0.85
    },
    "issues": [
      {
        "id": "1",
        "severity": "high",
        "summary": "执行成功，路由结果正确。",
        "dimension": "accuracy"
      }
    ]
  }
}
```

### 启动或重新运行 Skill 静态评测

`POST /v1/projects/{projectId}/evaluation/skill-workbench/skills/{name}/versions/{version}/evaluations`

结果仅适用于实际评测的正式版本。启用注册模型后返回六维评分及问题证据。仅规则检查时返回结构和安全两项。模型评估失败时可读取失败记录并重新评估。模型超时导致评分不完整时，evaluation.errorCode 为 WORKBENCH_STATIC_MODEL_TIMEOUT。

联调模式：EVALUATION_WORKBENCH_MOCK=1；Skill 评测示例数据。

#### 参数

- `projectId` (string)，路径，必填，最小 1 个字符 — 项目编号。
- `name` (string)，路径，必填，最小 1 个字符 — Skill 名称。
- `version` (integer)，路径，必填，最小 0 — Skill 版本号。
- `Idempotency-Key` (string)，请求头，必填，最小 1 个字符 — 幂等键。相同请求重复提交时使用相同的值。
- 请求体（JSON，必填）：
  - `formalAsset` (enum)，必填，取值 `true` — 是否为正式资产；为 `false` 时结果不纳入正式统计。
  - `force` (boolean) — 是否强制重新评估。

#### 返回

- `200` — 已返回评测结果
  返回一个 [StaticRun](#staticrun静态评测运行对象) 对象。
- `202` — 已接收或复用运行中任务
  返回一个 [StaticRun](#staticrun静态评测运行对象) 对象。
- 失败时返回 [ApiError](../conventions.md#apierror错误对象)：
  - 错误响应的状态码分类见[REST API 通用约定](../conventions.md#状态码与错误分类)。

#### 示例

```sh
curl -X POST "https://<平台地址>/v1/projects/default/evaluation/skill-workbench/skills/order-routing/versions/3/evaluations"
  -H "Authorization: Bearer <项目令牌>"
  -H "Content-Type: application/json"
  -H "Idempotency-Key: idem-key-1"
  -d '{
    "formalAsset": true
  }'
```

响应：

```json
{
  "kind": "done",
  "reused": true
}
```
