# 实验管理

## CaseRow（实验用例行对象）

```json
{
  "id": "1",
  "input": "检查订单路由规则",
  "state": "completed",
  "expectedOutput": "订单 ord-1001 路由至华东仓",
  "actualOutput": "订单 ord-1001 路由至华东仓",
  "traceId": "a1b2c3d4e5f60718293a4b5c6d7e8f90"
}
```

### 属性

- `id` (string)，必填 — 实验用例编号。
- `input` (string)，必填 — 用例输入。
- `state` (enum)，必填，取值 `"queued"`、`"running"`、`"completed"`、`"failed"`、`"cancelled"` — 用例执行状态。
- `expectedOutput` (string) — 参考输出。
- `actualOutput` (string) — 实际输出。
- `comparisonSide` (enum)，取值 `"a"`、`"b"` — 该用例结果所属的工作台 A/B 组。
- `comparisonVersion` (integer)，最小 0 — 该组执行时固定的 Skill 版本。
- `comparisonCaseId` (string) — A/B 两组共用的输入用例编号。
- `datasetCaseId` (string) — 工作台用例在实验固定的评测集版本中的原始编号。监听及追加用例的实验用例编号可以与之不同。
- `traceId` (string) — Trace 编号。
- `progress` ([OrdinaryCaseExecution](common.md#ordinarycaseexecution普通用例执行信息对象)) — 执行进度。
- `notStarted` (boolean) — 用例是否尚未开始执行。
- `retry` ([OrdinaryCaseRetry](common.md#ordinarycaseretry普通用例重试信息对象)) — 重试信息。
- `failure` (object) — 该用例已保存的失败原因。部分评分仍可用时继续从对应评估器结果读取。
  - `code` (string)，必填 — 错误码。
  - `message` (string) — 说明信息。
  - `errorId` (string) — 错误定位编号。
- `executionSpanId` (string)，匹配 `^[0-9a-f]{16}$` — 子 Agent 的根 Span 或 Skill 工作台所选的输出 Span。省略时保留整条 Trace 证据。
- `traceRevision` (string) — Trace 版本号。

## Management（实验用例管理信息对象）

```json
{
  "id": "1",
  "name": "订单路由评测",
  "watchMode": true,
  "cases": [
    {
      "id": "1",
      "input": "检查订单路由规则",
      "state": "completed",
      "expectedOutput": "订单 ord-1001 路由至华东仓",
      "actualOutput": "订单 ord-1001 路由至华东仓",
      "traceId": "a1b2c3d4e5f60718293a4b5c6d7e8f90"
    }
  ],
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
      "traceId": "a1b2c3d4e5f60718293a4b5c6d7e8f90",
      "id": "1",
      "humanScore": 0,
      "humanReason": "参考答案有误，按实际结果修正。",
      "humanBy": "user-1",
      "humanAt": "2026-05-12T09:00:00.000Z"
    }
  ]
}
```

### 属性

- `id` (string)，必填 — 实验编号。
- `name` (string)，必填 — 实验名称。
- `watchMode` (boolean)，必填 — 是否监听新的 Trace 并自动加入实验。
- `cases` (array of [CaseRow](#caserow实验用例行对象))，必填 — 用例列表。
- `results` (array of [ManagedResult](common.md#managedresult实验结果管理信息对象))，必填 — 结果列表。
- `nextCursor` (string) — 下一页游标；末页省略。
- `caseTotal` (integer)，最小 0 — 用例总数。
- `casePage` (integer)，最小 1 — 当前页码，从 1 开始。

## PendingCancellation（待确认取消对象）

```json
{
  "id": "1",
  "experimentId": "7f2c3d4e-5a4b-4c6d-8e7f-9a0b1c2d3e4f",
  "caseId": "case-1",
  "state": "pending",
  "updatedAt": "2026-05-12T09:10:00.000Z"
}
```

### 属性

- `experimentDeleted` (boolean) — 实验已隐藏，执行方正在确认取消。
- `id` (string)，必填，范围 1 到 256 个字符 — 编号。
- `experimentId` (string)，必填，范围 1 到 256 个字符 — 实验编号。
- `caseId` (string)，范围 1 到 256 个字符 — 用例编号。
- `state` (enum)，必填，取值 `"pending"`、`"retry_needed"` — 状态。
- `error` ([ApiError](../conventions.md#apierror错误对象)) — 错误信息。
- `updatedAt` (string)，必填，format date-time — 最近更新时间。

## 端点

### 读取当前调用人的实验

`GET /v1/projects/{projectId}/evaluation/experiments`

按创建时间读取当前调用人的实验。未传分页参数时使用默认列表。

#### 参数

- `projectId` (string)，路径，必填，匹配 `^[A-Za-z0-9_-]{1,128}$` — 项目编号。
- `search` (string)，查询，最大 128 个字符 — 按实验名称、优化任务编号或 Skill 名称筛选。
- `kind` (enum)，查询，取值 `"dataset"`、`"trace"`、`"benchmark"`、`"skill"`、`"optimization"` — dataset 为数据集实验（含基准测试），trace 为执行轨迹实验。兼容按基准测试、关联 Skill 或优化任务筛选的旧参数值。
- `group` (enum)，查询，取值 `"task"` — 按优化任务折叠后分页。不能与 taskId 同时传入。
- `taskId` (string)，查询，匹配 `^[a-zA-Z0-9_-]{1,128}$` — 展开指定优化任务中的实验。不能与 group 同时传入。
- `limit` (integer)，查询，范围 1 到 100 — 返回的最大条数。
- `offset` (integer)，查询，范围 0 到 9007199254740991 — 跳过的记录数。

#### 返回

- `200` — 实验列表
  返回一个对象，字段如下：
    - `total` (integer)，最小 0 — 当前调用人可见且符合筛选条件的总数，折叠时同一优化任务只计一次
    - `items` (array of [Experiment](common.md#experiment实验对象))，必填 — 当前页的记录列表。
- 失败时返回 [ApiError](../conventions.md#apierror错误对象)：
  - 错误响应的状态码分类见[REST API 通用约定](../conventions.md#状态码与错误分类)。

#### 示例

```sh
curl "https://<平台地址>/v1/projects/default/evaluation/experiments?search=%E8%AE%A2%E5%8D%95%E8%B7%AF%E7%94%B1&kind=dataset&group=task&taskId=task-1&limit=50&offset=0"
  -H "Authorization: Bearer <项目令牌>"
```

响应：

```json
{
  "total": 1,
  "items": []
}
```

### 保存实验和固定的数据版本

`POST /v1/projects/{projectId}/evaluation/experiments`

保存实验和固定的数据版本。

#### 参数

- `projectId` (string)，路径，必填，匹配 `^[A-Za-z0-9_-]{1,128}$` — 项目编号。
- `Idempotency-Key` (string)，请求头，必填，范围 1 到 256 个字符 — 幂等键。相同请求重复提交时使用相同的值。
- 请求体（JSON，必填）：
  - `name` (string)，必填，范围 1 到 100 个字符 — 名称。
  - `plan` (`ExperimentPlan`)，必填 — 实验计划。

#### 返回

- `201` — 已保存的实验
  返回一个 [Experiment](common.md#experiment实验对象) 对象。
- 失败时返回 [ApiError](../conventions.md#apierror错误对象)：
  - 错误响应的状态码分类见[REST API 通用约定](../conventions.md#状态码与错误分类)。

#### 示例

```sh
curl -X POST "https://<平台地址>/v1/projects/default/evaluation/experiments"
  -H "Authorization: Bearer <项目令牌>"
  -H "Content-Type: application/json"
  -H "Idempotency-Key: idem-key-1"
  -d '{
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
    }
  }'
```

响应：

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

### 读取实验用例及评分管理信息

`GET /v1/projects/{projectId}/evaluation/experiments/{experimentId}`

读取固定资产和历史状态；指定 caseId 时精确返回这个用例及其结果，不受列表分页限制。页码查询返回已定位的 casePage 和实际 caseTotal。

联调模式：普通实验复用真实报告和指定评测集版本。示例实验仍由对应 Mock 提供。

#### 参数

- `projectId` (string)，路径，必填，最小 1 个字符 — 项目编号。
- `experimentId` (string)，路径，必填，最小 1 个字符 — 实验编号。
- `caseId` (string)，查询，最小 1 个字符 — 用例编号。
- `cursor` (string)，查询，最小 1 个字符 — 继续读取此游标之后的用例。与 page、focusCaseId 互斥。
- `limit` (integer)，查询，范围 1 到 200，默认 `50` — 返回的最大条数。
- `page` (integer)，查询，最小 1 — 从 1 开始的页码。超过尾页时返回尾页。
- `focusCaseId` (string)，查询，最小 1 个字符 — 实验内存在该用例时，返回包含该用例的页。

#### 返回

- `200` — 读取实验用例及评分管理信息
  返回一个 [Management](#management实验用例管理信息对象) 对象。
- 失败时返回 [ApiError](../conventions.md#apierror错误对象)：
  - 错误响应的状态码分类见[REST API 通用约定](../conventions.md#状态码与错误分类)。

#### 示例

```sh
curl "https://<平台地址>/v1/projects/default/evaluation/experiments/7f2c3d4e-5a4b-4c6d-8e7f-9a0b1c2d3e4f?caseId=case-1&cursor=0d4e5f6a-7b8c-4d9e-9f0a-1b2c3d4e5f6a&limit=50&page=1&focusCaseId=case-1"
  -H "Authorization: Bearer <项目令牌>"
```

响应：

```json
{
  "id": "1",
  "name": "订单路由评测",
  "watchMode": true,
  "cases": [
    {
      "id": "1",
      "input": "检查订单路由规则",
      "state": "completed",
      "expectedOutput": "订单 ord-1001 路由至华东仓",
      "actualOutput": "订单 ord-1001 路由至华东仓",
      "traceId": "a1b2c3d4e5f60718293a4b5c6d7e8f90"
    }
  ],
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
      "traceId": "a1b2c3d4e5f60718293a4b5c6d7e8f90",
      "id": "1",
      "humanScore": 0,
      "humanReason": "参考答案有误，按实际结果修正。",
      "humanBy": "user-1",
      "humanAt": "2026-05-12T09:00:00.000Z"
    }
  ]
}
```

### 重命名实验或停止自动跟踪

`PATCH /v1/projects/{projectId}/evaluation/experiments/{experimentId}`

重命名实验或停止自动跟踪。

#### 参数

- `projectId` (string)，路径，必填，最小 1 个字符 — 项目编号。
- `experimentId` (string)，路径，必填，最小 1 个字符 — 实验编号。
- 请求体（JSON，必填）：
  - 包含 `name`：
    - `name` (string)，必填，范围 1 到 120 个字符 — 名称。
  - 或 `watchMode` 为 `false`：
    - `watchMode` (enum)，必填，取值 `false` — 是否监听新的 Trace 并自动加入实验。

#### 返回

- `200` — 重命名实验或停止自动跟踪
  返回一个对象，字段如下：
    - 包含 `name`：
      - `name` (string)，必填 — 名称。
    - 或 `watchMode` 为 `false`：
      - `watchMode` (enum)，必填，取值 `false` — 是否监听新的 Trace 并自动加入实验。
- 失败时返回 [ApiError](../conventions.md#apierror错误对象)：
  - 错误响应的状态码分类见[REST API 通用约定](../conventions.md#状态码与错误分类)。

#### 示例

```sh
curl -X PATCH "https://<平台地址>/v1/projects/default/evaluation/experiments/7f2c3d4e-5a4b-4c6d-8e7f-9a0b1c2d3e4f"
  -H "Authorization: Bearer <项目令牌>"
  -H "Content-Type: application/json"
  -d '{
    "name": "订单路由评测"
  }'
```

响应：

```json
{
  "name": "订单路由评测"
}
```

### 删除实验

`DELETE /v1/projects/{projectId}/evaluation/experiments/{experimentId}`

先取消活动任务，保留清理所需的运行记录，完成后从实验列表移除。

联调模式：EVALUATION_EXPERIMENT_TRAJECTORY_MOCK=1 或 EVALUATION_WORKBENCH_MOCK=1；仅删除调用者拥有的模拟实验。

#### 参数

- `projectId` (string)，路径，必填，最小 1 个字符 — 项目编号。
- `experimentId` (string)，路径，必填，最小 1 个字符 — 实验编号。

#### 返回

- `200` — 删除实验
  返回一个对象，字段如下：
    - `deleted` (enum)，必填，取值 `true` — 是否已删除。
    - `cancellationPending` (boolean)，必填 — 是否正在等待取消确认。
- `202` — 等待取消活动任务后删除
  返回一个对象，字段如下：
    - `deleted` (enum)，必填，取值 `true` — 是否已删除。
    - `cancellationPending` (boolean)，必填 — 是否正在等待取消确认。
- 失败时返回 [ApiError](../conventions.md#apierror错误对象)：
  - 错误响应的状态码分类见[REST API 通用约定](../conventions.md#状态码与错误分类)。

#### 示例

```sh
curl -X DELETE "https://<平台地址>/v1/projects/default/evaluation/experiments/7f2c3d4e-5a4b-4c6d-8e7f-9a0b1c2d3e4f"
  -H "Authorization: Bearer <项目令牌>"
```

响应：

```json
{
  "deleted": true,
  "cancellationPending": true
}
```

### 以相同配置发起独立实验运行

`POST /v1/projects/{projectId}/evaluation/experiments/{experimentId}/copies`

复制源实验创建时固定的评测集、评估器、运行参数、Trace 来源和已选用例。生成独立实验名称和运行编号，普通实验不传请求体。工作进程按原执行端及版本领取；Benchmark 执行环境按其合同准备。同一幂等键重放原实验副本编号与运行编号。Harbor Job 题包超额时返回 HTTP 413。

联调模式：普通实验默认复用已保存的同版本评测计划并启动独立运行。工作台或 Benchmark 实验仍使用各自的联调实现。

#### 参数

- `projectId` (string)，路径，必填，最小 1 个字符 — 项目编号。
- `experimentId` (string)，路径，必填，最小 1 个字符 — 实验编号。
- `Idempotency-Key` (string)，请求头，必填，范围 1 到 128 个字符 — 幂等键。相同请求重复提交时使用相同的值。
- 请求体（JSON）：
  - `environment` (`PreparationReference`)，必填
    - `taskId` (string)，必填，范围 1 到 256 个字符 — 任务编号。
    - `contextDigest` (string)，必填，匹配 `^sha256:[0-9a-f]{64}$` — 环境准备上下文的摘要，用于校验准备结果是否仍然有效。

#### 返回

- `202` — 以相同配置发起独立实验运行
  返回一个对象，字段如下：
    - `id` (string)，必填 — 编号。
    - `runId` (string)，必填 — 运行编号。
- 失败时返回 [ApiError](../conventions.md#apierror错误对象)：
  - 错误响应的状态码分类见[REST API 通用约定](../conventions.md#状态码与错误分类)。

#### 示例

```sh
curl -X POST "https://<平台地址>/v1/projects/default/evaluation/experiments/7f2c3d4e-5a4b-4c6d-8e7f-9a0b1c2d3e4f/copies"
  -H "Authorization: Bearer <项目令牌>"
  -H "Content-Type: application/json"
  -H "Idempotency-Key: idem-key-1"
  -d '{
    "environment": {
      "taskId": "task-1",
      "contextDigest": "sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
    }
  }'
```

响应：

```json
{
  "id": "1",
  "runId": "run-1"
}
```

### 取消草稿或运行中的实验

`PUT /v1/projects/{projectId}/evaluation/experiments/{experimentId}/cancellation`

取消草稿或运行中的实验。

#### 参数

- `projectId` (string)，路径，必填，匹配 `^[A-Za-z0-9_-]{1,128}$` — 项目编号。
- `experimentId` (string)，路径，必填，format uuid — 实验编号。

#### 返回

- `200` — 取消后的实验状态
  返回一个 [ExperimentReport](common.md#experimentreport实验报告对象) 对象。
- 失败时返回 [ApiError](../conventions.md#apierror错误对象)：
  - 错误响应的状态码分类见[REST API 通用约定](../conventions.md#状态码与错误分类)。

#### 示例

```sh
curl -X PUT "https://<平台地址>/v1/projects/default/evaluation/experiments/7f2c3d4e-5a4b-4c6d-8e7f-9a0b1c2d3e4f/cancellation"
  -H "Authorization: Bearer <项目令牌>"
```

响应：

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

### 查询尚在等待退出确认或需要处理的实验删除

`GET /v1/projects/{projectId}/evaluation/experiments/cancellations`

查询尚在等待退出确认或需要处理的实验删除。

联调模式：EVALUATION_WORKBENCH_MOCK=1；读取调用者的工作台模拟实验待取消条目。

#### 参数

- `projectId` (string)，路径，必填，范围 1 到 256 个字符 — 项目编号。
- `cursor` (string)，查询，范围 1 到 256 个字符 — 分页游标；首页省略。
- `limit` (integer)，查询，范围 1 到 200，默认 `50` — 返回的最大条数。

#### 返回

- `200` — 成功
  返回一个对象，字段如下：
    - `items` (array of [PendingCancellation](#pendingcancellation待确认取消对象))，必填 — 当前页的记录列表。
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
curl "https://<平台地址>/v1/projects/default/evaluation/experiments/cancellations?cursor=0d4e5f6a-7b8c-4d9e-9f0a-1b2c3d4e5f6a&limit=50"
  -H "Authorization: Bearer <项目令牌>"
```

响应：

```json
{
  "items": []
}
```
