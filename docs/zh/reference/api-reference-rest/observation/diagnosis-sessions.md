# 诊断会话

## DiagnosisConversation（诊断对话对象）

```json
{
  "sessions": [
    {
      "id": "diag-1",
      "executionId": "exec-1",
      "createdAt": "2026-05-12T09:00:00.000Z",
      "updatedAt": "2026-05-12T09:10:00.000Z",
      "title": "排查工具超时",
      "messageCount": 2
    }
  ],
  "session": {
    "id": "diag-1",
    "executionId": "exec-1",
    "createdAt": "2026-05-12T09:00:00.000Z",
    "updatedAt": "2026-05-12T09:10:00.000Z"
  },
  "messages": [
    {
      "id": "msg-1",
      "role": "user",
      "content": "为什么执行超时？",
      "spanIds": [
        "0123456789abcdef"
      ],
      "createdAt": "2026-05-12T09:00:00.000Z"
    },
    {
      "id": "msg-2",
      "role": "assistant",
      "content": "read_file 调用连续超时。",
      "createdAt": "2026-05-12T09:10:00.000Z"
    }
  ]
}
```

### 属性

- `sessions` (array of object) — includeHistory=true 时返回调用者在该执行记录下的会话列表。
- `session` (object)，必填，可为 null — 当前读取的会话；没有已保存会话时为 `null`。
  - `id` (string)，必填，最小 1 个字符 — 会话编号。
  - `executionId` (string)，必填，最小 1 个字符 — 会话所属的执行编号。
  - `createdAt` (string)，必填，format date-time — 创建时间。
  - `updatedAt` (string)，必填，format date-time — 最近更新时间。
- `messages` (array of object)，必填 — 会话中的消息列表，按时间排序。
  - 每一项：
    - `id` (string)，必填，最小 1 个字符 — 消息编号。
    - `role` (string)，必填 — 发言角色，例如 `user`、`assistant`。
    - `content` (string)，必填 — 消息内容。
    - `spanIds` (array of string) — 提问引用的执行节点。
    - `createdAt` (string)，必填，format date-time — 消息创建时间。

## DiagnosisSession（诊断会话对象）

```json
{
  "id": "diag-1",
  "executionId": "exec-1",
  "createdAt": "2026-05-12T09:00:00.000Z",
  "updatedAt": "2026-05-12T09:10:00.000Z"
}
```

### 属性

- `id` (string)，必填，最小 1 个字符 — 会话编号。
- `executionId` (string)，必填，最小 1 个字符 — 会话所属的执行编号。
- `createdAt` (string)，必填，format date-time — 创建时间。
- `updatedAt` (string)，必填，format date-time — 最近更新时间。

## TraceFilterClause（Trace 筛选条件对象）

```json
{
  "column": "latency",
  "operator": ">",
  "value": 30000
}
```

### 属性

- `column` (enum)，必填，取值 `"query"`、`"finalResult"`、`"agentName"`、`"subagentName"`、`"model"`、`"label"`、`"framework"`、`"sourceKind"`、`"subagentType"`、`"latency"`、`"tokens"`、`"inputTokens"`、`"outputTokens"`、`"cost"`、`"toolCallCount"`、`"toolCallErrorCount"`、`"answerScore"`、`"skillScore"`、`"skillTriggerRate"`、`"timestamp"`、`"isAnswerCorrect"`、`"isSubagent"`、`"agents"`、`"skill"`、`"status"`、`"ownership"` — 筛选字段。
- `operator` (enum)，必填，取值 `"="`、`"contains"`、`"does not contain"`、`"starts with"`、`"ends with"`、`">"`、`"<"`、`">="`、`"<="`、`"any of"`、`"none of"`、`"all of"`、`"is null"`、`"is not null"` — 运算符。
- `value` (string 或 number 或 boolean 或 array of string) — 比较值，类型须与字段匹配。

## 端点

### 读取指定执行已保存的诊断对话

`GET /v1/projects/{projectId}/diagnosis/sessions`

先校验调用者的项目、执行记录和会话归属，再返回会话及按时间排序的消息。默认读取该执行的默认会话。传 includeHistory=true 时附带会话列表并默认读取最近创建的会话，指定 sessionId 时以该会话为准。

联调模式：DIAGNOSIS_WORKSPACE_MOCK=1；示例执行的诊断会话。

#### 参数

- `projectId` (string)，路径，必填，匹配 `^[A-Za-z0-9_-]{1,128}$` — 项目编号。
- `executionId` (string)，查询，必填，最小 1 个字符 — 执行编号。
- `sessionId` (string)，查询，最小 1 个字符 — 诊断会话编号；省略时读取默认会话。
- `includeHistory` (boolean)，查询，默认 `false` — 是否附带该执行记录下的会话列表；为 `true` 时默认读取最近创建的会话。
- `includeSummaries` (boolean)，查询，默认 `false` — 同时传 includeHistory=true 时，为当前会话和最近 20 个历史会话补充首条提问、消息数和更新时间。

#### 返回

- `200` — 没有已保存会话时返回 session: null 与空消息。
  返回一个 [DiagnosisConversation](#diagnosisconversation诊断对话对象) 对象。
- 失败时返回 [ApiError](../conventions.md#apierror错误对象)：
  - `400` — 查询参数无效。
  - `401` — 缺少有效的项目凭据。
  - `403` — 当前身份无权访问项目资源。
  - `404` — 执行记录不存在或不可见。

#### 示例

```sh
curl "https://<平台地址>/v1/projects/default/diagnosis/sessions?executionId=exec-1&sessionId=diag-1&includeHistory=False&includeSummaries=False"
  -H "Authorization: Bearer <项目令牌>"
```

响应：

```json
{
  "sessions": [
    {
      "id": "diag-1",
      "executionId": "exec-1",
      "createdAt": "2026-05-12T09:00:00.000Z",
      "updatedAt": "2026-05-12T09:10:00.000Z",
      "title": "排查工具超时",
      "messageCount": 2
    }
  ],
  "session": {
    "id": "diag-1",
    "executionId": "exec-1",
    "createdAt": "2026-05-12T09:00:00.000Z",
    "updatedAt": "2026-05-12T09:10:00.000Z"
  },
  "messages": [
    {
      "id": "msg-1",
      "role": "user",
      "content": "为什么执行超时？",
      "spanIds": [
        "0123456789abcdef"
      ],
      "createdAt": "2026-05-12T09:00:00.000Z"
    },
    {
      "id": "msg-2",
      "role": "assistant",
      "content": "read_file 调用连续超时。",
      "createdAt": "2026-05-12T09:10:00.000Z"
    }
  ]
}
```

### 创建或读取诊断会话

`POST /v1/projects/{projectId}/diagnosis/sessions`

先校验调用者有权查看本项目的执行记录。省略 action 时创建或取回已有默认会话。action=new 创建独立会话，必须携带 Idempotency-Key，使用同一执行记录与请求键重试会返回同一会话。

联调模式：DIAGNOSIS_WORKSPACE_MOCK=1；示例执行的诊断会话。

#### 参数

- `projectId` (string)，路径，必填，最小 1 个字符 — 项目编号。
- `Idempotency-Key` (string)，请求头，范围 1 到 256 个字符 — action=new 时必填。
- 请求体（JSON，必填）：
  - `executionId` (string)，必填，最小 1 个字符 — 执行编号。
  - `action` (enum)，取值 `"new"` — 操作类型；传 `new` 时创建独立会话，省略时创建或取回默认会话。

#### 返回

- `200` — 执行记录已有会话。
  返回一个对象，字段如下：
    - `session` ([DiagnosisSession](#diagnosissession诊断会话对象))，必填
- `201` — 创建或读取诊断会话
  返回一个对象，字段如下：
    - `session` ([DiagnosisSession](#diagnosissession诊断会话对象))，必填
- 失败时返回 [ApiError](../conventions.md#apierror错误对象)：
  - 错误响应的状态码分类见[REST API 通用约定](../conventions.md#状态码与错误分类)。

#### 示例

```sh
curl -X POST "https://<平台地址>/v1/projects/default/diagnosis/sessions"
  -H "Authorization: Bearer <项目令牌>"
  -H "Content-Type: application/json"
  -d '{
    "executionId": "exec-1"
  }'
```

响应：

```json
{
  "session": {
    "id": "diag-0",
    "executionId": "exec-1",
    "createdAt": "2026-05-12T09:00:00.000Z",
    "updatedAt": "2026-05-12T09:10:00.000Z"
  }
}
```
