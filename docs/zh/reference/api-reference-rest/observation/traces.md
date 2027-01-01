# Trace 查询

## TraceSummary（Trace 摘要对象）

```json
{
  "id": "a1b2c3d4e5f60718293a4b5c6d7e8f90",
  "traceId": "a1b2c3d4e5f60718293a4b5c6d7e8f90",
  "name": "订单路由",
  "startedAt": "2026-05-12T09:00:00.000Z",
  "timestamp": "2026-05-12T09:00:00.000Z",
  "revision": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
  "spanCount": 2,
  "status": "success",
  "rootSpanId": "0123456789abcdef"
}
```

### 属性

- `id` (string)，必填，匹配 `^[0-9a-f]{32}$` — 记录编号，与 Trace 编号相同。
- `traceId` (string)，必填，匹配 `^[0-9a-f]{32}$` — Trace 编号，32 位十六进制。
- `name` (string)，必填 — Trace 名称。
- `startedAt` (string)，必填，format date-time — Trace 的开始时间。
- `timestamp` (string)，必填，format date-time — Trace 的开始时间，与 `startedAt` 相同。
- `revision` (string)，必填 — Trace 版本，64 位十六进制摘要。
- `spanCount` (integer)，必填，最小 0 — Trace 包含的 Span 数量。
- `latencyMs` (number)，最小 0，可为 null — 日志生成的 Trace 按轮计算的有效耗时，单位为毫秒。无法确定起止时间时返回 null。
- `status` (enum)，必填，取值 `"running"`、`"success"`、`"failed"`、`"interrupted"`、`"timed_out"` — Trace 执行状态：`running` 执行中，`success` 成功，`failed` 失败，`interrupted` 已中断，`timed_out` 已超时。
- `rootSpanId` (string)，匹配 `^[0-9a-f]{16}$` — 根 Span 编号，16 位十六进制；没有时省略。

## NativeCollaboration（Trace 协作关系对象）

```json
{
  "collaborationId": "collab-1",
  "nodes": [
    {
      "sessionId": "session-1",
      "name": "order-agent",
      "traceResolution": "resolved",
      "traceId": "a1b2c3d4e5f60718293a4b5c6d7e8f90",
      "spanId": "0123456789abcdef"
    },
    {
      "sessionId": "session-2",
      "name": "inventory-agent",
      "traceResolution": "resolved",
      "traceId": "a1b2c3d4e5f60718293a4b5c6d7e8f90",
      "spanId": "0123456789abcdef"
    }
  ],
  "events": [
    {
      "eventId": "evt-1",
      "fromSessionId": "session-1",
      "toSessionId": "session-2",
      "description": "主 Agent 调用库存查询子 Agent",
      "sources": [
        "automatic"
      ],
      "fromAnchor": {
        "status": "confirmed",
        "spanId": "0123456789abcdef"
      }
    }
  ],
  "automaticEvents": [
    {
      "eventId": "evt-1",
      "fromSessionId": "session-1",
      "toSessionId": "session-2",
      "description": "主 Agent 调用库存查询子 Agent",
      "sources": [
        "automatic"
      ],
      "fromAnchor": {
        "status": "confirmed",
        "spanId": "0123456789abcdef"
      }
    }
  ],
  "total": 2,
  "nextOffset": 1,
  "resolutionComplete": true
}
```

### 属性

- `collaborationId` (string)，必填 — 协作编号。
- `nodes` (array of object)，必填 — 参与协作的会话节点。
  - 每一项：
    - `sessionId` (string)，必填 — 会话编号。
    - `name` (string)，必填 — 会话对应的 Agent 名称。
    - `traceResolution` (enum)，必填，取值 `"resolved"`、`"unresolved"` — 会话与 Trace 的关联状态：`resolved` 已关联，`unresolved` 未关联。
    - `traceId` (string)，匹配 `^[0-9a-f]{32}$` — 关联的 Trace 编号，32 位十六进制。
    - `spanId` (string)，匹配 `^[0-9a-f]{16}$` — 关联的 Span 编号，16 位十六进制。
- `events` (array of object)，必填 — Trace 中已确认的 Agent 调用关系。
  - 每一项：
    - `eventId` (string)，必填 — 事件编号。
    - `fromSessionId` (string)，必填 — 发起方会话编号。
    - `toSessionId` (string)，必填 — 接收方会话编号。
    - `description` (string)，必填 — 关系描述。
    - `sources` (array of string)，必填 — 事件来源列表。
    - `fromAnchor` (object)，必填 — 来源步骤在 Trace 中的定位结果。
      - `status` (enum)，必填，取值 `"confirmed"` — 解析状态，固定为 `confirmed`，表示已唯一确认。
      - `spanId` (string)，必填，匹配 `^[0-9a-f]{16}$` — 来源步骤的 Span 编号，16 位十六进制。
- `automaticEvents` (array of object)，必填 — 自动发现并已确认的 Agent 调用关系。
  - 每一项：
    - `eventId` (string)，必填 — 事件编号。
    - `fromSessionId` (string)，必填 — 发起方会话编号。
    - `toSessionId` (string)，必填 — 接收方会话编号。
    - `description` (string)，必填 — 关系描述。
    - `sources` (array of string)，必填 — 事件来源列表。
    - `fromAnchor` (object)，必填 — 来源步骤在 Trace 中的定位结果。
      - `status` (enum)，必填，取值 `"confirmed"` — 解析状态，固定为 `confirmed`，表示已唯一确认。
      - `spanId` (string)，必填，匹配 `^[0-9a-f]{16}$` — 来源步骤的 Span 编号，16 位十六进制。
- `total` (integer)，必填，最小 0 — 已确认的关系事件总数。
- `nextOffset` (integer)，必填，最小 0，可为 null — 下一页的起始偏移量；已是末页时为 `null`。
- `resolutionComplete` (boolean)，必填 — 全部关系是否均已解析。

## 端点

### 查询 Trace 列表

`GET /v1/projects/{projectId}/observation/traces`

查询 Trace 列表。

#### 参数

- `projectId` (string)，路径，必填，匹配 `^[A-Za-z0-9_-]{1,128}$` — 项目编号。
- `cursor` (string)，查询，匹配 `^[0-9a-f]{32}$` — 上一页返回的游标，32 位十六进制。
- `limit` (integer)，查询，范围 1 到 200，默认 `50` — 每页返回的最大条数，默认 50。

#### 返回

- `200` — 可查询的 Trace
  返回一个对象，字段如下：
    - `items` (array of [TraceSummary](#tracesummarytrace-摘要对象))，必填 — 当前页的 Trace 摘要列表。
    - `nextCursor` (string)，匹配 `^[0-9a-f]{32}$` — 下一页游标，32 位十六进制；末页省略。
- 失败时返回 [ApiError](../conventions.md#apierror错误对象)：
  - `400` — 错误响应
  - `503` — 错误响应
  - `401`、`403` 属于平台通用状态码，见[REST API 通用约定](../conventions.md#状态码与错误分类)。

#### 示例

```sh
curl "https://<平台地址>/v1/projects/default/observation/traces?cursor=0f1e2d3c4b5a69788796a5b4c3d2e1f0&limit=50"
  -H "Authorization: Bearer <项目令牌>"
```

响应：

```json
{
  "items": [
    {
      "id": "a1b2c3d4e5f60718293a4b5c6d7e8f90",
      "traceId": "a1b2c3d4e5f60718293a4b5c6d7e8f90",
      "name": "订单路由",
      "startedAt": "2026-05-12T09:00:00.000Z",
      "timestamp": "2026-05-12T09:00:00.000Z",
      "revision": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
      "spanCount": 2,
      "status": "success",
      "rootSpanId": "0123456789abcdef"
    }
  ],
  "nextCursor": "0f1e2d3c4b5a69788796a5b4c3d2e1f0"
}
```

### 查询 Trace 详情

`GET /v1/projects/{projectId}/observation/traces/{traceId}`

查询 Trace 详情。

联调模式：EVALUATION_WORKBENCH_MOCK=1 时也能读取持续评测产生的样例 Trace。

#### 参数

- `projectId` (string)，路径，必填，匹配 `^[A-Za-z0-9_-]{1,128}$` — 项目编号。
- `traceId` (string)，路径，必填，匹配 `^[0-9a-f]{32}$` — Trace 编号，32 位十六进制。
- `spanLimit` (integer)，查询，范围 1 到 100，默认 `100` — 选择 Span 分页视图。默认详情形式仍返回完整已发布 Trace。
- `spanCursor` (string)，查询，最大 256 个字符 — 继续读取同一 Trace 修订的下一批 Span。
- `executionSpanId` (string)，查询，匹配 `^[a-f0-9]{16}$` — 只返回指定子 Agent 及其后代，保留整条 Trace 的修订。与 Span 分页参数互斥。
- `spanId` (string)，查询，匹配 `^[a-f0-9]{16}$` — 首屏附带指定 Span 和有界的祖先链。

#### 返回

- `200` — 已索引的 Trace 和 Span
  返回一个对象，字段如下：
    - `id` (string)，必填，匹配 `^[0-9a-f]{32}$` — 记录编号，与 Trace 编号相同。
    - `traceId` (string)，必填，匹配 `^[0-9a-f]{32}$` — Trace 编号，32 位十六进制。
    - `name` (string)，必填 — Trace 名称。
    - `startedAt` (string)，必填，format date-time — Trace 的开始时间。
    - `timestamp` (string)，必填，format date-time — Trace 的开始时间，与 `startedAt` 相同。
    - `revision` (string)，必填 — Trace 版本，64 位十六进制摘要。
    - `spanCount` (integer)，必填，最小 0 — Trace 包含的 Span 数量。
    - `latencyMs` (number)，最小 0，可为 null — 日志生成的 Trace 按轮计算的有效耗时，单位为毫秒。无法确定起止时间时返回 null。
    - `status` (enum)，必填，取值 `"running"`、`"success"`、`"failed"`、`"interrupted"`、`"timed_out"` — Trace 执行状态：`running` 执行中，`success` 成功，`failed` 失败，`interrupted` 已中断，`timed_out` 已超时。
    - `rootSpanId` (string)，匹配 `^[0-9a-f]{16}$` — 根 Span 编号，16 位十六进制；没有时省略。
    - `trace` ([TraceSummary](#tracesummarytrace-摘要对象))，必填
    - `spans` (array of [Span](common.md#spanspan-数据对象))，必填 — Trace 中的 Span 列表。
    - `displayUserSpan` (object) — 从已有输入推导的 USER 展示节点，仅随完整详情或首个分页返回，不计入 spans、spanCount、会话归档和导出。
    - `interactions` (object)，必填 — 按会话整理的交互记录，结构由上报数据决定。
    - `indexing` (boolean) — 该 Trace 还有批次在建立索引。
    - `nextSpanCursor` (string) — 有更多 Span 时返回下一页游标。
    - `summaryTokens` (number) — 当前 Trace 摘要中的 Token 总数。
- 失败时返回 [ApiError](../conventions.md#apierror错误对象)：
  - `404` — 错误响应
  - `409` — 错误响应
  - `503` — 错误响应
  - `401`、`403` 属于平台通用状态码，见[REST API 通用约定](../conventions.md#状态码与错误分类)。

#### 示例

```sh
curl "https://<平台地址>/v1/projects/default/observation/traces/a1b2c3d4e5f60718293a4b5c6d7e8f90?spanLimit=100&spanCursor=0f1e2d3c4b5a69788796a5b4c3d2e1f0&executionSpanId=0123456789abcdef&spanId=0123456789abcdef"
  -H "Authorization: Bearer <项目令牌>"
```

响应：

```json
{
  "id": "a1b2c3d4e5f60718293a4b5c6d7e8f90",
  "traceId": "a1b2c3d4e5f60718293a4b5c6d7e8f90",
  "name": "订单路由",
  "startedAt": "2026-05-12T09:00:00.000Z",
  "timestamp": "2026-05-12T09:00:00.000Z",
  "revision": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
  "spanCount": 2,
  "status": "success",
  "rootSpanId": "0123456789abcdef",
  "trace": {
    "id": "a1b2c3d4e5f60718293a4b5c6d7e8f90",
    "traceId": "a1b2c3d4e5f60718293a4b5c6d7e8f90",
    "name": "订单路由",
    "startedAt": "2026-05-12T09:00:00.000Z",
    "timestamp": "2026-05-12T09:00:00.000Z",
    "revision": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
    "spanCount": 2,
    "status": "success",
    "rootSpanId": "0123456789abcdef"
  },
  "spans": [
    {
      "traceId": "a1b2c3d4e5f60718293a4b5c6d7e8f90",
      "spanId": "0123456789abcdef",
      "name": "agent.run",
      "startTimeUnixNano": "1765435200000000000",
      "endTimeUnixNano": "1765435202500000000",
      "attributes": {
        "input": "检查订单路由规则"
      }
    }
  ],
  "interactions": {
    "messages": [
      {
        "role": "user",
        "content": "检查订单路由规则"
      }
    ]
  }
}
```

### 下载当前已索引的 Trace Span 快照

`GET /v1/projects/{projectId}/observation/traces/{traceId}/export`

导出的 v2 文件可以通过 Trace 导入接口创建副本，保留 Span ID、父子关系、纳秒时间和属性。

#### 参数

- `projectId` (string)，路径，必填，匹配 `^[A-Za-z0-9_-]{1,128}$` — 项目编号。
- `traceId` (string)，路径，必填，匹配 `^[0-9a-f]{32}$` — Trace 编号，32 位十六进制。

#### 返回

- `200` — 可重新导入的 Trace 文件
  - 响应头 `Content-Disposition` (string) — 附件及下载文件名
  返回一个 [SpanTraceBundle](common.md#spantracebundletrace-span-快照对象) 对象。
- 失败时返回 [ApiError](../conventions.md#apierror错误对象)：
  - `401` — 错误响应
  - `403` — 错误响应
  - `404` — 错误响应
  - `409` — 错误响应
  - `413` — 导出文件超过本服务允许导入的大小
  - `503` — 错误响应

#### 示例

```sh
curl "https://<平台地址>/v1/projects/default/observation/traces/a1b2c3d4e5f60718293a4b5c6d7e8f90/export"
  -H "Authorization: Bearer <项目令牌>"
```

响应：

```json
{
  "format": "agent-insight.trace-bundle",
  "version": 2,
  "traceId": "a1b2c3d4e5f60718293a4b5c6d7e8f90",
  "spans": [
    {
      "traceId": "a1b2c3d4e5f60718293a4b5c6d7e8f90",
      "spanId": "0123456789abcdef",
      "name": "agent.run",
      "startTimeUnixNano": "1765435200000000000",
      "endTimeUnixNano": "1765435202500000000",
      "attributes": {
        "input": "检查订单路由规则"
      }
    }
  ]
}
```

### 读取 Trace 中的 Agent 调用关系

`GET /v1/projects/{projectId}/observation/traces/{traceId}/collaboration`

读取该 Trace 中可直接确认的 Agent 调用关系。

#### 参数

- `projectId` (string)，路径，必填，匹配 `^[A-Za-z0-9_-]{1,128}$` — 项目编号。
- `traceId` (string)，路径，必填，匹配 `^[0-9a-f]{32}$` — Trace 编号，32 位十六进制。
- `offset` (integer)，查询，最小 0，默认 `0` — 关系事件的起始偏移量，从 0 开始。
- `limit` (integer)，查询，范围 1 到 100，默认 `100` — 每页返回的关系事件最大条数，默认 100。

#### 返回

- `200` — Trace 中记录的 Agent 调用及触发步骤。没有唯一匹配的目标保留为未关联节点。
  返回一个 [NativeCollaboration](#nativecollaborationtrace-协作关系对象) 对象。
- 失败时返回 [ApiError](../conventions.md#apierror错误对象)：
  - `404` — 错误响应
  - `409` — 错误响应
  - `503` — 错误响应
  - `401`、`403` 属于平台通用状态码，见[REST API 通用约定](../conventions.md#状态码与错误分类)。

#### 示例

```sh
curl "https://<平台地址>/v1/projects/default/observation/traces/a1b2c3d4e5f60718293a4b5c6d7e8f90/collaboration?offset=0&limit=100"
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
      "spanId": "0123456789abcdef"
    },
    {
      "sessionId": "session-2",
      "name": "inventory-agent",
      "traceResolution": "resolved",
      "traceId": "a1b2c3d4e5f60718293a4b5c6d7e8f90",
      "spanId": "0123456789abcdef"
    }
  ],
  "events": [
    {
      "eventId": "evt-1",
      "fromSessionId": "session-1",
      "toSessionId": "session-2",
      "description": "主 Agent 调用库存查询子 Agent",
      "sources": [
        "automatic"
      ],
      "fromAnchor": {
        "status": "confirmed",
        "spanId": "0123456789abcdef"
      }
    }
  ],
  "automaticEvents": [
    {
      "eventId": "evt-1",
      "fromSessionId": "session-1",
      "toSessionId": "session-2",
      "description": "主 Agent 调用库存查询子 Agent",
      "sources": [
        "automatic"
      ],
      "fromAnchor": {
        "status": "confirmed",
        "spanId": "0123456789abcdef"
      }
    }
  ],
  "total": 2,
  "nextOffset": 1,
  "resolutionComplete": true
}
```
