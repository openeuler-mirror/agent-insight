# 批量评测任务

## BatchTaskDetail（评测任务详情对象）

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
  },
  "rows": [
    {
      "id": "1",
      "input": "检查订单路由规则",
      "status": "pass",
      "score": 85.5,
      "traceId": "a1b2c3d4e5f60718293a4b5c6d7e8f90"
    }
  ]
}
```

### 属性

- `id` (string)，必填 — 任务编号。
- `kind` (enum)，必填，取值 `"batch"` — 任务类别，固定为 `batch`。
- `taskName` (string)，必填，范围 1 到 120 个字符 — 任务名称。
- `createdAt` (string)，必填，format date-time — 创建时间。
- `config` ([BatchConfig](common.md#batchconfig评测任务配置对象))，必填 — 评测任务配置。
- `activeRun` (object)，必填，可为 null — 当前正在进行的运行；没有时为 `null`。
  - `id` (string)，必填 — 编号。
  - `state` (enum)，必填，取值 `"running"`、`"evaluating"` — 状态。
- `rows` (array of object)，必填 — 用例执行明细列表。
  - 每一项：
    - `id` (string)，必填 — 编号。
    - `input` (string)，必填 — 输入内容。
    - `status` (enum)，必填，取值 `"pending"`、`"running"`、`"executed"`、`"evaluating"`、`"pass"`、`"fail"` — 状态。
    - `score` (number) — 得分。
    - `traceId` (string) — Trace 编号。
    - `canEvaluate` (boolean) — 该评测集用例已有保存的执行输出，可单独发起评分。
    - `error` (object) — 错误信息。
      - `code` (string)，必填 — 错误码。
      - `message` (string)，必填 — 错误说明。
      - `errorId` (string)，必填 — 错误定位编号。

## BatchAction（评测任务操作对象）

```json
{
  "action": "start",
  "caseIds": [
    "case-1"
  ]
}
```

### 属性

- `action` 为 `"start"`：
  - `action` (enum)，必填，取值 `"start"` — 要执行的操作：`evaluate` 开始评分，`abort` 终止任务。
  - `caseIds` (array of string)，必填，范围 1 到 100 项 — 用例编号列表。
- 或 `action` 为 `"evaluate"`：
  - `action` (enum)，必填，取值 `"evaluate"` — 要执行的操作：`evaluate` 开始评分，`abort` 终止任务。
  - `traces` (array of object)，必填，范围 1 到 100 项 — Trace 列表。
    - 每一项：
      - `traceId` (string)，必填，匹配 `^[a-f0-9]{32}$` — Trace 编号。
      - `revision` (string)，必填，匹配 `^[a-f0-9]{64}$` — 版本号，从 1 开始递增。
      - `reference` (string)，范围 1 到 4096 个字符 — 用户输入的参考答案。选用依赖参考答案的评估器时，本字段必须提供。
- 或 `action` 为 `"abort"`：
  - `action` (enum)，必填，取值 `"abort"` — 要执行的操作：`evaluate` 开始评分，`abort` 终止任务。
- 或 `action` 为 `"retry-execute"` 或 `"retry-evaluate"`：
  - `action` (enum)，必填，取值 `"retry-execute"`、`"retry-evaluate"` — 要执行的操作：`evaluate` 开始评分，`abort` 终止任务。
  - `caseIds` (array of string)，必填，范围 1 到 1 项 — 用例编号列表。

## 端点

### 创建批量评测任务

`POST /v1/projects/{projectId}/diagnosis/batch-tasks`

固定评估器版本；评测集模式额外固定评测集版本、摘要和执行目标。

#### 参数

- `projectId` (string)，路径，必填，最小 1 个字符 — 项目编号。
- `Idempotency-Key` (string)，请求头，必填，最小 1 个字符 — 幂等键。相同请求重复提交时使用相同的值。
- 请求体（JSON，必填）：
  - `taskName` (string)，必填，范围 1 到 120 个字符 — 任务名称。
  - `config` ([BatchConfig](common.md#batchconfig评测任务配置对象))，必填 — 配置内容。

#### 返回

- `201` — 创建批量评测任务
  返回一个 [BatchTask](common.md#batchtask评测任务对象) 对象。
- 失败时返回 [ApiError](../conventions.md#apierror错误对象)：
  - 错误响应的状态码分类见[REST API 通用约定](../conventions.md#状态码与错误分类)。

#### 示例

```sh
curl -X POST "https://<平台地址>/v1/projects/default/diagnosis/batch-tasks"
  -H "Authorization: Bearer <项目令牌>"
  -H "Content-Type: application/json"
  -H "Idempotency-Key: idem-key-1"
  -d '{
    "taskName": "订单路由超时测试",
    "config": {
      "sourceMode": "trace",
      "evaluators": [
        {
          "key": "task-completion",
          "version": "1"
        }
      ]
    }
  }'
```

响应：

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

### 读取批次与逐用例状态

`GET /v1/projects/{projectId}/diagnosis/batch-tasks/{taskId}`

读取批次与逐用例状态。

#### 参数

- `projectId` (string)，路径，必填，最小 1 个字符 — 项目编号。
- `taskId` (string)，路径，必填，最小 1 个字符 — 任务编号。

#### 返回

- `200` — 读取批次与逐用例状态
  返回一个 [BatchTaskDetail](#batchtaskdetail评测任务详情对象) 对象。
- 失败时返回 [ApiError](../conventions.md#apierror错误对象)：
  - 错误响应的状态码分类见[REST API 通用约定](../conventions.md#状态码与错误分类)。

#### 示例

```sh
curl "https://<平台地址>/v1/projects/default/diagnosis/batch-tasks/task-1"
  -H "Authorization: Bearer <项目令牌>"
```

响应：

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
  },
  "rows": [
    {
      "id": "1",
      "input": "检查订单路由规则",
      "status": "pass",
      "score": 85.5,
      "traceId": "a1b2c3d4e5f60718293a4b5c6d7e8f90"
    }
  ]
}
```

### 更新批次名称

`PATCH /v1/projects/{projectId}/diagnosis/batch-tasks/{taskId}`

更新批次名称。

#### 参数

- `projectId` (string)，路径，必填，最小 1 个字符 — 项目编号。
- `taskId` (string)，路径，必填，最小 1 个字符 — 任务编号。
- 请求体（JSON，必填）：
  - `taskName` (string)，必填，范围 1 到 120 个字符 — 任务名称。

#### 返回

- `200` — 更新批次名称
  返回一个 [BatchTask](common.md#batchtask评测任务对象) 对象。
- 失败时返回 [ApiError](../conventions.md#apierror错误对象)：
  - 错误响应的状态码分类见[REST API 通用约定](../conventions.md#状态码与错误分类)。

#### 示例

```sh
curl -X PATCH "https://<平台地址>/v1/projects/default/diagnosis/batch-tasks/task-1"
  -H "Authorization: Bearer <项目令牌>"
  -H "Content-Type: application/json"
  -d '{
    "taskName": "订单路由超时测试"
  }'
```

响应：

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

### 提交评测、终止或重试

`POST /v1/projects/{projectId}/diagnosis/batch-tasks/{taskId}`

start 执行指定评测集用例。evaluate 固定并使用选中 Trace 的版本。单行重试只影响指定用例和执行阶段。

#### 参数

- `projectId` (string)，路径，必填，最小 1 个字符 — 项目编号。
- `taskId` (string)，路径，必填，最小 1 个字符 — 任务编号。
- `Idempotency-Key` (string)，请求头，必填，最小 1 个字符 — 幂等键。相同请求重复提交时使用相同的值。
- 请求体（JSON，必填）：[BatchAction](#batchaction评测任务操作对象)，属性见上文。

#### 返回

- `202` — 执行、评分、终止或重试
  返回一个对象，字段如下：
    - `id` (string)，必填 — 编号。
    - `state` (enum)，必填，取值 `"queued"`、`"running"`、`"cancelled"` — 状态。
- 失败时返回 [ApiError](../conventions.md#apierror错误对象)：
  - 错误响应的状态码分类见[REST API 通用约定](../conventions.md#状态码与错误分类)。

#### 示例

```sh
curl -X POST "https://<平台地址>/v1/projects/default/diagnosis/batch-tasks/task-1"
  -H "Authorization: Bearer <项目令牌>"
  -H "Content-Type: application/json"
  -H "Idempotency-Key: idem-key-1"
  -d '{
    "action": "start",
    "caseIds": [
      "case-1"
    ]
  }'
```

响应：

```json
{
  "id": "1",
  "state": "running"
}
```
