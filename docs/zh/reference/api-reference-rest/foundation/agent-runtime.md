# Agent 交互回复与后台任务

## InteractionReply（交互回复请求对象）

```json
{
  "projectId": "default",
  "scope": {
    "kind": "generator",
    "sessionId": "skill-generator-6e1b2c3d-4f5a-4b6c-8d7e-9f0a1b2c3d4e"
  },
  "requestId": "req-1",
  "kind": "permission",
  "reply": "once"
}
```

### 属性

- `kind` 为 `"permission"`：
  - `projectId` (string)，必填，最小 1 个字符 — 所属项目编号。
  - `scope` (object)，必填 — 待答请求所在的范围，由会话类型和会话编号确定。
    - `kind` (enum)，必填，取值 `"generator"` — 范围类型，固定为 `generator`，表示 Skill 生成会话。
    - `sessionId` (string)，必填，最小 1 个字符 — 生成会话编号。
  - `requestId` (string)，必填，最小 1 个字符 — 待回复的提问或授权请求的编号，取值为事件中的 `requestId`。
  - `kind` (enum)，必填，取值 `"permission"` — 固定为 `permission`，表示回复权限请求。
  - `reply` (enum)，必填，取值 `"once"`、`"always"`、`"reject"` — 授权决定：`once` 表示允许一次，`always` 表示始终允许，`reject` 表示拒绝。
- 或 `kind` 为 `"question"`：
  - `projectId` (string)，必填，最小 1 个字符 — 所属项目编号。
  - `scope` (object)，必填 — 待答请求所在的范围，由会话类型和会话编号确定。
    - `kind` (enum)，必填，取值 `"generator"` — 范围类型，固定为 `generator`，表示 Skill 生成会话。
    - `sessionId` (string)，必填，最小 1 个字符 — 生成会话编号。
  - `requestId` (string)，必填，最小 1 个字符 — 待回复的提问或授权请求的编号，取值为事件中的 `requestId`。
  - `kind` (enum)，必填，取值 `"question"` — 固定为 `question`，表示回复提问。
  - `reply` (array of string 或 array of string)，必填，可为 null — 对提问的回答列表，按问题顺序对应各问题的选项或文本。

## BackgroundTask（后台任务对象）

```json
{
  "id": "task-1",
  "taskType": "skill.generate",
  "skill": "order-routing",
  "skillVersion": 3,
  "label": "生成订单路由 Skill",
  "status": "done",
  "queuedAt": 1765435200000,
  "startedAt": 1765435201000,
  "endedAt": 1765435205000
}
```

### 属性

- `id` (string)，必填，最小 1 个字符 — 任务编号。
- `taskType` (string)，必填，最小 1 个字符 — 任务类型，例如 `skill.generate`。
- `skill` (string)，最小 1 个字符 — 任务关联的 Skill 名称。
- `skillVersion` (integer)，最小 0，可为 null — 任务关联的 Skill 版本号；与版本无关时为 `null`。
- `label` (string) — 任务的显示名称。
- `status` (enum)，必填，取值 `"queued"`、`"running"`、`"done"`、`"failed"` — 任务状态：`queued` 排队中，`running` 执行中，`done` 已完成，`failed` 已失败。
- `queuedAt` (integer)，必填，format int64，最小 0 — 入队时间，为 Unix 时间戳，单位为毫秒。
- `startedAt` (integer)，必填，format int64，最小 0，可为 null — 开始执行的时间；尚未开始时为 `null`。
- `endedAt` (integer)，必填，format int64，最小 0，可为 null — 结束时间；尚未结束时为 `null`。
- `error` ([ApiError](../conventions.md#apierror错误对象))

## BackgroundTasks（后台任务列表对象）

```json
{
  "counts": {
    "queued": 1,
    "running": 2,
    "done": 15,
    "failed": 0
  },
  "tasks": [
    {
      "id": "task-1",
      "taskType": "skill.generate",
      "skill": "order-routing",
      "skillVersion": 3,
      "label": "生成订单路由 Skill",
      "status": "done",
      "queuedAt": 1765435200000,
      "startedAt": 1765435201000,
      "endedAt": 1765435205000
    },
    {
      "id": "task-2",
      "taskType": "skill.generate",
      "skill": "inventory-alert",
      "skillVersion": 3,
      "label": "生成库存预警 Skill",
      "status": "failed",
      "queuedAt": 1765435200000,
      "startedAt": 1765435201000,
      "endedAt": 1765435209000
    }
  ],
  "snapshot": {
    "max": 8,
    "permitsLeft": 6,
    "active": 2,
    "waiting": 1,
    "totalAcquired": 120,
    "totalReleased": 118,
    "totalQueuedWait": 5400
  }
}
```

### 属性

- `counts` (object)，必填 — 各状态的任务数量。
  - `queued` (integer)，必填，最小 0 — 排队中的任务数。
  - `running` (integer)，必填，最小 0 — 执行中的任务数。
  - `done` (integer)，必填，最小 0 — 已完成的任务数。
  - `failed` (integer)，必填，最小 0 — 已失败的任务数。
- `tasks` (array of [BackgroundTask](#backgroundtask后台任务对象))，必填 — 当前项目与操作者的任务列表。
- `snapshot` (object) — 任务容量快照，仅对获授权的维护人员返回。
  - `max` (integer)，必填，最小 0 — 并发许可的上限。
  - `permitsLeft` (integer)，必填，最小 0 — 剩余可用的许可数。
  - `active` (integer)，必填，最小 0 — 正在执行的任务数。
  - `waiting` (integer)，必填，最小 0 — 排队等待的任务数。
  - `totalAcquired` (integer)，最小 0 — 启动以来累计获取的许可数。
  - `totalReleased` (integer)，最小 0 — 启动以来累计释放的许可数。
  - `totalQueuedWait` (integer)，最小 0 — 启动以来任务排队等待的累计时长。

## 端点

### 回复 Agent 提问或授权请求

`POST /v1/platform/agent/respond`

回复 Skill 生成会话中的提问或权限请求。平台按项目、调用者、会话 ID 和请求 ID 匹配待答请求，支持跨实例回复。

#### 参数

- `Idempotency-Key` (string)，请求头，必填，最小 1 个字符 — 幂等键。相同请求重复提交时使用相同的值。
- 请求体（JSON，必填）：[InteractionReply](#interactionreply交互回复请求对象)，属性见上文。

#### 返回

- `200` — 回复 Agent 提问或授权请求
  返回一个对象，字段如下：
    - `success` (enum)，必填，取值 `true` — 处理结果，固定为 `true`。
- 失败时返回 [ApiError](../conventions.md#apierror错误对象)：
  - 错误响应的状态码分类见[REST API 通用约定](../conventions.md#状态码与错误分类)。

#### 示例

```sh
curl -X POST "https://<平台地址>/v1/platform/agent/respond"
  -H "Authorization: Bearer <项目令牌>"
  -H "Content-Type: application/json"
  -H "Idempotency-Key: 960c4ee1-7351-21f5-4680-02d7d4c4258c"
  -d '{
    "projectId": "default",
    "scope": {
      "kind": "generator",
      "sessionId": "skill-generator-6e1b2c3d-4f5a-4b6c-8d7e-9f0a1b2c3d4e"
    },
    "requestId": "req-1",
    "kind": "permission",
    "reply": "once"
  }'
```

响应：

```json
{
  "success": true
}
```

### 查询后台任务状态

`GET /v1/platform/background-tasks`

按当前项目与操作者读取任务及排队、运行、完成、失败计数。可按 Skill、版本、任务类型过滤。近期终态保留 5 分钟。容量快照仅对获授权的维护人员返回，任务错误使用统一错误结构。

联调模式：PLATFORM_AGENT_RUNTIME_MOCK=1；返回空的后台任务记录。

#### 参数

- `projectId` (string)，查询，必填，最小 1 个字符 — 项目编号。
- `skill` (string)，查询，最小 1 个字符 — 按 Skill 名称筛选。
- `version` (integer)，查询，最小 0 — 按 Skill 版本号筛选。
- `taskType` (string)，查询，最小 1 个字符 — 按任务类型筛选，例如 `skill.generate`。

#### 返回

- `200` — 查询后台任务状态
  返回一个 [BackgroundTasks](#backgroundtasks后台任务列表对象) 对象。
- 失败时返回 [ApiError](../conventions.md#apierror错误对象)：
  - 错误响应的状态码分类见[REST API 通用约定](../conventions.md#状态码与错误分类)。

#### 示例

```sh
curl "https://<平台地址>/v1/platform/background-tasks?projectId=default&skill=order-routing&version=3&taskType=skill.generate"
  -H "Authorization: Bearer <项目令牌>"
```

响应：

```json
{
  "counts": {
    "queued": 1,
    "running": 2,
    "done": 15,
    "failed": 0
  },
  "tasks": [
    {
      "id": "task-1",
      "taskType": "skill.generate",
      "skill": "order-routing",
      "skillVersion": 3,
      "label": "生成订单路由 Skill",
      "status": "done",
      "queuedAt": 1765435200000,
      "startedAt": 1765435201000,
      "endedAt": 1765435205000
    },
    {
      "id": "task-2",
      "taskType": "skill.generate",
      "skill": "inventory-alert",
      "skillVersion": 3,
      "label": "生成库存预警 Skill",
      "status": "failed",
      "queuedAt": 1765435200000,
      "startedAt": 1765435201000,
      "endedAt": 1765435209000
    }
  ]
}
```
