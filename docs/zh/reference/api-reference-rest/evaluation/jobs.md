# 评分作业

## Asset（Benchmark 数据集资产对象）

```json
{
  "id": "1",
  "revision": "3",
  "digest": "sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
}
```

### 属性

- `id` (string)，必填，范围 1 到 256 个字符 — 编号。
- `revision` (string)，必填，范围 1 到 256 个字符 — 版本号，从 1 开始递增。
- `digest` (string)，必填，匹配 `^sha256:[0-9a-f]{64}$` — 内容摘要，格式为 `sha256:` 加 64 位十六进制。

## TraceSource（Trace 来源对象）

```json
{
  "traceId": "a1b2c3d4e5f60718293a4b5c6d7e8f90",
  "revision": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
}
```

### 属性

- `traceId` (string)，必填，匹配 `^[0-9a-f]{32}$` — Trace 编号。
- `revision` (string)，匹配 `^[0-9a-f]{64}$` — 版本号，从 1 开始递增。

## JobStatus（评分作业状态对象）

```json
{
  "id": "1",
  "state": "succeeded",
  "completedCases": 0,
  "totalCases": 0,
  "traceId": "a1b2c3d4e5f60718293a4b5c6d7e8f90",
  "source": "trace_rejudge"
}
```

### 属性

- `id` (string)，必填，范围 1 到 256 个字符 — 作业编号。
- `state` (enum)，必填，取值 `"queued"`、`"running"`、`"cancel_requested"`、`"cancelled"`、`"succeeded"`、`"failed"` — 作业状态。
- `completedCases` (integer)，必填，最小 0 — 已完成的用例数。
- `totalCases` (integer)，必填，最小 0 — 用例总数。
- `error` ([ApiError](../conventions.md#apierror错误对象)) — 作业失败的原因。
- `traceId` (string)，匹配 `^[0-9a-f]{32}$` — Trace 编号。
- `source` (enum)，取值 `"trace_rejudge"`、`"upload"`、`"direct"` — 作业来源：`trace_rejudge` Trace 重新评分，`upload` 上传，`direct` 直接发起。

## FailedCase（评分失败用例对象）

```json
{
  "caseId": "case-1",
  "evaluator": {
    "key": "task-completion",
    "version": "1",
    "config": {
      "id": "1",
      "revision": "3",
      "digest": "sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
    }
  },
  "error": {
    "code": "INTERNAL_ERROR",
    "error_id": "err-1",
    "request_id": "req-1",
    "message": "服务暂时不可用。",
    "retryable": true
  }
}
```

### 属性

- `caseId` (string)，必填，范围 1 到 256 个字符 — 用例编号。
- `evaluator` (`SchedulerEvaluator`)，必填 — 评估器引用，由标识和版本组成。
  - `key` (string)，必填，范围 1 到 256 个字符 — 标识键。
  - `version` (string)，必填，范围 1 到 256 个字符 — 版本号。
  - `config` ([Asset](#assetbenchmark-数据集资产对象)) — 配置内容。
- `error` ([ApiError](../conventions.md#apierror错误对象))，必填 — 错误信息。

## ScoredCase（已评分用例对象）

```json
{
  "caseId": "case-1",
  "evaluator": {
    "key": "task-completion",
    "version": "1",
    "config": {
      "id": "1",
      "revision": "3",
      "digest": "sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
    }
  },
  "score": 85.5,
  "minimum": 1,
  "maximum": 1
}
```

### 属性

- `caseId` (string)，必填，范围 1 到 256 个字符 — 用例编号。
- `evaluator` (`SchedulerEvaluator`)，必填 — 评估器引用，由标识和版本组成。
  - `key` (string)，必填，范围 1 到 256 个字符 — 标识键。
  - `version` (string)，必填，范围 1 到 256 个字符 — 版本号。
  - `config` ([Asset](#assetbenchmark-数据集资产对象)) — 配置内容。
- `score` (number)，必填 — 评估器给出的得分。
- `minimum` (number)，必填 — 分数下限。
- `maximum` (number)，必填 — 分数上限。
- `evidence` (object) — 评估器随评分产生的可选证据。内容随评估器和版本而定。

## 端点

### 创建可独立运行的评分作业

`POST /v1/projects/{projectId}/evaluation/jobs`

创建可独立运行的评分作业。

联调模式：EVALUATION_REQUESTS_MOCK=1；校验可访问的 Trace 与评测集，创建模拟评分任务。

#### 参数

- `projectId` (string)，路径，必填，范围 1 到 256 个字符 — 项目编号。
- `Idempotency-Key` (string)，请求头，必填，范围 8 到 128 个字符 — 幂等键。相同请求重复提交时使用相同的值。
- 请求体（JSON，必填）：
  - `mode` 为 `"score_only"`：
    - `mode` (enum)，必填，取值 `"score_only"` — 模式。
    - `dataset` ([Asset](#assetbenchmark-数据集资产对象))，必填
    - `evaluators` (array of `SchedulerEvaluator`)，必填，最小 1 项 — 评估器列表。
      - 每一项：
        - `key` (string)，必填，范围 1 到 256 个字符 — 标识键。
        - `version` (string)，必填，范围 1 到 256 个字符 — 版本号。
        - `config` ([Asset](#assetbenchmark-数据集资产对象)) — 配置内容。
    - `evidence` (array of object)，必填，最小 1 项 — 评分依据。
      - 每一项：
        - `caseId` (string)，必填，范围 1 到 256 个字符 — 用例编号。
        - `evidence` (object)，必填 — 评分依据。
          - `traceId` (string)，匹配 `^[0-9a-f]{32}$` — Trace 编号。
          - `artifact` ([Asset](#assetbenchmark-数据集资产对象))，必填
  - 或 `mode` 为 `"execute_then_score"`：
    - `mode` (enum)，必填，取值 `"execute_then_score"` — 模式。
    - `dataset` ([Asset](#assetbenchmark-数据集资产对象))，必填
    - `evaluators` (array of `SchedulerEvaluator`)，必填，最小 1 项 — 评估器列表。
      - 每一项：
        - `key` (string)，必填，范围 1 到 256 个字符 — 标识键。
        - `version` (string)，必填，范围 1 到 256 个字符 — 版本号。
        - `config` ([Asset](#assetbenchmark-数据集资产对象)) — 配置内容。
    - `executionTarget` (string)，必填，范围 1 到 256 个字符 — 执行目标，格式为 `<平台>:<Agent>`。
  - 或 基于可访问 Trace 的已有运行结果与已匹配的执行效果评测配置重新评分，并更新相关执行记录。：
    - `mode` (enum)，必填，取值 `"trace_rejudge"` — 模式。
    - `trace` ([TraceSource](#tracesourcetrace-来源对象))，必填

#### 返回

- `202` — 作业已登记
  返回一个对象，字段如下：
    - `id` (string)，必填，范围 1 到 256 个字符 — 编号。
- 失败时返回 [ApiError](../conventions.md#apierror错误对象)：
  - `400` — 无效请求
  - `401` — 缺少项目身份
  - `403` — 没有操作权限
  - `404` — 资源未找到
  - `409` — 版本、状态或幂等键冲突
  - `422` — 数据校验失败
  - `500` — 服务内部错误

#### 示例

```sh
curl -X POST "https://<平台地址>/v1/projects/default/evaluation/jobs"
  -H "Authorization: Bearer <项目令牌>"
  -H "Content-Type: application/json"
  -H "Idempotency-Key: idem-key-1"
  -d '{
    "mode": "execute_then_score",
    "dataset": {
      "id": "1",
      "revision": "3",
      "digest": "sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
    },
    "evaluators": [
      {
        "key": "task-completion",
        "version": "1",
        "config": {
          "id": "1",
          "revision": "3",
          "digest": "sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
        }
      }
    ],
    "executionTarget": "opencode:order-agent"
  }'
```

响应：

```json
{
  "id": "1"
}
```

### 按 Trace 查询关联作业

`GET /v1/projects/{projectId}/evaluation/jobs`

可用于找到导入后自动开始或前一次发起的评分作业。

联调模式：EVALUATION_REQUESTS_MOCK=1；仅返回当前操作者的 Trace 评分模拟任务。

#### 参数

- `projectId` (string)，路径，必填，范围 1 到 256 个字符 — 项目编号。
- `traceId` (string)，查询，必填，匹配 `^[0-9a-f]{32}$` — Trace 编号，32 位十六进制。
- `state` (enum)，查询，取值 `"active"`、`"all"` — active 包含已登记、运行中或已请求取消的任务。默认 active。

#### 返回

- `200` — 成功
  返回一个对象，字段如下：
    - `items` (array of [JobStatus](#jobstatus评分作业状态对象))，必填 — 当前页的记录列表。
- 失败时返回 [ApiError](../conventions.md#apierror错误对象)：
  - `400` — 无效请求
  - `401` — 缺少项目身份
  - `403` — 没有操作权限
  - `404` — 资源未找到
  - `409` — 版本、状态或幂等键冲突
  - `422` — 数据校验失败
  - `500` — 服务内部错误

#### 示例

```sh
curl "https://<平台地址>/v1/projects/default/evaluation/jobs?traceId=a1b2c3d4e5f60718293a4b5c6d7e8f90&state=active"
  -H "Authorization: Bearer <项目令牌>"
```

响应：

```json
{
  "items": []
}
```

### 读取评分作业进度

`GET /v1/projects/{projectId}/evaluation/jobs/{jobId}`

读取评分作业进度。

联调模式：EVALUATION_REQUESTS_MOCK=1；仅返回当前操作者的 Mock 任务。

#### 参数

- `projectId` (string)，路径，必填，范围 1 到 256 个字符 — 项目编号。
- `jobId` (string)，路径，必填，范围 1 到 256 个字符 — 作业编号。

#### 返回

- `200` — 成功
  返回一个 [JobStatus](#jobstatus评分作业状态对象) 对象。
- 失败时返回 [ApiError](../conventions.md#apierror错误对象)：
  - `400` — 无效请求
  - `401` — 缺少项目身份
  - `403` — 没有操作权限
  - `404` — 资源未找到
  - `409` — 版本、状态或幂等键冲突
  - `422` — 数据校验失败
  - `500` — 服务内部错误

#### 示例

```sh
curl "https://<平台地址>/v1/projects/default/evaluation/jobs/job-1"
  -H "Authorization: Bearer <项目令牌>"
```

响应：

```json
{
  "id": "1",
  "state": "succeeded",
  "completedCases": 0,
  "totalCases": 0,
  "traceId": "a1b2c3d4e5f60718293a4b5c6d7e8f90",
  "source": "trace_rejudge"
}
```

### 请求停止一个评分作业

`PUT /v1/projects/{projectId}/evaluation/jobs/{jobId}/cancellation`

同一作业的重复取消是幂等操作；已结束作业返回 already_terminal。

联调模式：EVALUATION_REQUESTS_MOCK=1；仅取消当前操作者的 Mock 任务。

#### 参数

- `projectId` (string)，路径，必填，范围 1 到 256 个字符 — 项目编号。
- `jobId` (string)，路径，必填，范围 1 到 256 个字符 — 作业编号。

#### 返回

- `200` — 成功
  返回一个对象，字段如下：
    - `state` (enum)，必填，取值 `"cancel_requested"`、`"cancelled"`、`"already_terminal"` — 状态。
- 失败时返回 [ApiError](../conventions.md#apierror错误对象)：
  - `400` — 无效请求
  - `401` — 缺少项目身份
  - `403` — 没有操作权限
  - `404` — 资源未找到
  - `409` — 版本、状态或幂等键冲突
  - `422` — 数据校验失败
  - `500` — 服务内部错误

#### 示例

```sh
curl -X PUT "https://<平台地址>/v1/projects/default/evaluation/jobs/job-1/cancellation"
  -H "Authorization: Bearer <项目令牌>"
```

响应：

```json
{
  "state": "cancel_requested"
}
```

### 按 Case、评估器读取评分作业结果

`GET /v1/projects/{projectId}/evaluation/jobs/{jobId}/results`

按 Case、评估器读取评分作业结果。

联调模式：EVALUATION_REQUESTS_MOCK=1；仅返回当前操作者已完成 Mock 任务的模拟评分。

#### 参数

- `projectId` (string)，路径，必填，范围 1 到 256 个字符 — 项目编号。
- `jobId` (string)，路径，必填，范围 1 到 256 个字符 — 作业编号。
- `cursor` (string)，查询，范围 1 到 256 个字符 — 分页游标；首页省略。
- `limit` (integer)，查询，范围 1 到 200，默认 `50` — 返回的最大条数。

#### 返回

- `200` — 成功
  返回一个对象，字段如下：
    - `items` (array of [ScoredCase](#scoredcase已评分用例对象) 或 [FailedCase](#failedcase评分失败用例对象))，必填 — 当前页的记录列表。
    - `nextCursor` (string)，范围 1 到 256 个字符 — 下一页游标；末页省略。
- 失败时返回 [ApiError](../conventions.md#apierror错误对象)：
  - `400` — 无效请求
  - `401` — 缺少项目身份
  - `403` — 没有操作权限
  - `404` — 资源未找到
  - `409` — 版本、状态或幂等键冲突
  - `422` — 数据校验失败
  - `500` — 服务内部错误

#### 示例

```sh
curl "https://<平台地址>/v1/projects/default/evaluation/jobs/job-1/results?cursor=0d4e5f6a-7b8c-4d9e-9f0a-1b2c3d4e5f6a&limit=50"
  -H "Authorization: Bearer <项目令牌>"
```

响应：

```json
{
  "items": []
}
```
