# A/B 评测任务

## GrayscaleTask（A/B 评测任务对象）

```json
{
  "kind": "grayscale",
  "id": "1",
  "taskName": "订单路由超时测试",
  "skillName": "order-routing",
  "skillVersion": 3,
  "createdAt": "2026-05-12T09:00:00.000Z",
  "configJson": {
    "taskDescription": "验证工具超时后的恢复能力。"
  },
  "activeRun": {
    "runId": "run-1",
    "status": "running"
  }
}
```

### 属性

- `kind` (enum)，必填，取值 `"grayscale"` — 任务类别，固定为 `grayscale`。
- `id` (string)，必填，范围 1 到 256 个字符 — 任务编号。
- `taskName` (string)，必填 — 任务名称。
- `skillName` (string)，必填，范围 1 到 256 个字符 — Skill 名称。
- `skillVersion` (integer)，必填，最小 1 — Skill 版本号。
- `createdAt` (string)，必填，format date-time — 创建时间。
- `error` ([ApiError](../conventions.md#apierror错误对象)) — 错误信息。
- `configJson` (object)，必填 — 任务配置。
  - `taskDescription` (string) — 任务说明。
  - `sourceMode` (enum)，取值 `"dataset"`、`"trace"` — 用例来源：`dataset` 为评测集，`trace` 为 Trace。
  - `inputs` (array of object) — 输入用例列表。
    - 每一项：
      - `id` (string)，必填 — 编号。
      - `label` (string)，必填 — 显示名称。
- `activeRun` (object)，必填，可为 null — 当前正在进行的运行；没有时为 `null`。
  - `runId` (string)，必填，范围 1 到 256 个字符 — 运行编号。
  - `status` (enum)，必填，取值 `"running"`、`"evaluating"` — 状态。

## GrayscaleDetail（A/B 评测任务详情对象）

```json
{
  "kind": "grayscale",
  "id": "1",
  "taskName": "订单路由超时测试",
  "skillName": "order-routing",
  "skillVersion": 3,
  "createdAt": "2026-05-12T09:00:00.000Z",
  "configJson": {
    "taskDescription": "验证工具超时后的恢复能力。"
  },
  "activeRun": {
    "runId": "run-1",
    "status": "running"
  },
  "caseStatesJson": {
    "key": {}
  }
}
```

### 属性

- `kind` (enum)，必填，取值 `"grayscale"` — 任务类别，固定为 `grayscale`。
- `id` (string)，必填，范围 1 到 256 个字符 — 任务编号。
- `taskName` (string)，必填 — 任务名称。
- `skillName` (string)，必填，范围 1 到 256 个字符 — Skill 名称。
- `skillVersion` (integer)，必填，最小 1 — Skill 版本号。
- `createdAt` (string)，必填，format date-time — 创建时间。
- `configJson` (object)，必填 — 任务配置。
  - `taskDescription` (string) — 任务说明。
  - `sourceMode` (enum)，取值 `"dataset"`、`"trace"` — 用例来源：`dataset` 为评测集，`trace` 为 Trace。
  - `inputs` (array of object) — 输入用例列表。
    - 每一项：
      - `id` (string)，必填 — 编号。
      - `label` (string)，必填 — 显示名称。
- `activeRun` (object)，必填，可为 null — 当前正在进行的运行；没有时为 `null`。
  - `runId` (string)，必填，范围 1 到 256 个字符 — 运行编号。
  - `status` (enum)，必填，取值 `"running"`、`"evaluating"` — 状态。
- `caseStatesJson` (object，值为 object)，必填 — 各用例的状态，键为用例编号。
  - 每一项：
    - `a` ([GrayscaleSide](#grayscalesideab-评测分组结果对象))
    - `b` ([GrayscaleSide](#grayscalesideab-评测分组结果对象))

## GrayscaleSide（A/B 评测分组结果对象）

```json
{
  "status": "pass",
  "score": 85.5,
  "output": "订单 ord-1001 路由至华东仓"
}
```

### 属性

- `status` (enum)，必填，取值 `"pending"`、`"running"`、`"executed"`、`"evaluating"`、`"pass"`、`"fail"` — 该组的运行状态。
- `score` (number)，范围 0 到 100 — 该组的得分。
- `output` (string) — 该组的输出内容。
- `traceIds` (array of string) — 关联的 Trace 编号列表。
- `error` ([ApiError](../conventions.md#apierror错误对象)) — 该组的错误信息。
- `runIndex` (integer)，最小 1 — 此条结果对应的运行序号。

## 端点

### 查询批量或灰度 A/B 评测任务

`GET /v1/projects/{projectId}/diagnosis/debug-tasks`

按 kind 查询最近 50 条当前项目可见任务，按创建时间倒序排列。

联调模式：EVALUATION_WORKBENCH_MOCK=1 返回灰度任务；EVALUATION_BATCH_MOCK=1 返回批量评测任务。

#### 参数

- `projectId` (string)，路径，必填，匹配 `^[A-Za-z0-9_-]{1,128}$` — 项目编号。
- `kind` (enum)，查询，必填，取值 `"grayscale"`、`"batch"` — 任务类别：`grayscale` 灰度 A/B 任务，`batch` 批量任务。

#### 返回

- `200` — 成功
  返回一个对象，字段如下：
    - `items` (array of [GrayscaleTask](#grayscaletaskab-评测任务对象) 或 [BatchTask](common.md#batchtask评测任务对象))，必填 — 当前页的记录列表。
- 失败时返回 [ApiError](../conventions.md#apierror错误对象)：
  - `400` — 请求参数有误
  - `401` — 凭据无效
  - `403` — 权限不足
  - `404` — 资源不可见或不存在
  - `503` — 评测服务暂不可用

#### 示例

```sh
curl "https://<平台地址>/v1/projects/default/diagnosis/debug-tasks?kind=batch"
  -H "Authorization: Bearer <项目令牌>"
```

响应：

```json
{
  "items": []
}
```

### 查询指定 A/B 任务及用例结果

`GET /v1/projects/{projectId}/diagnosis/grayscale-tasks/{taskId}`

仅返回已验证身份可见的任务、用例分组状态及已归档可读 Trace 的标识。

联调模式：EVALUATION_WORKBENCH_MOCK=1；仅查询工作台模拟任务。

#### 参数

- `projectId` (string)，路径，必填，匹配 `^[A-Za-z0-9_-]{1,128}$` — 项目编号。
- `taskId` (string)，路径，必填，范围 1 到 256 个字符 — 任务编号。

#### 返回

- `200` — 成功
  返回一个 [GrayscaleDetail](#grayscaledetailab-评测任务详情对象) 对象。
- 失败时返回 [ApiError](../conventions.md#apierror错误对象)：
  - `400` — 请求参数有误
  - `401` — 凭据无效
  - `403` — 权限不足
  - `404` — 资源不可见或不存在
  - `503` — 评测服务暂不可用

#### 示例

```sh
curl "https://<平台地址>/v1/projects/default/diagnosis/grayscale-tasks/task-1"
  -H "Authorization: Bearer <项目令牌>"
```

响应：

```json
{
  "kind": "grayscale",
  "id": "1",
  "taskName": "订单路由超时测试",
  "skillName": "order-routing",
  "skillVersion": 3,
  "createdAt": "2026-05-12T09:00:00.000Z",
  "configJson": {
    "taskDescription": "验证工具超时后的恢复能力。"
  },
  "activeRun": {
    "runId": "run-1",
    "status": "running"
  },
  "caseStatesJson": {
    "key": {}
  }
}
```

### 保存 A/B 任务名称及说明

`PATCH /v1/projects/{projectId}/diagnosis/grayscale-tasks/{taskId}`

保存 A/B 任务名称及说明。

联调模式：EVALUATION_WORKBENCH_MOCK=1；仅更新工作台模拟任务。

#### 参数

- `projectId` (string)，路径，必填，匹配 `^[A-Za-z0-9_-]{1,128}$` — 项目编号。
- `taskId` (string)，路径，必填，范围 1 到 256 个字符 — 任务编号。
- 请求体（JSON，必填）：
  - `taskName` (string)，必填，范围 1 到 120 个字符 — 任务名称。
  - `taskDescription` (string)，最大 1000 个字符 — 任务说明。

#### 返回

- `200` — 保存 A/B 任务名称及说明
  返回一个 [GrayscaleTask](#grayscaletaskab-评测任务对象) 对象。
- 失败时返回 [ApiError](../conventions.md#apierror错误对象)：
  - 错误响应的状态码分类见[REST API 通用约定](../conventions.md#状态码与错误分类)。

#### 示例

```sh
curl -X PATCH "https://<平台地址>/v1/projects/default/diagnosis/grayscale-tasks/task-1"
  -H "Authorization: Bearer <项目令牌>"
  -H "Content-Type: application/json"
  -d '{
    "taskName": "订单路由超时测试",
    "taskDescription": "验证工具超时后的恢复能力。"
  }'
```

响应：

```json
{
  "kind": "grayscale",
  "id": "1",
  "taskName": "订单路由超时测试",
  "skillName": "order-routing",
  "skillVersion": 3,
  "createdAt": "2026-05-12T09:00:00.000Z",
  "configJson": {
    "taskDescription": "验证工具超时后的恢复能力。"
  },
  "activeRun": {
    "runId": "run-1",
    "status": "running"
  }
}
```

### 启动、评分、终止或重试 A/B 任务

`POST /v1/projects/{projectId}/diagnosis/grayscale-tasks/{taskId}`

重试仅作用于指定用例、A/B 组和运行序号。启动及评分在任务固定的输入、Skill 版本和评估器范围内执行。

联调模式：EVALUATION_WORKBENCH_MOCK=1；仅支持工作台模拟任务的已接入动作。

#### 参数

- `projectId` (string)，路径，必填，匹配 `^[A-Za-z0-9_-]{1,128}$` — 项目编号。
- `taskId` (string)，路径，必填，范围 1 到 256 个字符 — 任务编号。
- `Idempotency-Key` (string)，请求头，必填，范围 1 到 128 个字符 — 幂等键。相同请求重复提交时使用相同的值。
- 请求体（JSON，必填）：
  - `action` 为 `"start"` 或 `"evaluate"`：
    - `action` (enum)，必填，取值 `"start"`、`"evaluate"` — 动作。
    - `caseIds` (array of string)，必填，范围 1 到 100 项 — 用例编号列表。
  - 或 `action` 为 `"retry-run"` 或 `"retry-execution"`：
    - `action` (enum)，必填，取值 `"retry-run"`、`"retry-execution"` — 动作。
    - `caseId` (string)，必填，最小 1 个字符 — 用例编号。
    - `side` (enum)，必填，取值 `"a"`、`"b"` — 所属灰度组：`A` 或 `B`。
    - `runIndex` (integer)，必填，最小 1 — 运行序号。
  - 或 `action` 为 `"abort"`：
    - `action` (enum)，必填，取值 `"abort"` — 动作。

#### 返回

- `202` — 启动、评分、终止或重试 A/B 任务
  返回一个对象，字段如下：
    - `id` (string)，必填 — 编号。
    - `state` (enum)，必填，取值 `"queued"`、`"running"`、`"cancelled"` — 状态。
- 失败时返回 [ApiError](../conventions.md#apierror错误对象)：
  - 错误响应的状态码分类见[REST API 通用约定](../conventions.md#状态码与错误分类)。

#### 示例

```sh
curl -X POST "https://<平台地址>/v1/projects/default/diagnosis/grayscale-tasks/task-1"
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

### 创建 A/B 任务

`POST /v1/projects/{projectId}/diagnosis/grayscale-tasks`

固定 A/B Skill、评估器和输入版本。A 组版本为 null 时使用不带 Skill 的基线。

联调模式：EVALUATION_WORKBENCH_MOCK=1；创建和读取当前调用者拥有的灰度模拟任务。

#### 参数

- `projectId` (string)，路径，必填，匹配 `^[A-Za-z0-9_-]{1,128}$` — 项目编号。
- `Idempotency-Key` (string)，请求头，必填，范围 1 到 128 个字符 — 幂等键。相同请求重复提交时使用相同的值。
- 请求体（JSON，必填）：
  - `taskName` (string)，必填，范围 1 到 120 个字符 — 任务名称。
  - `taskDescription` (string)，最大 1000 个字符 — 任务说明。
  - `skillName` (string)，必填，最小 1 个字符 — Skill 名称。
  - `versionA` (integer)，必填，最小 1，可为 null — A 组的 Skill 版本。
  - `versionB` (integer)，必填，最小 1 — B 组的 Skill 版本。
  - `evaluators` (array of object)，必填，最小 1 项 — 评估器列表。
    - 每一项：
      - `key` (string)，必填 — 评估器标识。
      - `version` (string)，必填 — 评估器版本号。
  - `autoEval` (boolean)，必填 — 执行完成后是否自动评分。
  - `source` (object 或 object)，必填 — 来源。

#### 返回

- `201` — 创建 A/B 任务
  返回一个 [GrayscaleTask](#grayscaletaskab-评测任务对象) 对象。
- 失败时返回 [ApiError](../conventions.md#apierror错误对象)：
  - 错误响应的状态码分类见[REST API 通用约定](../conventions.md#状态码与错误分类)。

#### 示例

```sh
curl -X POST "https://<平台地址>/v1/projects/default/diagnosis/grayscale-tasks"
  -H "Authorization: Bearer <项目令牌>"
  -H "Content-Type: application/json"
  -H "Idempotency-Key: idem-key-1"
  -d '{
    "taskName": "订单路由超时测试",
    "taskDescription": "验证工具超时后的恢复能力。",
    "skillName": "order-routing",
    "versionA": 3,
    "versionB": 4,
    "evaluators": [
      {
        "key": "task-completion",
        "version": "1"
      }
    ],
    "autoEval": true,
    "source": {
      "kind": "dataset",
      "dataset": {
        "id": "1",
        "revision": "3",
        "digest": "sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
      },
      "executionTarget": "opencode:order-agent"
    }
  }'
```

响应：

```json
{
  "kind": "grayscale",
  "id": "1",
  "taskName": "订单路由超时测试",
  "skillName": "order-routing",
  "skillVersion": 3,
  "createdAt": "2026-05-12T09:00:00.000Z",
  "configJson": {
    "taskDescription": "验证工具超时后的恢复能力。"
  },
  "activeRun": {
    "runId": "run-1",
    "status": "running"
  }
}
```
