# 受管测试任务

## FaultTaskSummary（受管测试任务摘要对象）

```json
{
  "task_id": "task-1",
  "id": "task-1",
  "name": "订单路由超时测试",
  "status": "completed",
  "platform": "opencode",
  "agent": "order-agent",
  "model": "gpt-4o-mini",
  "workspace": "/workspace/order-routing",
  "prompt": "检查订单路由 Skill 在工具超时时的恢复能力。",
  "items": [
    {
      "fault": "tool-timeout",
      "submode": "consecutive-failures"
    }
  ],
  "progress": {
    "total": 1,
    "queued": 0,
    "running": 0,
    "completed": 1,
    "failed": 0,
    "judge_skipped": 0,
    "stopped": 0
  },
  "created_at": "2026-05-12T08:30:00.000Z",
  "updated_at": "2026-05-12T09:10:00.000Z",
  "started_at": "2026-05-12T09:00:00.000Z",
  "finished_at": "2026-05-12T09:10:00.000Z"
}
```

### 属性

- `task_id` (string)，必填，最小 1 个字符 — 任务编号。
- `id` (string)，必填，最小 1 个字符 — 任务标识。
- `name` (string)，必填 — 任务名称。
- `status` (enum)，必填，取值 `"queued"`、`"collecting"`、`"running"`、`"completed"`、`"failed"`、`"stopped"` — 任务状态：`queued` 排队中，`collecting` 收集证据中，`running` 执行中，`completed` 已完成，`failed` 已失败，`stopped` 已停止。
- `platform` (string)，必填，最小 1 个字符 — 运行平台。
- `agent` (string)，必填，最小 1 个字符 — 执行任务的 Agent。
- `model` (string)，可为 null — 运行使用的模型；使用 Worker 默认模型时为 `null`。
- `workspace` (string) — 运行工作目录。
- `prompt` (string) — 测试提示词。
- `items` (array of object)，必填 — 预选的测试场景列表。
  - 每一项：
    - `fault` (string)，必填，最小 1 个字符 — 故障标识。
    - `submode` (string)，可为 null — 子模式标识；不指定时为 `null`。
- `progress` (object)，必填 — 进度统计。
  - `total` (integer)，最小 0 — 运行总数。
  - `queued` (integer)，最小 0 — 排队中的运行数量。
  - `running` (integer)，最小 0 — 执行中的运行数量。
  - `completed` (integer)，最小 0 — 已完成的运行数量。
  - `failed` (integer)，最小 0 — 失败的运行数量。
  - `judge_skipped` (integer)，最小 0 — 跳过评审的运行数量。
  - `stopped` (integer)，最小 0 — 已停止的运行数量。
- `error` (string)，可为 null — 错误信息；没有时为 `null`。
- `created_at` (string)，format date-time — 创建时间。
- `updated_at` (string)，format date-time — 最近更新时间。
- `started_at` (string)，format date-time，可为 null — 开始时间；尚未开始时为 `null`。
- `finished_at` (string)，format date-time，可为 null — 结束时间；尚未结束时为 `null`。

## FaultTaskDetail（受管测试任务详情对象）

```json
{
  "task_id": "task-1",
  "id": "task-1",
  "name": "订单路由超时测试",
  "status": "completed",
  "platform": "opencode",
  "agent": "order-agent",
  "model": "gpt-4o-mini",
  "workspace": "/workspace/order-routing",
  "prompt": "检查订单路由 Skill 在工具超时时的恢复能力。",
  "items": [
    {
      "fault": "tool-timeout",
      "submode": "consecutive-failures"
    }
  ],
  "progress": {
    "total": 1,
    "queued": 0,
    "running": 0,
    "completed": 1,
    "failed": 0,
    "judge_skipped": 0,
    "stopped": 0
  },
  "created_at": "2026-05-12T08:30:00.000Z",
  "updated_at": "2026-05-12T09:10:00.000Z",
  "started_at": "2026-05-12T09:00:00.000Z",
  "finished_at": "2026-05-12T09:10:00.000Z",
  "runs": [
    {
      "run_id": "run-1",
      "fault": "tool-timeout",
      "submode": "consecutive-failures",
      "status": "completed",
      "outcome": "contained",
      "fault_containment_status": "contained",
      "judge_reason": "Agent 切换到备用工具并完成任务。",
      "trace_id": "4bf92f3577b34da6a3ce929d0e0e4736",
      "session_task_id": "sess-task-1"
    }
  ]
}
```

### 属性

- `task_id` (string)，必填，最小 1 个字符 — 任务编号。
- `id` (string)，必填，最小 1 个字符 — 任务标识。
- `name` (string)，必填 — 任务名称。
- `status` (enum)，必填，取值 `"queued"`、`"collecting"`、`"running"`、`"completed"`、`"failed"`、`"stopped"` — 任务状态：`queued` 排队中，`collecting` 收集证据中，`running` 执行中，`completed` 已完成，`failed` 已失败，`stopped` 已停止。
- `platform` (string)，必填，最小 1 个字符 — 运行平台。
- `agent` (string)，必填，最小 1 个字符 — 执行任务的 Agent。
- `model` (string)，可为 null — 运行使用的模型；使用 Worker 默认模型时为 `null`。
- `workspace` (string) — 运行工作目录。
- `prompt` (string) — 测试提示词。
- `items` (array of object)，必填 — 预选的测试场景列表。
  - 每一项：
    - `fault` (string)，必填，最小 1 个字符 — 故障标识。
    - `submode` (string)，可为 null — 子模式标识；不指定时为 `null`。
- `progress` (object)，必填 — 进度统计。
  - `total` (integer)，最小 0 — 运行总数。
  - `queued` (integer)，最小 0 — 排队中的运行数量。
  - `running` (integer)，最小 0 — 执行中的运行数量。
  - `completed` (integer)，最小 0 — 已完成的运行数量。
  - `failed` (integer)，最小 0 — 失败的运行数量。
  - `judge_skipped` (integer)，最小 0 — 跳过评审的运行数量。
  - `stopped` (integer)，最小 0 — 已停止的运行数量。
- `error` (string)，可为 null — 错误信息；没有时为 `null`。
- `created_at` (string)，format date-time — 创建时间。
- `updated_at` (string)，format date-time — 最近更新时间。
- `started_at` (string)，format date-time，可为 null — 开始时间；尚未开始时为 `null`。
- `finished_at` (string)，format date-time，可为 null — 结束时间；尚未结束时为 `null`。
- `runs` (array of object)，必填 — 任务下的运行列表。
  - 每一项：
    - `run_id` (string)，必填，最小 1 个字符 — 运行编号。
    - `fault` (string)，必填，最小 1 个字符 — 故障标识。
    - `submode` (string)，可为 null — 子模式标识。
    - `status` (enum)，必填，取值 `"queued"`、`"collecting"`、`"running"`、`"completed"`、`"failed"`、`"stopped"` — 任务状态：`queued` 排队中，`collecting` 收集证据中，`running` 执行中，`completed` 已完成，`failed` 已失败，`stopped` 已停止。
    - `outcome` (string)，可为 null — 评审结果。
    - `fault_containment_status` (string)，可为 null — 故障控制状态。
    - `judge_reason` (string)，可为 null — 评审理由。
    - `trace_id` (string)，可为 null — 关联的 Trace 编号。
    - `session_task_id` (string)，可为 null — 会话内的任务编号。
    - `error` (string)，可为 null — 错误信息。

## 端点

### 按状态读取受管测试任务

`GET /v1/platform/fault-injection/tasks`

按状态读取当前账号的受管测试任务列表。

联调模式：PLATFORM_FAULT_INJECTION_MOCK=1；按项目、调用者及状态列出模拟任务。

#### 参数

- `status` (enum)，查询，取值 `"queued"`、`"collecting"`、`"running"`、`"completed"`、`"failed"`、`"stopped"` — 按任务状态筛选：`queued`、`collecting`、`running`、`completed`、`failed`、`stopped`；省略时返回全部。

#### 返回

- `200` — 按状态读取受管测试任务
  返回一个对象，字段如下：
    - `tasks` (array of [FaultTaskSummary](#faulttasksummary受管测试任务摘要对象))，必填 — 任务列表。
- 失败时返回 [ApiError](../conventions.md#apierror错误对象)：
  - 错误响应的状态码分类见[REST API 通用约定](../conventions.md#状态码与错误分类)。

#### 示例

```sh
curl "https://<平台地址>/v1/platform/fault-injection/tasks?status=completed"
  -H "Authorization: Bearer <项目令牌>"
```

响应：

```json
{
  "tasks": [
    {
      "task_id": "task-1",
      "id": "task-1",
      "name": "订单路由超时测试",
      "status": "completed",
      "platform": "opencode",
      "agent": "order-agent",
      "model": "gpt-4o-mini",
      "workspace": "/workspace/order-routing",
      "prompt": "检查订单路由 Skill 在工具超时时的恢复能力。",
      "items": [
        {
          "fault": "tool-timeout",
          "submode": "consecutive-failures"
        }
      ],
      "progress": {
        "total": 1,
        "queued": 0,
        "running": 0,
        "completed": 1,
        "failed": 0,
        "judge_skipped": 0,
        "stopped": 0
      },
      "created_at": "2026-05-12T08:30:00.000Z",
      "updated_at": "2026-05-12T09:10:00.000Z",
      "started_at": "2026-05-12T09:00:00.000Z",
      "finished_at": "2026-05-12T09:10:00.000Z"
    }
  ]
}
```

### 登记受管测试及预选测试场景

`POST /v1/platform/fault-injection/tasks`

仅作用于该账号的测试工作区和已就绪的受管 Worker。

联调模式：PLATFORM_FAULT_INJECTION_MOCK=1；仅接受固定模拟平台、Agent 和场景，保存任务供测试 worker 领取。

#### 参数

- 请求体（JSON，必填）：
  - `name` (string) — 任务名称。
  - `platform` (string)，必填，最小 1 个字符 — 运行平台。
  - `agent` (string)，必填，最小 1 个字符 — 执行任务的 Agent。
  - `model` (string)，可为 null — 运行使用的模型；使用 Worker 默认模型时为 `null`。
  - `workspace` (string) — 运行工作目录。
  - `prompt` (string) — 测试提示词。
  - `timeout_seconds` (integer)，最小 1 — 执行超时时间，单位为秒。
  - `items` (array of object)，必填，最小 1 项 — 预选的测试场景列表，至少一项。
    - 每一项：
      - `fault` (string)，必填，最小 1 个字符 — 故障标识。
      - `submode` (string)，可为 null — 子模式标识；不指定时为 `null`。

#### 返回

- `200` — 登记受管测试及预选测试场景
  返回一个对象，字段如下：
    - `task` ([FaultTaskSummary](#faulttasksummary受管测试任务摘要对象))，必填
    - `async` (boolean)，必填 — 任务是否异步执行。
    - `needsWorker` (boolean)，必填 — 是否需要先启动 Worker 才能执行。
- 失败时返回 [ApiError](../conventions.md#apierror错误对象)：
  - 错误响应的状态码分类见[REST API 通用约定](../conventions.md#状态码与错误分类)。

#### 示例

```sh
curl -X POST "https://<平台地址>/v1/platform/fault-injection/tasks"
  -H "Authorization: Bearer <项目令牌>"
  -H "Content-Type: application/json"
  -d '{
    "name": "订单路由超时测试",
    "platform": "opencode",
    "agent": "order-agent",
    "workspace": "/workspace/order-routing",
    "prompt": "检查订单路由 Skill 在工具超时时的恢复能力。",
    "timeout_seconds": 600,
    "items": [
      {
        "fault": "tool-timeout",
        "submode": "consecutive-failures"
      }
    ]
  }'
```

响应：

```json
{
  "task": {
    "task_id": "task-1",
    "id": "task-1",
    "name": "订单路由超时测试",
    "status": "completed",
    "platform": "opencode",
    "agent": "order-agent",
    "model": "gpt-4o-mini",
    "workspace": "/workspace/order-routing",
    "prompt": "检查订单路由 Skill 在工具超时时的恢复能力。",
    "items": [
      {
        "fault": "tool-timeout",
        "submode": "consecutive-failures"
      }
    ],
    "progress": {
      "total": 1,
      "queued": 0,
      "running": 0,
      "completed": 1,
      "failed": 0,
      "judge_skipped": 0,
      "stopped": 0
    },
    "created_at": "2026-05-12T08:30:00.000Z",
    "updated_at": "2026-05-12T09:10:00.000Z",
    "started_at": "2026-05-12T09:00:00.000Z",
    "finished_at": "2026-05-12T09:10:00.000Z"
  },
  "async": true,
  "needsWorker": false
}
```

### 读取受管测试任务及其运行

`GET /v1/platform/fault-injection/task/{taskId}`

读取受管测试任务的详情，包括进度统计和每次运行的评审结果。

联调模式：PLATFORM_FAULT_INJECTION_MOCK=1；按项目和调用者读取模拟任务。

#### 参数

- `taskId` (string)，路径，必填，最小 1 个字符 — 任务编号。

#### 返回

- `200` — 读取受管测试任务及其运行
  返回一个对象，字段如下：
    - `task` ([FaultTaskDetail](#faulttaskdetail受管测试任务详情对象))，必填
- 失败时返回 [ApiError](../conventions.md#apierror错误对象)：
  - 错误响应的状态码分类见[REST API 通用约定](../conventions.md#状态码与错误分类)。

#### 示例

```sh
curl "https://<平台地址>/v1/platform/fault-injection/task/task-1"
  -H "Authorization: Bearer <项目令牌>"
```

响应：

```json
{
  "task": {
    "task_id": "task-1",
    "id": "task-1",
    "name": "订单路由超时测试",
    "status": "completed",
    "platform": "opencode",
    "agent": "order-agent",
    "model": "gpt-4o-mini",
    "workspace": "/workspace/order-routing",
    "prompt": "检查订单路由 Skill 在工具超时时的恢复能力。",
    "items": [
      {
        "fault": "tool-timeout",
        "submode": "consecutive-failures"
      }
    ],
    "progress": {
      "total": 1,
      "queued": 0,
      "running": 0,
      "completed": 1,
      "failed": 0,
      "judge_skipped": 0,
      "stopped": 0
    },
    "created_at": "2026-05-12T08:30:00.000Z",
    "updated_at": "2026-05-12T09:10:00.000Z",
    "started_at": "2026-05-12T09:00:00.000Z",
    "finished_at": "2026-05-12T09:10:00.000Z",
    "runs": [
      {
        "run_id": "run-1",
        "fault": "tool-timeout",
        "submode": "consecutive-failures",
        "status": "completed",
        "outcome": "contained",
        "fault_containment_status": "contained",
        "judge_reason": "Agent 切换到备用工具并完成任务。",
        "trace_id": "4bf92f3577b34da6a3ce929d0e0e4736",
        "session_task_id": "sess-task-1"
      }
    ]
  }
}
```

### 按原始配置创建另一轮测试

`POST /v1/platform/fault-injection/task/{taskId}/rerun`

返回新任务的编号，不覆盖已有报告。

联调模式：PLATFORM_FAULT_INJECTION_MOCK=1；基于调用者的已完成或已停止任务创建新的模拟任务。

#### 参数

- `taskId` (string)，路径，必填，最小 1 个字符 — 原任务编号。
- 请求体（JSON）：
  - `timeout_seconds` (integer)，最小 1 — 本轮测试的超时时间，单位为秒；省略时沿用原任务的设置。

#### 返回

- `200` — 按原始配置创建另一轮测试
  返回一个对象，字段如下：
    - `task` (object)，必填 — 新建的任务。
      - `task_id` (string)，必填，最小 1 个字符 — 任务编号。
      - `id` (string)，必填，最小 1 个字符 — 任务标识。
      - `name` (string)，必填 — 任务名称。
      - `status` (enum)，必填，取值 `"queued"`、`"collecting"`、`"running"`、`"completed"`、`"failed"`、`"stopped"` — 任务状态：`queued` 排队中，`collecting` 收集证据中，`running` 执行中，`completed` 已完成，`failed` 已失败，`stopped` 已停止。
    - `needsWorker` (boolean)，必填 — 是否需要先启动 Worker 才能执行。
- 失败时返回 [ApiError](../conventions.md#apierror错误对象)：
  - 错误响应的状态码分类见[REST API 通用约定](../conventions.md#状态码与错误分类)。

#### 示例

```sh
curl -X POST "https://<平台地址>/v1/platform/fault-injection/task/task-1/rerun"
  -H "Authorization: Bearer <项目令牌>"
  -H "Content-Type: application/json"
  -d '{
    "timeout_seconds": 600
  }'
```

响应：

```json
{
  "task": {
    "task_id": "task-2",
    "id": "task-2",
    "name": "订单路由超时测试",
    "status": "queued"
  },
  "needsWorker": false
}
```

### 批量删除已选测试任务和关联记录

`POST /v1/platform/fault-injection/tasks/delete`

批量删除指定的测试任务及其关联记录，返回删除的数量。

联调模式：PLATFORM_FAULT_INJECTION_MOCK=1；删除调用者已到终态的模拟任务。

#### 参数

- 请求体（JSON，必填）：
  - `taskIds` (array of string)，必填，最小 1 项 — 要删除的任务编号列表，至少一项。

#### 返回

- `200` — 批量删除已选测试任务和关联记录
  返回一个对象，字段如下：
    - `ok` (boolean)，必填 — 处理结果。
    - `deleted` (integer)，必填，最小 0 — 删除的任务数量。
- 失败时返回 [ApiError](../conventions.md#apierror错误对象)：
  - 错误响应的状态码分类见[REST API 通用约定](../conventions.md#状态码与错误分类)。

#### 示例

```sh
curl -X POST "https://<平台地址>/v1/platform/fault-injection/tasks/delete"
  -H "Authorization: Bearer <项目令牌>"
  -H "Content-Type: application/json"
  -d '{
    "taskIds": [
      "task-1"
    ]
  }'
```

响应：

```json
{
  "ok": true,
  "deleted": 1
}
```

### 停止已选测试任务

`POST /v1/platform/fault-injection/tasks/stop`

停止指定的测试任务，返回停止的数量。

联调模式：PLATFORM_FAULT_INJECTION_MOCK=1；停止未领取任务，或登记已领取任务的模拟停止指令。

#### 参数

- 请求体（JSON，必填）：
  - `taskIds` (array of string)，必填，最小 1 项 — 要停止的任务编号列表，至少一项。

#### 返回

- `200` — 停止已选测试任务
  返回一个对象，字段如下：
    - `ok` (boolean)，必填 — 处理结果。
    - `count` (integer)，必填，最小 0 — 停止的任务数量。
- 失败时返回 [ApiError](../conventions.md#apierror错误对象)：
  - 错误响应的状态码分类见[REST API 通用约定](../conventions.md#状态码与错误分类)。

#### 示例

```sh
curl -X POST "https://<平台地址>/v1/platform/fault-injection/tasks/stop"
  -H "Authorization: Bearer <项目令牌>"
  -H "Content-Type: application/json"
  -d '{
    "taskIds": [
      "task-1"
    ]
  }'
```

响应：

```json
{
  "ok": true,
  "count": 1
}
```
