# 协作事件与交互记录上报

## FrameworkInteraction（框架交互记录对象）

Agent 适配器产出的交互条目。保留该框架的额外字段供归一化处理。

```json
{
  "type": "llm_call",
  "role": "assistant",
  "timestamp": "2026-05-12T09:00:00.000Z",
  "content": "根据订单信息选择华东仓。",
  "data": {
    "model": "gpt-4o-mini"
  }
}
```

### 属性

- `type` (string) — 交互类型，例如 `llm_call`、`tool_call`。
- `role` (string) — 消息角色，例如 `user`、`assistant`、`tool`。
- `timestamp` (string 或 integer) — 交互发生时间，ISO 8601 字符串或 Unix 毫秒时间戳。
- `content` (任意) — 交互的文本内容。
- `data` (object) — 框架特有的附加数据，供归一化处理使用。

## 端点

### 上报协作事件

`POST /v1/projects/{projectId}/observation/ingest/collaborations/events`

同一项目下使用 collaborationId 和 eventId 重试。同标识、同正文返回原接收结果。正文上限 64 KiB。

联调模式：OBSERVATION_RELATIONSHIPS_MOCK=1；接受调用者范围的模拟事件和会话绑定，协作列表与详情可回读。

#### 参数

- `projectId` (string)，路径，必填，最小 1 个字符 — 项目编号。
- 请求体（JSON，必填）：
  - `collaborationId` (string)，必填，匹配 `^[A-Za-z0-9._-]{1,128}$` — 协作编号，同一协作内唯一。
  - `eventId` (string)，必填，匹配 `^[A-Za-z0-9._-]{1,128}$` — 事件编号，同一协作内唯一；重试时沿用。
  - `fromSessionId` (string)，必填，范围 1 到 512 个字符 — 发起方会话编号。
  - `toSessionId` (string)，必填，范围 1 到 512 个字符 — 接收方会话编号。
  - `description` (string)，必填，范围 1 到 500 个字符 — 关系描述，例如“主 Agent 调用子 Agent”。
  - `observedAt` (string)，format date-time — 事件在来源系统中的发生时间。
  - `content` (string)，最大 4000 个字符 — 事件附带的原始内容，例如调用指令。
  - `fromLocator` (任意 或 任意 或 object 或 object) — 来源定位信息，用于在 Trace 中定位触发步骤：按工具调用记录、Shell 命令片段或 Span 编号定位。

#### 返回

- `200` — 重试请求已处理
  - 响应头 `x-collaboration-request-id` (string)，最小 1 个字符
  返回一个对象，字段如下：
    - `collaborationId` (string)，必填，匹配 `^[A-Za-z0-9._-]{1,128}$` — 协作编号。
    - `eventId` (string)，必填，匹配 `^[A-Za-z0-9._-]{1,128}$` — 事件编号，同一协作内唯一。
    - `result` (enum)，必填，取值 `"created"`、`"duplicate"` — 处理结果：`created` 为新建记录，`duplicate` 为重试命中的既有记录。
    - `receivedAt` (string)，必填，format date-time — 服务端接收事件的时间。
    - `fromAnchor` (object)，必填 — 来源锚点在 Trace 中的解析结果。
      - `status` (enum)，必填，取值 `"confirmed"`、`"time_ordered"`、`"candidate"`、`"ambiguous"`、`"not_found"`、`"not_provided"`、`"waiting_trace"` — 解析状态：`confirmed` 已唯一确认，`time_ordered` 仅按时间顺序确定，`candidate` 存在候选，`ambiguous` 存在多个匹配，`not_found` 未找到，`not_provided` 未提供定位信息，`waiting_trace` 等待 Trace 到达。
      - `message` (string) — 解析结果的补充说明。
      - `spanId` (string)，匹配 `^[0-9a-f]{16}$` — 已确认的来源 Span 编号，16 位十六进制。
    - `traceResolution` (object)，必填 — 两端会话与 Trace 会话的关联状态。
      - `from` (enum)，必填，取值 `"resolved"`、`"unresolved"`、`"pending"` — 发起方会话的关联状态：`resolved` 已关联，`unresolved` 未关联，`pending` 待处理。
      - `to` (enum)，必填，取值 `"resolved"`、`"unresolved"`、`"pending"` — 接收方会话的关联状态：`resolved` 已关联，`unresolved` 未关联，`pending` 待处理。
    - `endpointResolutions` (object) — 各端点的会话关联结果，键为端点标识。
    - `detailApiPath` (string)，必填 — 查询该协作详情的 API 路径。
- `201` — 上报协作事件
  - 响应头 `x-collaboration-request-id` (string)，最小 1 个字符
  返回一个对象，字段如下：
    - `collaborationId` (string)，必填，匹配 `^[A-Za-z0-9._-]{1,128}$` — 协作编号。
    - `eventId` (string)，必填，匹配 `^[A-Za-z0-9._-]{1,128}$` — 事件编号，同一协作内唯一。
    - `result` (enum)，必填，取值 `"created"`、`"duplicate"` — 处理结果：`created` 为新建记录，`duplicate` 为重试命中的既有记录。
    - `receivedAt` (string)，必填，format date-time — 服务端接收事件的时间。
    - `fromAnchor` (object)，必填 — 来源锚点在 Trace 中的解析结果。
      - `status` (enum)，必填，取值 `"confirmed"`、`"time_ordered"`、`"candidate"`、`"ambiguous"`、`"not_found"`、`"not_provided"`、`"waiting_trace"` — 解析状态：`confirmed` 已唯一确认，`time_ordered` 仅按时间顺序确定，`candidate` 存在候选，`ambiguous` 存在多个匹配，`not_found` 未找到，`not_provided` 未提供定位信息，`waiting_trace` 等待 Trace 到达。
      - `message` (string) — 解析结果的补充说明。
      - `spanId` (string)，匹配 `^[0-9a-f]{16}$` — 已确认的来源 Span 编号，16 位十六进制。
    - `traceResolution` (object)，必填 — 两端会话与 Trace 会话的关联状态。
      - `from` (enum)，必填，取值 `"resolved"`、`"unresolved"`、`"pending"` — 发起方会话的关联状态：`resolved` 已关联，`unresolved` 未关联，`pending` 待处理。
      - `to` (enum)，必填，取值 `"resolved"`、`"unresolved"`、`"pending"` — 接收方会话的关联状态：`resolved` 已关联，`unresolved` 未关联，`pending` 待处理。
    - `endpointResolutions` (object) — 各端点的会话关联结果，键为端点标识。
    - `detailApiPath` (string)，必填 — 查询该协作详情的 API 路径。
- 失败时返回 [ApiError](../conventions.md#apierror错误对象)：
  - `409` — 同一标识与既有请求冲突
  - `413` — 正文超过 64 KiB
  - `429` — 上报频率超限

#### 示例

```sh
curl -X POST "https://<平台地址>/v1/projects/default/observation/ingest/collaborations/events"
  -H "Authorization: Bearer <项目令牌>"
  -H "Content-Type: application/json"
  -d '{
    "collaborationId": "collab-1",
    "eventId": "evt-1",
    "fromSessionId": "session-1",
    "toSessionId": "session-2",
    "description": "主 Agent 调用库存查询子 Agent",
    "content": "查询订单 ord-1001 的库存",
    "observedAt": "2026-05-12T09:00:00.000Z",
    "fromLocator": {
      "recordType": "tool",
      "name": "task"
    }
  }'
```

响应：

```json
{
  "collaborationId": "collab-1",
  "eventId": "evt-1",
  "result": "duplicate",
  "receivedAt": "2026-05-12T09:00:00.000Z",
  "fromAnchor": {
    "status": "confirmed",
    "spanId": "0123456789abcdef"
  },
  "traceResolution": {
    "from": "resolved",
    "to": "resolved"
  },
  "endpointResolutions": {
    "session-1": "resolved",
    "session-2": "resolved"
  },
  "detailApiPath": "/v1/projects/default/observation/collaborations/collab-1"
}
```

### 绑定协作会话到 Trace 会话

`POST /v1/projects/{projectId}/observation/ingest/collaborations/sessions`

同一协作会话绑定原样重试返回现有结果。eventClock 缺省为 unknown。

联调模式：OBSERVATION_RELATIONSHIPS_MOCK=1；接受调用者范围的模拟事件和会话绑定，协作列表与详情可回读。

#### 参数

- `projectId` (string)，路径，必填，最小 1 个字符 — 项目编号。
- 请求体（JSON，必填）：
  - `collaborationId` (string)，必填，匹配 `^[A-Za-z0-9._-]{1,128}$` — 协作编号。
  - `sessionId` (string)，必填，范围 1 到 512 个字符 — 协作中的会话编号。
  - `traceSessionId` (string)，必填，范围 1 到 512 个字符 — 已上报 Trace 对应的会话编号。
  - `eventClock` (enum)，取值 `"unknown"`、`"source_session"`、`"synchronized"` — 事件时钟类型：`unknown` 未知，`source_session` 与来源会话一致，`synchronized` 已与平台时钟同步。省略时为 `unknown`。

#### 返回

- `200` — 重试请求已处理
  - 响应头 `x-collaboration-request-id` (string)，最小 1 个字符
  返回一个对象，字段如下：
    - `collaborationId` (string)，必填，匹配 `^[A-Za-z0-9._-]{1,128}$` — 协作编号。
    - `sessionId` (string)，必填，范围 1 到 512 个字符 — 协作中的会话编号。
    - `traceSessionId` (string)，必填，范围 1 到 512 个字符 — 已上报 Trace 对应的会话编号。
    - `eventClock` (enum)，取值 `"unknown"`、`"source_session"`、`"synchronized"` — 事件时钟类型：`unknown` 未知，`source_session` 与来源会话一致，`synchronized` 已与平台时钟同步。省略时为 `unknown`。
    - `result` (enum)，必填，取值 `"created"`、`"duplicate"` — 处理结果：`created` 为新建绑定，`duplicate` 为重试命中的既有绑定。
    - `createdAt` (string)，format date-time — 绑定的创建时间。
- `201` — 绑定协作会话到 Trace 会话
  - 响应头 `x-collaboration-request-id` (string)，最小 1 个字符
  返回一个对象，字段如下：
    - `collaborationId` (string)，必填，匹配 `^[A-Za-z0-9._-]{1,128}$` — 协作编号。
    - `sessionId` (string)，必填，范围 1 到 512 个字符 — 协作中的会话编号。
    - `traceSessionId` (string)，必填，范围 1 到 512 个字符 — 已上报 Trace 对应的会话编号。
    - `eventClock` (enum)，取值 `"unknown"`、`"source_session"`、`"synchronized"` — 事件时钟类型：`unknown` 未知，`source_session` 与来源会话一致，`synchronized` 已与平台时钟同步。省略时为 `unknown`。
    - `result` (enum)，必填，取值 `"created"`、`"duplicate"` — 处理结果：`created` 为新建绑定，`duplicate` 为重试命中的既有绑定。
    - `createdAt` (string)，format date-time — 绑定的创建时间。
- 失败时返回 [ApiError](../conventions.md#apierror错误对象)：
  - `409` — 同一标识与既有请求冲突
  - `413` — 正文超过 64 KiB
  - `429` — 上报频率超限

#### 示例

```sh
curl -X POST "https://<平台地址>/v1/projects/default/observation/ingest/collaborations/sessions"
  -H "Authorization: Bearer <项目令牌>"
  -H "Content-Type: application/json"
  -d '{
    "collaborationId": "collab-1",
    "sessionId": "session-1",
    "traceSessionId": "trace-session-1",
    "eventClock": "synchronized"
  }'
```

响应：

```json
{
  "collaborationId": "collab-1",
  "sessionId": "session-1",
  "traceSessionId": "trace-session-1",
  "eventClock": "synchronized",
  "result": "duplicate",
  "createdAt": "2026-05-12T09:00:00.000Z"
}
```

### 归档框架交互记录

`POST /v1/projects/{projectId}/observation/ingest/upload`

通用上传和 OpenClaw 上传共用同一处理逻辑。以授权方身份存储项目数据。OpenCode 客户端使用项目 OTLP Trace 入口。

联调模式：OBSERVATION_INGEST_MOCK=1；使用项目凭据把交互转换为真实 OTLP Trace 并索引，运行状态使用进程内记录。

#### 参数

- `projectId` (string)，路径，必填，最小 1 个字符 — 项目编号。
- 请求体（JSON，必填）：
  - `task_id` (string)，必填，最小 1 个字符 — 任务编号。
  - `framework` (string)，必填，最小 1 个字符 — 框架标识，例如 `opencode`。
  - `interactions` (array of [FrameworkInteraction](#frameworkinteraction框架交互记录对象))，必填 — 交互记录列表。
  - `query` (string) — 用户输入。
  - `final_result` (string) — 最终输出。
  - `skill` (string) — 使用的 Skill 名称。
  - `skill_version` (string) — Skill 版本号。
  - `agentName` (string) — Agent 名称。
  - `timestamp` (string 或 integer) — 执行时间，ISO 8601 字符串或 Unix 毫秒时间戳。

#### 返回

- `200` — 归档框架交互记录
  返回一个对象，字段如下：
    - `success` (enum)，必填，取值 `true` — 是否受理成功，固定为 `true`。
    - `upload_id` (string)，最小 1 个字符 — 本次上传的归档编号。
    - `message` (string) — 处理结果说明。
    - `auto_evaluation` (boolean) — 是否已触发自动评价。
    - `background_analysis` (boolean) — 是否已转入后台分析。
    - `in_progress` (boolean) — 后台分析是否仍在进行。
    - `skipped` (boolean) — 是否已跳过处理。
    - `reason` (string) — 跳过处理的原因。
- 失败时返回 [ApiError](../conventions.md#apierror错误对象)：
  - 错误响应的状态码分类见[REST API 通用约定](../conventions.md#状态码与错误分类)。

#### 示例

```sh
curl -X POST "https://<平台地址>/v1/projects/default/observation/ingest/upload"
  -H "Authorization: Bearer <项目令牌>"
  -H "Content-Type: application/json"
  -d '{
    "task_id": "task-1",
    "framework": "opencode",
    "interactions": [
      {
        "type": "llm_call",
        "role": "assistant",
        "timestamp": "2026-05-12T09:00:00.000Z",
        "content": "根据订单信息选择华东仓。",
        "data": {
          "model": "gpt-4o-mini"
        }
      }
    ],
    "query": "检查订单路由规则",
    "final_result": "路由至华东仓",
    "skill": "order-routing",
    "skill_version": "3",
    "agentName": "order-agent",
    "timestamp": "2026-05-12T09:00:00.000Z"
  }'
```

响应：

```json
{
  "success": true,
  "upload_id": "upload-1",
  "message": "已归档",
  "auto_evaluation": true,
  "background_analysis": true,
  "in_progress": true,
  "skipped": false
}
```
