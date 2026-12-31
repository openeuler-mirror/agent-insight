# 生成会话

生成会话保存与模型的对话消息和生成的文件。创建会话后，通过生成对话接口发送消息，服务端以 Server-Sent Events 返回增量文本、互动请求和结束事件；完成后可通过会话详情读取消息和文件，或下载会话 ZIP。

## GeneratorSession（生成会话对象）

```json
{
  "id": "skill-generator-6e1b2c3d-4f5a-4b6c-8d7e-9f0a1b2c3d4e",
  "title": "订单路由 Skill",
  "updatedAt": "2026-05-12T09:10:00.000Z",
  "settings": {
    "modelConfigId": "model-config-1",
    "scenario": "general",
    "webSearchEnabled": false
  },
  "messages": [
    {
      "id": "msg-1",
      "role": "user",
      "content": "生成一个根据订单信息选择发货仓库的 Skill"
    },
    {
      "id": "msg-2",
      "role": "agent",
      "content": "已生成 SKILL.md，请预览后保存。"
    }
  ],
  "files": [
    {
      "path": "/workspace/SKILL.md",
      "content": "---\nname: order-routing\ndescription: 根据订单信息选择发货仓库并生成发货单。\n---\n\n# 订单路由\n\n根据订单来源、金额和目的地选择仓库。"
    }
  ]
}
```

### 属性

- `id` (string)，必填，范围 1 到 256 个字符 — 生成会话编号，作为接口路径中的 `id` 和请求中的 `threadId` 使用。
- `title` (string)，必填，范围 1 到 120 个字符 — 会话标题。
- `updatedAt` (string)，必填，format date-time — 会话最近一次更新的时间。
- `settings` (`GeneratorSettings`)，必填 — 会话使用的生成设置；新会话使用默认值。
  - `modelConfigId` (string)，必填，最大 256 个字符，默认 `null`，可为 null — 当前项目模型配置编号。null 使用项目默认模型。
  - `scenario` (enum)，必填，取值 `"general"`、`"ops"`，默认 `"general"`
  - `webSearchEnabled` (boolean)，必填，默认 `false` — Tavily 已配置时可开启。鉴权信息不通过此接口传递。
- `messages` (array of object)，必填 — 会话中已保存的消息列表，按时间顺序排列。
  - 每一项：
    - `id` (string)，必填，范围 1 到 256 个字符 — 消息编号。
    - `role` (enum)，必填，取值 `"user"`、`"agent"` — 消息角色：`user` 表示用户发送，`agent` 表示生成会话回复。
    - `content` (string)，必填 — 消息的文本内容。
- `files` (array of object)，必填 — 会话中已生成的文件列表。
  - 每一项：
    - `path` (string)，必填，最小 1 个字符 — 文件在会话工作目录中的路径，以 `/workspace` 为根。
    - `content` (string) — 文件的文本内容；文件为二进制时省略。

## GeneratorSessionSummary（会话摘要对象）

```json
{
  "id": "skill-generator-6e1b2c3d-4f5a-4b6c-8d7e-9f0a1b2c3d4e",
  "title": "订单路由 Skill",
  "updatedAt": "2026-05-12T09:10:00.000Z"
}
```

### 属性

- `id` (string)，必填，范围 1 到 256 个字符 — 生成会话编号，作为接口路径中的 `id` 和请求中的 `threadId` 使用。
- `title` (string)，必填，范围 1 到 120 个字符 — 会话标题。
- `updatedAt` (string)，必填，format date-time — 会话最近一次更新的时间。

## 端点

### 列出生成会话

`GET /v1/projects/{projectId}/optimization/skill-sessions`

只列出按已验证身份有权访问的项目内会话。按更新时间降序排列。

联调模式：OPTIMIZATION_WORKSPACE_MOCK=1 提供模拟生成会话。

#### 参数

- `projectId` (string)，路径，必填，匹配 `^[A-Za-z0-9_-]{1,128}$` — 项目编号。
- `kind` (enum)，查询，必填，取值 `"generator"` — 会话类型，固定为 `generator`，表示 Skill 生成会话。

#### 返回

- `200` — 操作完成
  返回一个对象：`kind` (enum)，`sessions` (array of [GeneratorSessionSummary](#generatorsessionsummary会话摘要对象))。
- 失败时返回 [ApiError](../conventions.md#apierror错误对象)：
  - `400` — 请求参数有误
  - `401` — 凭据无效
  - `403` — 权限不足
  - `404` — 资源不可见或不存在
  - `409` — 幂等或状态冲突
  - `503` — 服务暂不可用

#### 示例

```sh
curl "https://<平台地址>/v1/projects/default/optimization/skill-sessions?kind=generator"
  -H "Authorization: Bearer <项目令牌>"
```

响应：

```json
{
  "kind": "generator",
  "sessions": [
    {
      "id": "skill-generator-6e1b2c3d-4f5a-4b6c-8d7e-9f0a1b2c3d4e",
      "title": "订单路由 Skill",
      "updatedAt": "2026-05-12T09:10:00.000Z"
    }
  ]
}
```

### 创建生成会话

`POST /v1/projects/{projectId}/optimization/skill-generator/sessions`

创建一个空会话。相同幂等键的重试返回原会话。

联调模式：OPTIMIZATION_WORKSPACE_MOCK=1；仅限当前项目调用者的模拟工作区。

#### 参数

- `projectId` (string)，路径，必填，匹配 `^[A-Za-z0-9_-]{1,128}$` — 项目编号。
- `Idempotency-Key` (string)，请求头，必填，范围 1 到 128 个字符 — 幂等键。相同请求重复提交时使用相同的值。
- 请求体（JSON，必填）：
  - `title` (string)，必填，范围 1 到 120 个字符 — 会话标题，最长 120 个字符。

#### 返回

- `201` — 操作完成
  返回一个对象，字段如下：
    - `session` ([GeneratorSession](#generatorsession生成会话对象))，必填
- 失败时返回 [ApiError](../conventions.md#apierror错误对象)：
  - `400` — 请求参数有误
  - `401` — 凭据无效
  - `403` — 权限不足
  - `404` — 资源不可见或不存在
  - `409` — 幂等或状态冲突
  - `503` — 服务暂不可用

#### 示例

```sh
curl -X POST "https://<平台地址>/v1/projects/default/optimization/skill-generator/sessions"
  -H "Authorization: Bearer <项目令牌>"
  -H "Content-Type: application/json"
  -H "Idempotency-Key: b4896966-002e-742e-6384-d3742fec791c"
  -d '{
    "title": "订单路由 Skill"
  }'
```

响应：

```json
{
  "session": {
    "id": "skill-generator-6e1b2c3d-4f5a-4b6c-8d7e-9f0a1b2c3d4e",
    "title": "订单路由 Skill",
    "updatedAt": "2026-05-12T08:30:00.000Z",
    "settings": {
      "modelConfigId": "model-config-1",
      "scenario": "general",
      "webSearchEnabled": false
    },
    "messages": [],
    "files": []
  }
}
```

### 读取生成会话

`GET /v1/projects/{projectId}/optimization/skill-generator/sessions/{id}`

返回会话中的已保存消息和生成文件。

联调模式：OPTIMIZATION_WORKSPACE_MOCK=1；仅限当前项目调用者的模拟工作区。

#### 参数

- `projectId` (string)，路径，必填，匹配 `^[A-Za-z0-9_-]{1,128}$` — 项目编号。
- `id` (string)，路径，必填，范围 1 到 256 个字符 — 生成会话编号，取值为会话的 `id`。

#### 返回

- `200` — 操作完成
  返回一个对象，字段如下：
    - `session` ([GeneratorSession](#generatorsession生成会话对象))，必填
- 失败时返回 [ApiError](../conventions.md#apierror错误对象)：
  - `400` — 请求参数有误
  - `401` — 凭据无效
  - `403` — 权限不足
  - `404` — 资源不可见或不存在
  - `409` — 幂等或状态冲突
  - `503` — 服务暂不可用

#### 示例

```sh
curl "https://<平台地址>/v1/projects/default/optimization/skill-generator/sessions/skill-generator-6e1b2c3d-4f5a-4b6c-8d7e-9f0a1b2c3d4e"
  -H "Authorization: Bearer <项目令牌>"
```

响应：

```json
{
  "session": {
    "id": "skill-generator-6e1b2c3d-4f5a-4b6c-8d7e-9f0a1b2c3d4e",
    "title": "订单路由 Skill",
    "updatedAt": "2026-05-12T09:10:00.000Z",
    "settings": {
      "modelConfigId": "model-config-1",
      "scenario": "general",
      "webSearchEnabled": false
    },
    "messages": [
      {
        "id": "msg-1",
        "role": "user",
        "content": "生成一个根据订单信息选择发货仓库的 Skill"
      },
      {
        "id": "msg-2",
        "role": "agent",
        "content": "已生成 SKILL.md，请预览后保存。"
      }
    ],
    "files": [
      {
        "path": "/workspace/SKILL.md",
        "content": "---\nname: order-routing\ndescription: 根据订单信息选择发货仓库并生成发货单。\n---\n\n# 订单路由\n\n根据订单来源、金额和目的地选择仓库。"
      }
    ]
  }
}
```

### 更新会话标题

`PATCH /v1/projects/{projectId}/optimization/skill-generator/sessions/{id}`

更新现有会话标题。

联调模式：OPTIMIZATION_WORKSPACE_MOCK=1；仅限当前项目调用者的模拟工作区。

#### 参数

- `projectId` (string)，路径，必填，匹配 `^[A-Za-z0-9_-]{1,128}$` — 项目编号。
- `id` (string)，路径，必填，范围 1 到 256 个字符 — 生成会话编号，取值为会话的 `id`。
- 请求体（JSON，必填）：
  - `title` (string)，必填，范围 1 到 120 个字符 — 会话标题，最长 120 个字符。

#### 返回

- `200` — 操作完成
  返回一个对象，字段如下：
    - `session` ([GeneratorSession](#generatorsession生成会话对象))，必填
- 失败时返回 [ApiError](../conventions.md#apierror错误对象)：
  - `400` — 请求参数有误
  - `401` — 凭据无效
  - `403` — 权限不足
  - `404` — 资源不可见或不存在
  - `409` — 幂等或状态冲突
  - `503` — 服务暂不可用

#### 示例

```sh
curl -X PATCH "https://<平台地址>/v1/projects/default/optimization/skill-generator/sessions/skill-generator-6e1b2c3d-4f5a-4b6c-8d7e-9f0a1b2c3d4e"
  -H "Authorization: Bearer <项目令牌>"
  -H "Content-Type: application/json"
  -d '{
    "title": "订单路由 Skill v2"
  }'
```

响应：

```json
{
  "session": {
    "id": "skill-generator-6e1b2c3d-4f5a-4b6c-8d7e-9f0a1b2c3d4e",
    "title": "订单路由 Skill v2",
    "updatedAt": "2026-05-12T09:10:00.000Z",
    "settings": {
      "modelConfigId": "model-config-1",
      "scenario": "general",
      "webSearchEnabled": false
    },
    "messages": [
      {
        "id": "msg-1",
        "role": "user",
        "content": "生成一个根据订单信息选择发货仓库的 Skill"
      },
      {
        "id": "msg-2",
        "role": "agent",
        "content": "已生成 SKILL.md，请预览后保存。"
      }
    ],
    "files": [
      {
        "path": "/workspace/SKILL.md",
        "content": "---\nname: order-routing\ndescription: 根据订单信息选择发货仓库并生成发货单。\n---\n\n# 订单路由\n\n根据订单来源、金额和目的地选择仓库。"
      }
    ]
  }
}
```

### 删除生成会话

`DELETE /v1/projects/{projectId}/optimization/skill-generator/sessions/{id}`

删除指定会话及其关联消息和生成草稿。

联调模式：OPTIMIZATION_WORKSPACE_MOCK=1；仅限当前项目调用者的模拟工作区。

#### 参数

- `projectId` (string)，路径，必填，匹配 `^[A-Za-z0-9_-]{1,128}$` — 项目编号。
- `id` (string)，路径，必填，范围 1 到 256 个字符 — 生成会话编号，取值为会话的 `id`。

#### 返回

- `204` — 操作完成
- 失败时返回 [ApiError](../conventions.md#apierror错误对象)：
  - `400` — 请求参数有误
  - `401` — 凭据无效
  - `403` — 权限不足
  - `404` — 资源不可见或不存在
  - `409` — 幂等或状态冲突
  - `503` — 服务暂不可用

### 发起生成对话

`POST /v1/projects/{projectId}/optimization/skill-generator/chat`

事件以 data: JSON 和空行分隔。text 载荷为增量字符串，error 载荷为 ApiError，done 表示完成。完成后可通过会话详情读取消息和文件。对相同会话和幂等键的重复请求复用原操作。 Agent 追问使用 mode=question，payload 包含 id、question 和 choices。客户端将 id 和本次 threadId 分别作为 requestId 与 scope.sessionId 提交 POST /v1/platform/agent/respond，scope.kind=generator。question_answered 和 permission_answered 带同一个 requestId，供页面清除已处理的请求。模拟互动 30 秒未回复时会取消本次生成。

联调模式：OPTIMIZATION_WORKSPACE_MOCK=1；生成进度与文本由可取消样例提供。开启 PLATFORM_AGENT_RUNTIME_MOCK 后，可在消息开头输入 [mock:question] 或 [mock:permission] 验证互动。

#### 参数

- `projectId` (string)，路径，必填，匹配 `^[A-Za-z0-9_-]{1,128}$` — 项目编号。
- `Idempotency-Key` (string)，请求头，必填，范围 1 到 128 个字符 — 幂等键。相同请求重复提交时使用相同的值。
- 请求体（JSON，必填）：
  - `threadId` (string)，必填，范围 1 到 256 个字符 — 生成会话编号，取值为会话的 `id`。
  - `message` (string)，必填，范围 1 到 32768 个字符 — 发送给生成会话的消息，最长 32768 个字符。
  - `modelConfigId` (`modelConfigId`)
  - `scenario` (`scenario`)
  - `webSearchEnabled` (`webSearchEnabled`)

#### 返回

- `200` — 使用 SSE 返回生成文本及终态，data 是 JSON。mode 为 text 时 payload 是增量字符串，done 或 cancelled 表示结束，error 携带平台错误对象。
  - `Content-Type: text/event-stream`
- 失败时返回 [ApiError](../conventions.md#apierror错误对象)：
  - `400` — 请求参数有误
  - `401` — 凭据无效
  - `403` — 权限不足
  - `404` — 资源不可见或不存在
  - `409` — 幂等或状态冲突
  - `503` — 服务暂不可用

#### 示例

```sh
curl -N -X POST "https://<平台地址>/v1/projects/default/optimization/skill-generator/chat"
  -H "Authorization: Bearer <项目令牌>"
  -H "Content-Type: application/json"
  -H "Idempotency-Key: a051a5a6-da1d-31b8-e662-7c3a7288ddac"
  -d '{
    "threadId": "skill-generator-6e1b2c3d-4f5a-4b6c-8d7e-9f0a1b2c3d4e",
    "message": "生成一个根据订单信息选择发货仓库的 Skill"
  }'
```

响应（Server-Sent Events）：

```text
data: {"mode":"text","payload":"---\nname: order-routing"}

data: {"mode":"text","payload":"\ndescription: 根据订单信息选择发货仓库并生成发货单。"}

data: {"mode":"done"}
```

### 停止生成

`POST /v1/projects/{projectId}/optimization/skill-generator/chat/stop`

请求停止指定生成会话正在执行的生成任务。没有正在执行的任务时仍返回成功，`cancelled` 为 `false`。

联调模式：OPTIMIZATION_WORKSPACE_MOCK=1；仅限当前项目调用者的模拟工作区。

#### 参数

- `projectId` (string)，路径，必填，最小 1 个字符 — 项目编号。
- 请求体（JSON，必填）：
  - `threadId` (string)，必填，最小 1 个字符 — 生成会话编号，取值为会话的 `id`。

#### 返回

- `200` — 返回是否有在执行的任务被请求停止
  返回一个对象：`success` (enum)，`cancelled` (boolean)，`runId` (string)。
- 失败时返回 [ApiError](../conventions.md#apierror错误对象)：
  - 错误响应的状态码分类见[REST API 通用约定](../conventions.md#状态码与错误分类)。

#### 示例

```sh
curl -X POST "https://<平台地址>/v1/projects/default/optimization/skill-generator/chat/stop"
  -H "Authorization: Bearer <项目令牌>"
  -H "Content-Type: application/json"
  -d '{
    "threadId": "skill-generator-6e1b2c3d-4f5a-4b6c-8d7e-9f0a1b2c3d4e"
  }'
```

响应：

```json
{
  "success": true,
  "cancelled": true,
  "runId": "run-7f3a"
}
```

### 下载会话 ZIP

`GET /v1/projects/{projectId}/optimization/skill-generator/download/{sessionId}`

下载指定生成会话的产物 ZIP。压缩包只包含会话生成的文件，不包含上传的参考资料。

联调模式：OPTIMIZATION_WORKSPACE_MOCK=1；仅限当前项目调用者的模拟工作区。

#### 参数

- `projectId` (string)，路径，必填，最小 1 个字符 — 项目编号。
- `sessionId` (string)，路径，必填，最小 1 个字符 — 生成会话编号，取值为会话的 `id`。

#### 返回

- `200` — 包含会话生成产物的 ZIP，排除上传的参考资料。
  - `Content-Type: application/zip`
- 失败时返回 [ApiError](../conventions.md#apierror错误对象)：
  - 错误响应的状态码分类见[REST API 通用约定](../conventions.md#状态码与错误分类)。
