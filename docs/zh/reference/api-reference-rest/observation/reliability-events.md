# 可靠性事件上报

## RasEvent（可靠性事件对象）

```json
{
  "taskId": "task-1",
  "type": "fault.detected",
  "deliveryId": "dlv-1",
  "ts": "2026-05-12T09:00:00.000Z",
  "payload": {
    "faultType": "tool-timeout"
  },
  "framework": "opencode",
  "anomalyKind": "tool_timeout",
  "severity": "high",
  "summary": "检测到工具调用连续失败。",
  "actionTypes": "retry",
  "rasSessionKey": "task-1"
}
```

### 属性

- `taskId` (string)，必填，最小 1 个字符 — 任务编号。
- `type` (string)，必填，最小 1 个字符 — 事件类型。
- `deliveryId` (string)，必填，最小 1 个字符 — 投递编号，同一任务内用于重试去重。
- `ts` (string 或 integer) — 事件发生时间，ISO 8601 字符串或 Unix 毫秒时间戳。
- `payload` (任意) — 事件正文。
- `framework` (string) — 上报框架标识。
- `anomalyKind` (string) — 异常类型。
- `severity` (string) — 严重级别。
- `summary` (string) — 事件摘要。
- `actionTypes` (string) — 触发的处置动作类型。
- `rasSessionKey` (string) — 可靠性会话键，用于关联同一会话内的事件。

## 端点

### 上报可靠性事件

`POST /v1/projects/{projectId}/observation/ingest/ras-events`

支持单条和批量。相同任务和 deliveryId 用于重试去重。

#### 参数

- `projectId` (string)，路径，必填，最小 1 个字符 — 项目编号。
- 请求体（JSON，必填）：
  - 包含 `taskId`、`type`、`deliveryId`：
    - `taskId` (string)，必填，最小 1 个字符 — 任务编号。
    - `type` (string)，必填，最小 1 个字符 — 事件类型。
    - `deliveryId` (string)，必填，最小 1 个字符 — 投递编号，同一任务内用于重试去重。
    - `ts` (string 或 integer) — 事件发生时间，ISO 8601 字符串或 Unix 毫秒时间戳。
    - `payload` (任意) — 事件正文。
    - `framework` (string) — 上报框架标识。
    - `anomalyKind` (string) — 异常类型。
    - `severity` (string) — 严重级别。
    - `summary` (string) — 事件摘要。
    - `actionTypes` (string) — 触发的处置动作类型。
    - `rasSessionKey` (string) — 可靠性会话键，用于关联同一会话内的事件。
  - 或 包含 `events`：
    - `events` (array of [RasEvent](#rasevent可靠性事件对象))，必填，最小 1 项 — 批量上报的事件列表，至少 1 条。

#### 返回

- `200` — 上报可靠性事件
  返回一个对象，字段如下：
    - `status` (enum)，必填，取值 `"ok"` — 处理状态，固定为 `ok`。
    - `written` (integer)，必填，最小 0 — 实际写入的事件数量。
    - `ids` (array of string)，必填 — 已写入事件的投递编号列表。
- 失败时返回 [ApiError](../conventions.md#apierror错误对象)：
  - 错误响应的状态码分类见[REST API 通用约定](../conventions.md#状态码与错误分类)。

#### 示例

```sh
curl -X POST "https://<平台地址>/v1/projects/default/observation/ingest/ras-events"
  -H "Authorization: Bearer <项目令牌>"
  -H "Content-Type: application/json"
  -d '{
    "taskId": "task-1",
    "type": "fault.detected",
    "deliveryId": "dlv-1",
    "ts": "2026-05-12T09:00:00.000Z",
    "payload": {
      "faultType": "tool-timeout"
    },
    "framework": "opencode",
    "anomalyKind": "tool_timeout",
    "severity": "high",
    "summary": "检测到工具调用连续失败。",
    "actionTypes": "retry",
    "rasSessionKey": "task-1"
  }'
```

响应：

```json
{
  "status": "ok",
  "written": 1,
  "ids": [
    "dlv-1"
  ]
}
```

### 查询可靠性事件或任务汇总

`GET /v1/projects/{projectId}/observation/ingest/ras-events`

查询可靠性事件或任务汇总。

#### 参数

- `projectId` (string)，路径，必填，最小 1 个字符 — 项目编号。
- `taskId` (string)，查询，最小 1 个字符 — 任务编号。
- `taskIds` (string)，查询 — 多个任务以逗号分隔。提供时优先于 taskId。
- `summary` (enum)，查询，取值 `"0"`、`"1"` — 1 返回汇总，无任务筛选时返回近期可靠性 Trace。
- `limit` (integer)，查询，最小 1 — 返回记录的最大条数。

#### 返回

- `200` — 查询可靠性事件或任务汇总
  返回一个对象，字段如下：
    - `status` (enum)，必填，取值 `"ok"` — 处理状态，固定为 `ok`。
    - `events` (array of object) — 可靠性事件列表。
      - 每一项：
        - `id` (string)，必填，最小 1 个字符 — 事件编号。
        - `deliveryId` (string)，必填，最小 1 个字符 — 投递编号。
        - `type` (string)，必填，最小 1 个字符 — 事件类型。
        - `taskId` (string)，必填，最小 1 个字符 — 所属任务编号。
        - `framework` (string)，可为 null — 上报框架；未知时为 `null`。
        - `platform` (string)，可为 null — 运行平台；未知时为 `null`。
        - `anomalyKind` (string)，可为 null — 异常类型；未知时为 `null`。
        - `severity` (string)，可为 null — 严重级别；未知时为 `null`。
        - `summary` (string)，可为 null — 事件摘要；未知时为 `null`。
        - `actionTypes` (string)，可为 null — 处置动作类型；未知时为 `null`。
        - `payloadJson` (string) — 事件正文的 JSON 字符串。
        - `ts` (string)，必填，format date-time — 事件发生时间。
    - `byTask` (object，值为 object) — 按任务汇总的可靠性统计，键为任务编号。
      - 每一项：
        - `count` (integer)，必填，最小 0 — 事件数量。
        - `kinds` (array of string)，必填 — 出现过的异常类型列表。
        - `maxSeverity` (string)，必填，可为 null — 最高严重级别；没有事件时为 `null`。
        - `summaries` (array of string)，必填 — 事件摘要列表。
        - `latestTs` (string)，必填，format date-time，可为 null — 最近一次事件的时间；没有事件时为 `null`。
        - `actionTypes` (array of string)，必填 — 出现过的处置动作类型列表。
        - `hasFault` (boolean)，必填 — 是否存在故障。
        - `recoveryStarted` (boolean)，必填 — 是否已开始恢复。
        - `recoveryOutcome` (enum)，必填，取值 `"none"`、`"success"`、`"failed"`、`"unknown"` — 恢复结果：`none` 未恢复，`success` 成功，`failed` 失败，`unknown` 未知。
        - `abortedStream` (boolean)，必填 — 输出流是否被中断。
    - `traces` (array of object) — 没有任务筛选时返回的近期可靠性 Trace。
      - 每一项：
        - `taskId` (string)，必填，最小 1 个字符 — 任务编号。
        - `executionId` (string)，必填，最小 1 个字符 — 执行编号。
        - `latestTs` (string)，必填，format date-time — 最近一次事件的时间。
        - `completedAt` (string)，必填，format date-time，可为 null — 执行完成时间；未完成时为 `null`。
        - `anomalyKind` (string)，必填，最小 1 个字符 — 异常类型。
        - `severity` (string)，必填，可为 null — 严重级别；没有时为 `null`。
        - `summary` (string)，必填，可为 null — 事件摘要；没有时为 `null`。
        - `eventCount` (integer)，必填，最小 0 — 事件数量。
        - `traceStatus` (enum)，必填，取值 `"running"`、`"success"`、`"failed"` — Trace 执行状态：`running` 执行中，`success` 成功，`failed` 失败。
        - `traceStatusReason` (string)，必填 — Trace 状态的原因说明。
        - `hasFault` (boolean)，必填 — 是否存在故障。
        - `recoveryStarted` (boolean)，必填 — 是否已开始恢复。
        - `recoveryOutcome` (enum)，必填，取值 `"none"`、`"success"`、`"failed"`、`"unknown"` — 恢复结果：`none` 未恢复，`success` 成功，`failed` 失败，`unknown` 未知。
        - `abortedStream` (boolean)，必填 — 输出流是否被中断。
        - `platform` (string)，必填，可为 null — 运行平台；未知时为 `null`。
        - `framework` (string)，必填，可为 null — 上报框架；未知时为 `null`。
        - `agentName` (string)，必填，可为 null — Agent 名称；未知时为 `null`。
        - `clientId` (string)，必填，可为 null — 设备编号；未知时为 `null`。
        - `hostIp` (string)，必填，可为 null — 主机地址；未知时为 `null`。
        - `hostName` (string)，必填，可为 null — 主机名称；未知时为 `null`。
        - `observedIp` (string)，必填，可为 null — 观测到的公网地址；未知时为 `null`。
    - `executionId` (string)，可为 null — 指定任务关联的执行编号；没有关联执行时为 `null`。
- 失败时返回 [ApiError](../conventions.md#apierror错误对象)：
  - 错误响应的状态码分类见[REST API 通用约定](../conventions.md#状态码与错误分类)。

#### 示例

```sh
curl "https://<平台地址>/v1/projects/default/observation/ingest/ras-events?taskId=task-1&taskIds=task-1%2Ctask-2&summary=1&limit=50"
  -H "Authorization: Bearer <项目令牌>"
```

响应：

```json
{
  "status": "ok",
  "events": [
    {
      "taskId": "task-1",
      "type": "fault.detected",
      "deliveryId": "dlv-1",
      "ts": "2026-05-12T09:00:00.000Z",
      "payload": {
        "faultType": "tool-timeout"
      },
      "framework": "opencode",
      "anomalyKind": "tool_timeout",
      "severity": "high",
      "summary": "检测到工具调用连续失败。",
      "actionTypes": "retry",
      "rasSessionKey": "task-1",
      "id": "ras-1",
      "payloadJson": "{\"faultType\":\"tool-timeout\"}"
    }
  ],
  "byTask": {
    "task-1": {
      "count": 3,
      "kinds": [
        "tool_timeout"
      ],
      "maxSeverity": "high",
      "summaries": [
        "检测到工具调用连续失败。"
      ],
      "latestTs": "2026-05-12T09:10:00.000Z",
      "actionTypes": [
        "retry"
      ],
      "hasFault": true,
      "recoveryStarted": true,
      "recoveryOutcome": "success",
      "abortedStream": false
    }
  },
  "traces": [
    {
      "taskId": "task-1",
      "executionId": "exec-1",
      "latestTs": "2026-05-12T09:10:00.000Z",
      "completedAt": "2026-05-12T09:10:00.000Z",
      "anomalyKind": "tool_timeout",
      "severity": "high",
      "summary": "检测到工具调用连续失败。",
      "eventCount": 3,
      "traceStatus": "failed",
      "traceStatusReason": "工具调用超时",
      "hasFault": true,
      "recoveryStarted": true,
      "recoveryOutcome": "success",
      "abortedStream": false,
      "platform": "opencode",
      "framework": "opencode",
      "agentName": "order-agent",
      "clientId": "client-7f3a",
      "hostIp": "10.0.0.8",
      "hostName": "worker-1",
      "observedIp": "203.0.113.10"
    }
  ],
  "executionId": "exec-1"
}
```

### 按授权范围删除可靠性运行记录

`DELETE /v1/projects/{projectId}/observation/ingest/ras-events`

删除请求项目和当前用户有权管理的运行记录及关联可靠性事件。

#### 参数

- `projectId` (string)，路径，必填，最小 1 个字符 — 项目编号。
- 请求体（JSON，必填）：
  - 包含 `taskIds`：
    - `taskIds` (array of string)，必填，范围 1 到 200 项 — 待删除记录所属的任务编号列表，最多 200 个。
  - 或 包含 `taskId`：
    - `taskId` (string)，必填，最小 1 个字符 — 待删除记录所属的任务编号。

#### 返回

- `200` — 按授权范围删除可靠性运行记录
  返回一个对象，字段如下：
    - `status` (enum)，必填，取值 `"ok"` — 处理状态，固定为 `ok`。
    - `taskIds` (array of string)，必填 — 已处理的任务编号列表。
    - `deleted` (object)，必填 — 按数据类别统计的删除数量。
      - `ras` (integer)，必填，最小 0 — 删除的可靠性事件数量。
      - `executions` (integer)，必填，最小 0 — 删除的执行记录数量。
      - `sessions` (integer)，必填，最小 0 — 删除的会话数量。
- 失败时返回 [ApiError](../conventions.md#apierror错误对象)：
  - 错误响应的状态码分类见[REST API 通用约定](../conventions.md#状态码与错误分类)。

#### 示例

```sh
curl -X DELETE "https://<平台地址>/v1/projects/default/observation/ingest/ras-events"
  -H "Authorization: Bearer <项目令牌>"
  -H "Content-Type: application/json"
  -d '{
    "taskId": "task-1"
  }'
```

响应：

```json
{
  "status": "ok",
  "taskIds": [
    "task-1"
  ],
  "deleted": {
    "ras": 3,
    "executions": 1,
    "sessions": 1
  }
}
```
