# 执行会话与可靠性

## ExecutionSession（执行会话对象）

```json
{
  "executionId": "exec-1",
  "interactions": [
    {
      "role": "user",
      "content": "检查订单路由规则"
    }
  ],
  "traceNodes": [
    {
      "spanId": "0123456789abcdef",
      "name": "agent.run"
    }
  ],
  "thread": {
    "id": "thread-1",
    "previousExecutionId": "exec-0",
    "nextExecutionId": "exec-2",
    "events": [
      {
        "type": "continue",
        "at": "2026-05-12T09:00:00.000Z"
      }
    ]
  }
}
```

### 属性

- `executionId` (string)，必填，最小 1 个字符 — 执行编号。
- `interactions` (array of object)，必填 — 该执行的交互记录列表，结构由上报方决定。
- `traceNodes` (array of object)，必填 — 该执行对应的 Trace 节点列表。
- `thread` (object) — 执行所属的会话线程。
  - `id` (string)，必填，最小 1 个字符 — 线程编号。
  - `previousExecutionId` (string)，最小 1 个字符 — 线程内上一个执行的编号；没有时省略。
  - `nextExecutionId` (string)，最小 1 个字符 — 线程内下一个执行的编号；没有时省略。
  - `events` (array of object)，必填 — 线程内的事件列表，结构由上报方决定。

## ExecutionRecoveryAction（恢复动作对象）

```json
{
  "type": "retry",
  "message": "重试工具调用"
}
```

### 属性

- `type` (string)，必填 — 处置动作类型，例如 `retry`、`restart`。
- `message` (string) — 处置动作说明。

## ExecutionRecoveryResult（恢复结果对象）

```json
{
  "action": "retry",
  "ok": true,
  "channel": "chat",
  "occurredAt": "2026-05-12T09:10:00.000Z",
  "phase": "terminating",
  "deliveryMessageId": "msg-2",
  "message": "已重新发起工具调用"
}
```

### 属性

- `action` (string)，必填 — 处置动作类型。
- `ok` (boolean)，必填 — 处置是否成功。
- `channel` (string) — 处置下发使用的通道。
- `error` (string) — 处置失败时的错误信息。
- `occurredAt` (string)，必填，format date-time — 处置结果的发生时间。
- `phase` (enum)，取值 `"terminating"`、`"failed"` — 处置发生的阶段：`terminating` 表示执行终止中，`failed` 表示执行已失败。
- `deliveryMessageId` (string) — 处置消息的编号。
- `message` (string) — 处置结果说明。

## ExecutionReliability（执行可靠性对象）

```json
{
  "executionId": "exec-1",
  "lifecycleStatus": "failed",
  "anomalyStatus": "recovered",
  "anomalyCount": 1,
  "summary": {
    "faultDetected": true,
    "mitigationTriggered": true,
    "recovered": true,
    "finalOutcome": "success"
  },
  "faults": [
    {
      "faultType": "tool-timeout",
      "severity": "high",
      "summary": "工具调用连续超时",
      "firstOccurredAt": "2026-05-12T09:00:00.000Z",
      "timeline": [
        {
          "phase": "detected",
          "eventId": "evt-1",
          "occurredAt": "2026-05-12T09:00:00.000Z",
          "actions": [
            "retry"
          ]
        }
      ]
    }
  ],
  "markers": [
    {
      "id": "marker-1",
      "kind": "recovery",
      "severity": "high",
      "summary": "已通过重试恢复",
      "occurredAt": "2026-05-12T09:10:00.000Z",
      "anchor": {
        "spanId": "0123456789abcdef",
        "messageId": "msg-1",
        "partId": "part-1",
        "callId": "call-1",
        "channel": "chat"
      },
      "actions": [
        {
          "type": "retry",
          "message": "重试工具调用"
        }
      ],
      "results": [
        {
          "action": "retry",
          "ok": true,
          "channel": "chat",
          "occurredAt": "2026-05-12T09:10:00.000Z",
          "phase": "terminating",
          "deliveryMessageId": "msg-2",
          "message": "已重新发起工具调用"
        }
      ]
    }
  ]
}
```

### 属性

- `executionId` (string)，必填，最小 1 个字符 — 执行编号。
- `lifecycleStatus` (string)，必填 — 执行的生命周期状态，例如 `running`、`success`、`failed`。
- `anomalyStatus` (string)，必填 — 异常处置状态，例如 `detected`、`mitigating`、`recovered`、`unrecovered`。
- `anomalyCount` (integer)，必填，最小 0 — 该执行记录的异常数量。
- `summary` (object)，必填 — 可靠性摘要。
  - `faultDetected` (boolean)，必填 — 是否检测到故障。
  - `mitigationTriggered` (boolean)，必填 — 是否触发过处置动作。
  - `recovered` (boolean)，必填 — 故障是否已恢复。
  - `finalOutcome` (string)，必填 — 执行的最终结果。
- `faults` (array of object)，必填 — 按故障类型归组的时间线。
  - 每一项：
    - `faultType` (string)，必填 — 故障类型。
    - `severity` (string)，必填 — 严重级别。
    - `summary` (string)，必填，可为 null — 故障摘要；没有时为 `null`。
    - `firstOccurredAt` (string)，必填，format date-time — 该故障首次发生的时间。
    - `timeline` (array of object)，必填 — 该故障的事件时间线。
      - 每一项：
        - `phase` (string)，必填 — 事件所属阶段。
        - `eventId` (string)，必填，最小 1 个字符 — 事件编号。
        - `occurredAt` (string)，必填，format date-time — 事件发生时间。
        - `actions` (array of string) — 该阶段触发的处置动作类型列表。
- `markers` (array of [ExecutionReliabilityMarker](#executionreliabilitymarker可靠性事件标记对象)) — 可靠性标记列表，例如恢复点或处置结果。

## ExecutionReliabilityAnchor（可靠性事件定位对象）

```json
{
  "spanId": "0123456789abcdef",
  "messageId": "msg-1",
  "partId": "part-1",
  "callId": "call-1",
  "channel": "chat"
}
```

### 属性

- `spanId` (string) — 来源步骤的 Span 编号。
- `messageId` (string) — 来源消息的编号。
- `partId` (string) — 来源消息片段的编号。
- `callId` (string) — 来源工具调用的编号。
- `channel` (string) — 来源消息所属的通道。

## ExecutionReliabilityMarker（可靠性事件标记对象）

```json
{
  "id": "marker-1",
  "kind": "recovery",
  "severity": "high",
  "summary": "已通过重试恢复",
  "occurredAt": "2026-05-12T09:10:00.000Z",
  "anchor": {
    "spanId": "0123456789abcdef",
    "messageId": "msg-1",
    "partId": "part-1",
    "callId": "call-1",
    "channel": "chat"
  },
  "actions": [
    {
      "type": "retry",
      "message": "重试工具调用"
    }
  ],
  "results": [
    {
      "action": "retry",
      "ok": true,
      "channel": "chat",
      "occurredAt": "2026-05-12T09:10:00.000Z",
      "phase": "terminating",
      "deliveryMessageId": "msg-2",
      "message": "已重新发起工具调用"
    }
  ]
}
```

### 属性

- `id` (string)，必填 — 标记编号。
- `kind` (string)，必填 — 标记类型。
- `severity` (string)，必填 — 严重级别。
- `summary` (string) — 标记摘要。
- `occurredAt` (string)，必填，format date-time — 标记发生时间。
- `anchor` ([ExecutionReliabilityAnchor](#executionreliabilityanchor可靠性事件定位对象)) — 标记对应的 Trace 定位信息。
- `actions` (array of [ExecutionRecoveryAction](#executionrecoveryaction恢复动作对象))，必填 — 该标记关联的处置动作。
- `results` (array of [ExecutionRecoveryResult](#executionrecoveryresult恢复结果对象))，必填 — 处置结果的列表。

## 端点

### 查询执行会话和线程关系

`GET /v1/projects/{projectId}/observation/session`

查询执行会话和线程关系。

#### 参数

- `projectId` (string)，路径，必填，最小 1 个字符 — 项目编号。
- `executionId` (string)，查询，必填，最小 1 个字符 — 执行编号。

#### 返回

- `200` — 查询执行会话和线程关系
  返回一个 [ExecutionSession](#executionsession执行会话对象) 对象。
- 失败时返回 [ApiError](../conventions.md#apierror错误对象)：
  - 错误响应的状态码分类见[REST API 通用约定](../conventions.md#状态码与错误分类)。

#### 示例

```sh
curl "https://<平台地址>/v1/projects/default/observation/session?executionId=exec-1"
  -H "Authorization: Bearer <项目令牌>"
```

响应：

```json
{
  "executionId": "exec-1",
  "interactions": [
    {
      "role": "user",
      "content": "检查订单路由规则"
    }
  ],
  "traceNodes": [
    {
      "spanId": "0123456789abcdef",
      "name": "agent.run"
    }
  ],
  "thread": {
    "id": "thread-1",
    "previousExecutionId": "exec-0",
    "nextExecutionId": "exec-2",
    "events": [
      {
        "type": "continue",
        "at": "2026-05-12T09:00:00.000Z"
      }
    ]
  }
}
```

### 查询执行的可靠性事件与处置时间线

`GET /v1/projects/{projectId}/observation/executions/{executionId}/reliability`

查询执行的可靠性事件与处置时间线。

#### 参数

- `projectId` (string)，路径，必填，最小 1 个字符 — 项目编号。
- `executionId` (string)，路径，必填，最小 1 个字符 — 执行编号。

#### 返回

- `200` — 查询执行的可靠性事件与处置时间线
  返回一个 [ExecutionReliability](#executionreliability执行可靠性对象) 对象。
- 失败时返回 [ApiError](../conventions.md#apierror错误对象)：
  - 错误响应的状态码分类见[REST API 通用约定](../conventions.md#状态码与错误分类)。

#### 示例

```sh
curl "https://<平台地址>/v1/projects/default/observation/executions/exec-1/reliability"
  -H "Authorization: Bearer <项目令牌>"
```

响应：

```json
{
  "executionId": "exec-1",
  "lifecycleStatus": "failed",
  "anomalyStatus": "recovered",
  "anomalyCount": 1,
  "summary": {
    "faultDetected": true,
    "mitigationTriggered": true,
    "recovered": true,
    "finalOutcome": "success"
  },
  "faults": [
    {
      "faultType": "tool-timeout",
      "severity": "high",
      "summary": "工具调用连续超时",
      "firstOccurredAt": "2026-05-12T09:00:00.000Z",
      "timeline": [
        {
          "phase": "detected",
          "eventId": "evt-1",
          "occurredAt": "2026-05-12T09:00:00.000Z",
          "actions": [
            "retry"
          ]
        }
      ]
    }
  ],
  "markers": [
    {
      "id": "marker-1",
      "kind": "recovery",
      "severity": "high",
      "summary": "已通过重试恢复",
      "occurredAt": "2026-05-12T09:10:00.000Z",
      "anchor": {
        "spanId": "0123456789abcdef",
        "messageId": "msg-1",
        "partId": "part-1",
        "callId": "call-1",
        "channel": "chat"
      },
      "actions": [
        {
          "type": "retry",
          "message": "重试工具调用"
        }
      ],
      "results": [
        {
          "action": "retry",
          "ok": true,
          "channel": "chat",
          "occurredAt": "2026-05-12T09:10:00.000Z",
          "phase": "terminating",
          "deliveryMessageId": "msg-2",
          "message": "已重新发起工具调用"
        }
      ]
    }
  ]
}
```
