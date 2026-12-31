# 多 Agent 协作

## CollaborationList（协作列表对象）

```json
{
  "items": [
    {
      "collaborationId": "collab-1",
      "sourceType": "opencode",
      "sourceRef": "session-1",
      "eventCount": 5,
      "diagnostics": [],
      "createdAt": "2026-05-12T08:30:00.000Z",
      "updatedAt": "2026-05-12T09:10:00.000Z"
    }
  ],
  "nextCursor": "eyJvZmZzZXQiOjUw"
}
```

### 属性

- `items` (array of [CollaborationSummary](#collaborationsummary协作摘要对象))，必填 — 协作摘要列表。
- `nextCursor` (string)，必填，可为 null — 继续读取的游标，末页返回 null。

## CollaborationSummary（协作摘要对象）

```json
{
  "collaborationId": "collab-1",
  "sourceType": "opencode",
  "sourceRef": "session-1",
  "eventCount": 5,
  "diagnostics": [],
  "createdAt": "2026-05-12T08:30:00.000Z",
  "updatedAt": "2026-05-12T09:10:00.000Z"
}
```

### 属性

- `collaborationId` (string)，必填，最小 1 个字符 — 协作编号。
- `sourceType` (string)，必填，最小 1 个字符 — 协作来源的类型，例如上报框架标识。
- `sourceRef` (string)，可为 null — 来源记录的引用编号；没有时为 `null`。
- `eventCount` (integer)，必填，最小 0 — 协作包含的关系事件数量。
- `diagnostics` (array of 任意) — 协作解析过程中的诊断信息列表。
- `createdAt` (string)，format date-time — 创建时间。
- `updatedAt` (string)，format date-time — 最近更新时间。

## CollaborationEvent（协作事件对象）

```json
{
  "eventId": "evt-1",
  "fromSessionId": "session-1",
  "toSessionId": "session-2",
  "description": "主 Agent 调用库存查询子 Agent",
  "content": "查询订单 ord-1001 的库存",
  "observedAt": "2026-05-12T09:00:00.000Z",
  "receivedAt": "2026-05-12T09:00:00.000Z",
  "sources": [
    "reported"
  ],
  "fromLocator": {
    "recordType": "tool",
    "name": "task"
  },
  "fromAnchor": {
    "status": "confirmed",
    "message": "已定位到工具调用步骤",
    "position": {
      "interactionIndex": 3
    },
    "candidates": [],
    "orderIndex": 1,
    "spanId": "0123456789abcdef"
  }
}
```

### 属性

- `eventId` (string)，必填，最小 1 个字符 — 事件编号。
- `fromSessionId` (string)，必填，最小 1 个字符 — 发起方会话编号。
- `toSessionId` (string)，必填，最小 1 个字符 — 接收方会话编号。
- `description` (string)，必填 — 关系描述，例如“主 Agent 调用子 Agent”。
- `content` (string) — 事件附带的原始内容，例如调用指令。
- `observedAt` (string)，format date-time — 事件在来源系统中的发生时间。
- `receivedAt` (string)，format date-time — 平台接收事件的时间。
- `sources` (array of string)，必填 — 事件来源列表，例如 `reported` 为调用方上报，`automatic` 为自动发现。
- `fromLocator` (任意) — 来源定位信息，用于在 Trace 中定位触发步骤：`recordType=tool` 时按工具记录名称或记录编号定位，`recordType=shell` 时按命令片段定位，提供 `spanId` 时直接定位到 Span。
- `fromAnchor` (object)，必填 — 来源锚点在 Trace 中的解析结果。
  - `status` (string)，必填，最小 1 个字符 — 解析状态，例如 `confirmed` 表示已唯一确认来源步骤。
  - `message` (string) — 解析结果的补充说明。
  - `position` (object) — 按交互序号定位时的位置信息。
    - `interactionIndex` (integer)，必填，最小 0 — 触发步骤在交互记录中的序号，从 0 开始。
  - `candidates` (array of 任意) — 存在多个候选时的候选步骤列表。
  - `orderIndex` (integer)，最小 1 — 按时间顺序确定时的顺序号，从 1 开始。
  - `spanId` (string)，匹配 `^[0-9a-f]{16}$` — 已关联 Trace 中唯一确认的来源步骤。

## CollaborationNode（协作节点对象）

```json
{
  "sessionId": "session-1",
  "name": "order-agent",
  "traceResolution": "resolved",
  "traceId": "a1b2c3d4e5f60718293a4b5c6d7e8f90",
  "spanId": "0123456789abcdef",
  "message": "负责订单路由"
}
```

### 属性

- `sessionId` (string)，必填，最小 1 个字符 — 协作中的会话编号。
- `name` (string)，必填，最小 1 个字符 — 会话对应的 Agent 名称。
- `traceResolution` (string)，必填，最小 1 个字符 — 会话与 Trace 的关联状态：`resolved` 为已关联，其他值表示未关联。
- `traceId` (string)，匹配 `^[0-9a-f]{32}$` — 项目内可访问的新版 Trace ID。会话 ID 与 Trace ID 独立。
- `message` (string) — 会话的补充说明；没有时省略。

## CollaborationPage（协作明细对象）

```json
{
  "collaborationId": "collab-1",
  "nodes": [
    {
      "sessionId": "session-1",
      "name": "order-agent",
      "traceResolution": "resolved",
      "traceId": "a1b2c3d4e5f60718293a4b5c6d7e8f90",
      "spanId": "0123456789abcdef",
      "message": "负责订单路由"
    },
    {
      "sessionId": "session-2",
      "name": "inventory-agent",
      "traceResolution": "resolved",
      "traceId": "a1b2c3d4e5f60718293a4b5c6d7e8f90",
      "spanId": "0123456789abcdef",
      "message": "负责订单路由"
    }
  ],
  "events": [
    {
      "eventId": "evt-1",
      "fromSessionId": "session-1",
      "toSessionId": "session-2",
      "description": "主 Agent 调用库存查询子 Agent",
      "content": "查询订单 ord-1001 的库存",
      "observedAt": "2026-05-12T09:00:00.000Z",
      "receivedAt": "2026-05-12T09:00:00.000Z",
      "sources": [
        "reported"
      ],
      "fromLocator": {
        "recordType": "tool",
        "name": "task"
      },
      "fromAnchor": {
        "status": "confirmed",
        "message": "已定位到工具调用步骤",
        "position": {
          "interactionIndex": 3
        },
        "candidates": [],
        "orderIndex": 1,
        "spanId": "0123456789abcdef"
      }
    }
  ],
  "automaticEvents": [],
  "total": 5,
  "nextOffset": 1,
  "resolutionComplete": true
}
```

### 属性

- `collaborationId` (string)，必填，最小 1 个字符 — 协作编号。
- `nodes` (array of [CollaborationNode](#collaborationnode协作节点对象))，必填 — 协作中的会话节点列表。
- `events` (array of [CollaborationEvent](#collaborationevent协作事件对象))，必填 — 调用方上报的关系事件，按 `offset` 和 `limit` 分页。
- `automaticEvents` (array of [CollaborationEvent](#collaborationevent协作事件对象))，必填 — 自动发现的关系事件，不参与分页。
- `total` (integer)，必填，最小 0 — 上报关系事件的总数。
- `nextOffset` (integer)，必填，最小 0，可为 null — 下一页的起始偏移量；已是末页时为 `null`。
- `resolutionComplete` (boolean)，必填 — 全部关系是否均已解析到 Trace。

## 端点

### 列出项目可见的协作

`GET /v1/projects/{projectId}/observation/collaborations`

按最近更新时间降序返回，同一时间的记录保持稳定顺序。

联调模式：OBSERVATION_RELATIONSHIPS_MOCK=1；提供有多条记录的示例协作，支持分页和重建 Trace 关联。

#### 参数

- `projectId` (string)，路径，必填，匹配 `^[A-Za-z0-9_-]{1,128}$` — 项目编号。
- `limit` (integer)，查询，范围 1 到 100，默认 `50` — 每页返回的最大条数，默认 50。
- `cursor` (string)，查询，最小 1 个字符 — 上一页返回的游标，用于读取下一页。

#### 返回

- `200` — 协作摘要分页。
  返回一个 [CollaborationList](#collaborationlist协作列表对象) 对象。
- 失败时返回 [ApiError](../conventions.md#apierror错误对象)：
  - `400` — 分页参数无效。
  - `401` — 凭据无效。
  - `403` — 访问被拒绝。

#### 示例

```sh
curl "https://<平台地址>/v1/projects/default/observation/collaborations?limit=50&cursor=eyJvZmZzZXQiOjEwMH0%3D"
  -H "Authorization: Bearer <项目令牌>"
```

响应：

```json
{
  "items": [
    {
      "collaborationId": "collab-1",
      "sourceType": "opencode",
      "sourceRef": "session-1",
      "eventCount": 5,
      "diagnostics": [],
      "createdAt": "2026-05-12T08:30:00.000Z",
      "updatedAt": "2026-05-12T09:10:00.000Z"
    }
  ],
  "nextCursor": "eyJvZmZzZXQiOjUw"
}
```

### 查询协作成员、关系和原始 Trace 引用

`GET /v1/projects/{projectId}/observation/collaborations/{collaborationId}`

offset 和 limit 适用于上报的关系事件。自动发现的关系另行返回，页面使用事件标识合并各页。部分关系无法解析时，仍返回可用数据。

联调模式：OBSERVATION_RELATIONSHIPS_MOCK=1；提供有多条记录的示例协作，支持分页和重建 Trace 关联。

#### 参数

- `projectId` (string)，路径，必填，匹配 `^[A-Za-z0-9_-]{1,128}$` — 项目编号。
- `collaborationId` (string)，路径，必填，最小 1 个字符 — 协作编号。
- `offset` (integer)，查询，范围 0 到 10000000，默认 `0` — 上报关系事件的起始偏移量，从 0 开始。
- `limit` (integer)，查询，范围 1 到 100，默认 `100` — 每页返回的上报关系事件最大条数，默认 100。

#### 返回

- `200` — 协作关系分页。
  返回一个 [CollaborationPage](#collaborationpage协作明细对象) 对象。
- 失败时返回 [ApiError](../conventions.md#apierror错误对象)：
  - `400` — 分页参数无效。
  - `401` — 凭据无效。
  - `403` — 访问被拒绝。
  - `404` — 协作不存在或对当前项目不可见。

#### 示例

```sh
curl "https://<平台地址>/v1/projects/default/observation/collaborations/collab-1?offset=0&limit=100"
  -H "Authorization: Bearer <项目令牌>"
```

响应：

```json
{
  "collaborationId": "collab-1",
  "nodes": [
    {
      "sessionId": "session-1",
      "name": "order-agent",
      "traceResolution": "resolved",
      "traceId": "a1b2c3d4e5f60718293a4b5c6d7e8f90",
      "spanId": "0123456789abcdef",
      "message": "负责订单路由"
    },
    {
      "sessionId": "session-2",
      "name": "inventory-agent",
      "traceResolution": "resolved",
      "traceId": "a1b2c3d4e5f60718293a4b5c6d7e8f90",
      "spanId": "0123456789abcdef",
      "message": "负责订单路由"
    }
  ],
  "events": [
    {
      "eventId": "evt-1",
      "fromSessionId": "session-1",
      "toSessionId": "session-2",
      "description": "主 Agent 调用库存查询子 Agent",
      "content": "查询订单 ord-1001 的库存",
      "observedAt": "2026-05-12T09:00:00.000Z",
      "receivedAt": "2026-05-12T09:00:00.000Z",
      "sources": [
        "reported"
      ],
      "fromLocator": {
        "recordType": "tool",
        "name": "task"
      },
      "fromAnchor": {
        "status": "confirmed",
        "message": "已定位到工具调用步骤",
        "position": {
          "interactionIndex": 3
        },
        "candidates": [],
        "orderIndex": 1,
        "spanId": "0123456789abcdef"
      }
    }
  ],
  "automaticEvents": [],
  "total": 5,
  "nextOffset": 1,
  "resolutionComplete": true
}
```

### 重新关联协作事件与 Trace

`POST /v1/projects/{projectId}/observation/collaborations/relink`

项目授权后重建已有记录的关联。

联调模式：OBSERVATION_RELATIONSHIPS_MOCK=1；提供有多条记录的示例协作，支持分页和重建 Trace 关联。

#### 参数

- `projectId` (string)，路径，必填，最小 1 个字符 — 项目编号。
- 请求体（JSON，必填）：
  - `collaborationId` (string)，必填，最小 1 个字符 — 要重新关联的协作编号。

#### 返回

- `200` — 关联结果
  返回一个对象，字段如下：
    - `status` (enum)，必填，取值 `"resolved"`、`"pending"` — 关联状态：`resolved` 表示全部事件已关联到 Trace，`pending` 表示仍有事件等待 Trace 到达。
    - `collaborationId` (string)，必填 — 协作编号。
- 失败时返回 [ApiError](../conventions.md#apierror错误对象)：
  - 错误响应的状态码分类见[REST API 通用约定](../conventions.md#状态码与错误分类)。

#### 示例

```sh
curl -X POST "https://<平台地址>/v1/projects/default/observation/collaborations/relink"
  -H "Authorization: Bearer <项目令牌>"
  -H "Content-Type: application/json"
  -d '{
    "collaborationId": "collab-1"
  }'
```

响应：

```json
{
  "status": "resolved",
  "collaborationId": "collab-1"
}
```
