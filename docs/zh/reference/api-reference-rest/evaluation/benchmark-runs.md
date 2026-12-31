# Benchmark 执行上报

## NormalizedResult（归一化评分结果对象）

```json
{
  "status": "done",
  "verdict": "pass",
  "summary": "执行成功，路由结果正确。",
  "score": 85.5,
  "points": [
    {
      "label": "订单路由",
      "value": "订单已路由至华东仓",
      "total": 1,
      "score": 85.5
    }
  ],
  "evidence": {},
  "nativeMetrics": {}
}
```

### 属性

- `status` (enum)，必填，取值 `"done"`、`"failed"` — 评分状态：`done` 已完成，`failed` 失败。
- `verdict` (enum)，取值 `"pass"`、`"warn"`、`"fail"`、`"unknown"` — 评估结论：`pass` 通过，`warn` 警告，`fail` 失败，`unknown` 未知。
- `summary` (string)，必填 — 评分摘要。
- `score` (number)，必填，可为 null — 归一化后的百分制得分。
- `primaryMetric` (object) — 主要指标。
  - `key` (string)，必填，范围 1 到 256 个字符 — 标识键。
  - `value` (number 或 boolean)，必填 — 取值。
  - `aggregation` (enum)，必填，取值 `"boolean-rate"`、`"mean"` — 聚合方式：`boolean-rate` 为布尔比率，`mean` 为平均值。
- `points` (array of object)，必填 — 评分点列表。
  - 每一项：
    - `label` (string)，必填 — 显示名称。
    - `value` (string 或 number 或 boolean)，必填 — 取值。
    - `total` (number) — 总数。
    - `format` (enum)，取值 `"plain"`、`"percentage"`、`"ratio"` — 展示格式：`plain` 原值，`percentage` 百分数，`ratio` 比率。
    - `score` (number)，可为 null — 得分。
    - `evidence` (任意) — 任意 JSON 值，包括对象、数组、标量或 null。
- `evidence` (任意)，必填 — 评分依据，例如证据产物的编号和清理信息，结构由评分器决定。
- `nativeMetrics` (任意)，必填 — 评分器返回的原始指标数据，保留评分器的原始结构。
- `errorMessage` (string) — 评分失败的原因。

## 端点

### 设备上报 Agent 执行阶段

`POST /v1/projects/{projectId}/evaluation/benchmark/runs/{runId}/progress`

设备上报 Agent 执行阶段。

#### 参数

- `projectId` (string)，路径，必填，范围 1 到 256 个字符 — 项目编号。
- `runId` (string)，路径，必填，范围 1 到 256 个字符 — 运行编号。
- 请求体（JSON，必填）：
  - `kind` (enum)，必填，取值 `"execution"` — 制品类别。
  - `stage` (enum)，必填，取值 `"preparing"`、`"agent_running"`、`"collecting"`、`"uploading"`、`"cleaning"` — 当前阶段。
  - `progress` (object) — 执行进度。
    - `traceId` (string)，范围 1 到 256 个字符 — Trace 编号。
    - `harborTraceStatus` (enum)，取值 `"accepted"`、`"upload_failed"` — 仅限 Harbor Job 令牌。OTLP 上传后上报延迟的 Trace；状态为 `accepted` 时须同时提供 `traceId`。
    - `message` (string) — 说明信息。
    - `elapsedSeconds` (number)，最小 0 — 已运行的时长，单位为秒。
    - `stageStartedAt` (string)，format date-time — 当前阶段的开始时间。
    - `stageDeadlineAt` (string)，format date-time — 当前阶段的截止时间。
  - `occurredAt` (string)，必填，format date-time — 发生时间。

#### 返回

- `200` — 进度已接受，重复上报不会回退运行状态。
  返回一个对象，字段如下：
    - `accepted` (enum)，必填，取值 `true` — 是否已受理。
    - `desiredState` (enum)，必填，取值 `"continue"` — 期望达到的状态。
- 失败时返回 [ApiError](../conventions.md#apierror错误对象)：
  - `400` — 请求参数无效
  - `401` — 缺少有效身份
  - `403` — 无权访问当前资源
  - `404` — 资源不存在或不可见
  - `409` — 版本、状态或重复提交冲突
  - `413` — 请求或文件超过大小限制
  - `415` — 不支持的媒体类型或内容编码
  - `500` — 服务内部错误

#### 示例

```sh
curl -X POST "https://<平台地址>/v1/projects/default/evaluation/benchmark/runs/run-1/progress"
  -H "Authorization: Bearer <DeviceBearer>"
  -H "Content-Type: application/json"
  -d '{
    "kind": "execution",
    "stage": "preparing",
    "occurredAt": "2026-05-12T09:10:00.000Z"
  }'
```

响应：

```json
{
  "accepted": true,
  "desiredState": "continue"
}
```

### 设备提交执行终态并引用已上传的产物

`POST /v1/projects/{projectId}/evaluation/benchmark/runs/{runId}/complete`

设备提交执行终态并引用已上传的产物。

#### 参数

- `projectId` (string)，路径，必填，范围 1 到 256 个字符 — 项目编号。
- `runId` (string)，路径，必填，范围 1 到 256 个字符 — 运行编号。
- 请求体（JSON，必填）：
  - `kind` (enum)，必填，取值 `"execution"` — 制品类别。
  - `status` (enum)，必填，取值 `"succeeded"`、`"failed"` — 状态。
  - `artifacts` (array of object)，必填 — 制品展示配置列表。
    - 每一项：
      - `artifactId` (string)，必填，范围 1 到 256 个字符 — 制品编号。
      - `name` (string)，必填 — 名称。
      - `sha256` (string)，必填，匹配 `^sha256:[0-9a-f]{64}$` — 内容的 SHA-256 摘要。
  - `runFacts` (object)，必填 — 运行事实，由设备在完成时上报。
    - `harborTraceStatus` (enum)，取值 `"queued"`、`"missing_key"`、`"missing_atif"`、`"missing_trace"`、`"conversion_failed"`、`"upload_failed"` — 可选的 Trace 投递状态，与官方 Trial 结果无关。
    - `harborScoringStartedAt` (integer)，最小 1 — 可选的校验器开始时间，Unix 毫秒时间戳；Harbor 用例结果携带同一时间戳。
  - `cleanup` (object)，必填 — 环境清理结果。
  - `error` (object) — 错误信息。
    - `code` (string)，必填，范围 1 到 256 个字符 — 错误码。
    - `message` (string)，必填 — 错误说明。

#### 返回

- `200` — 接受执行终态。成功并包含所需产物时创建评分运行，缺少产物时保存 submission_invalid。相同终态可幂等重试。
  返回一个对象，字段如下：
    - `accepted` (enum)，必填，取值 `true` — 是否已受理。
    - `status` (string)，必填 — 状态。
    - `evaluationRunId` (string)，范围 1 到 256 个字符 — 评估运行编号。
- 失败时返回 [ApiError](../conventions.md#apierror错误对象)：
  - `400` — 请求参数无效
  - `401` — 缺少有效身份
  - `403` — 无权访问当前资源
  - `404` — 资源不存在或不可见
  - `409` — 版本、状态或重复提交冲突
  - `413` — 请求或文件超过大小限制
  - `415` — 不支持的媒体类型或内容编码
  - `422` — 内容或摘要校验失败
  - `500` — 服务内部错误

#### 示例

```sh
curl -X POST "https://<平台地址>/v1/projects/default/evaluation/benchmark/runs/run-1/complete"
  -H "Authorization: Bearer <DeviceBearer>"
  -H "Content-Type: application/json"
  -d '{
    "kind": "execution",
    "status": "succeeded",
    "artifacts": [
      {
        "artifactId": "artifact-1",
        "name": "订单路由评测",
        "sha256": "sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
      }
    ],
    "runFacts": {},
    "cleanup": {}
  }'
```

响应：

```json
{
  "accepted": true,
  "status": "completed"
}
```

### 执行评测的服务上报评分阶段

`POST /v1/projects/{projectId}/evaluation/benchmark/evaluations/{evaluationId}/progress`

执行评测的服务上报评分阶段。

#### 参数

- `projectId` (string)，路径，必填，范围 1 到 256 个字符 — 项目编号。
- `evaluationId` (string)，路径，必填，范围 1 到 256 个字符 — Benchmark 评估运行编号。
- 请求体（JSON，必填）：
  - `kind` (enum)，必填，取值 `"evaluation"` — 制品类别。
  - `stage` (enum)，必填，取值 `"downloading_artifacts"`、`"preparing_runtime"`、`"resolving_image"`、`"running_harness"`、`"collecting_evidence"`、`"uploading_evidence"`、`"cleaning"` — 当前阶段。
  - `progress` (object) — 执行进度。
    - `message` (string) — 说明信息。
    - `elapsedSeconds` (number)，最小 0 — 已运行的时长，单位为秒。
  - `occurredAt` (string)，必填，format date-time — 发生时间。

#### 返回

- `200` — 进度已接受，重复上报不会回退运行状态。
  返回一个对象，字段如下：
    - `accepted` (enum)，必填，取值 `true` — 是否已受理。
    - `desiredState` (enum)，必填，取值 `"continue"` — 期望达到的状态。
- 失败时返回 [ApiError](../conventions.md#apierror错误对象)：
  - `400` — 请求参数无效
  - `401` — 缺少有效身份
  - `403` — 无权访问当前资源
  - `404` — 资源不存在或不可见
  - `409` — 版本、状态或重复提交冲突
  - `413` — 请求或文件超过大小限制
  - `415` — 不支持的媒体类型或内容编码
  - `500` — 服务内部错误

#### 示例

```sh
curl -X POST "https://<平台地址>/v1/projects/default/evaluation/benchmark/evaluations/eval-1/progress"
  -H "Authorization: Bearer <EvaluationBearer>"
  -H "Content-Type: application/json"
  -d '{
    "kind": "evaluation",
    "stage": "downloading_artifacts",
    "occurredAt": "2026-05-12T09:10:00.000Z"
  }'
```

响应：

```json
{
  "accepted": true,
  "desiredState": "continue"
}
```

### 执行评测的服务提交原始评分与证据

`POST /v1/projects/{projectId}/evaluation/benchmark/evaluations/{evaluationId}/complete`

执行评测的服务提交原始评分与证据。

#### 参数

- `projectId` (string)，路径，必填，范围 1 到 256 个字符 — 项目编号。
- `evaluationId` (string)，路径，必填，范围 1 到 256 个字符 — 评估运行编号。
- 请求体（JSON，必填）：
  - `status` (enum)，必填，取值 `"completed"`、`"submission_invalid"`、`"failed"` — 状态。
  - `rawResult` (任意)，必填 — 任意 JSON 值，包括对象、数组、标量或 null。
  - `evidenceArtifactIds` (array of string)，必填 — 证据制品编号列表。
  - `runtimeFacts` (任意)，必填 — 任意 JSON 值，包括对象、数组、标量或 null。
  - `cleanup` (任意)，必填 — 任意 JSON 值，包括对象、数组、标量或 null。
  - `error` (object) — 错误信息。
    - `code` (string)，必填，范围 1 到 256 个字符 — 错误码。
    - `message` (string)，必填 — 错误说明。
    - `retryable` (boolean)，必填 — 为 `true` 时可以按同一操作契约重试。

#### 返回

- `200` — 已接受终态；如果完成结果归一化，同时返回归一化结果。
  返回一个对象，字段如下：
    - `accepted` (enum)，必填，取值 `true` — 是否已受理。
    - `evaluationStatus` (string)，必填 — 评估状态。
    - `normalizationStatus` (string)，必填 — 结果归一化状态。
    - `normalizedResult` ([NormalizedResult](#normalizedresult归一化评分结果对象))
- 失败时返回 [ApiError](../conventions.md#apierror错误对象)：
  - `400` — 请求参数无效
  - `401` — 缺少有效身份
  - `403` — 无权访问当前资源
  - `404` — 资源不存在或不可见
  - `409` — 版本、状态或重复提交冲突
  - `413` — 请求或文件超过大小限制
  - `415` — 不支持的媒体类型或内容编码
  - `422` — 内容或摘要校验失败
  - `500` — 服务内部错误

#### 示例

```sh
curl -X POST "https://<平台地址>/v1/projects/default/evaluation/benchmark/evaluations/eval-1/complete"
  -H "Authorization: Bearer <EvaluationBearer>"
  -H "Content-Type: application/json"
  -d '{
    "status": "completed",
    "rawResult": {},
    "evidenceArtifactIds": [
      "artifact-1"
    ],
    "runtimeFacts": {},
    "cleanup": {}
  }'
```

响应：

```json
{
  "accepted": true,
  "evaluationStatus": "done",
  "normalizationStatus": "done"
}
```
