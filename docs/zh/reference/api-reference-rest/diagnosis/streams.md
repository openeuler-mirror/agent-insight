# 诊断对话

对已有执行发起诊断对话，以 Server-Sent Events 返回增量回复。首次发送时按执行创建会话；对已有会话继续对话时，同时核验 `sessionId` 与 `executionId`。

## DiagnosisQuestion（诊断提问对象）

```json
{
  "executionId": "execution-1",
  "sessionId": "diag-session-1",
  "message": "第 3 步为什么超时？",
  "spanIds": [
    "4bf92f3577b34da6"
  ]
}
```

### 属性

- `executionId` (string)，必填，范围 1 到 256 个字符 — 被诊断的执行，1 到 256 个字符。
- `sessionId` (string)，范围 1 到 256 个字符 — 已有会话的编号。省略时按执行创建新会话。
- `message` (string)，必填，范围 1 到 20000 个字符 — 用户问题，1 到 20000 个字符。
- `spanIds` (array of string)，最大 100 项 — 服务验证所有 Span 属于此次执行的 Trace。

## DiagnosisDelta（增量回复事件）

```json
{
  "delta": "发现工具调用超时。"
}
```

### 属性

- `delta` (string)，必填 — 一段增量回复文本。

## DiagnosisDone（结束事件）

```json
{
  "sessionId": "diag-session-1"
}
```

### 属性

- `sessionId` (string)，必填，范围 1 到 256 个字符 — 本轮对话的平台会话编号，继续对话时作为 `sessionId` 回传。
- `output` (string) — 本轮的完整回复，可选。

## 端点

### 发起诊断对话

`POST /v1/projects/{projectId}/diagnosis/streams`

服务读取已授权的执行证据与诊断历史。首次发送时按执行创建会话，对已有会话继续追问时按 sessionId 和 executionId 同时核验。只有落库后才发送 done。幂等键绑定项目、执行、会话、消息和引用；相同请求重放已受理的结果，参数改变返回冲突。

联调模式：DIAGNOSIS_WORKSPACE_MOCK=1；示例诊断会话。

#### 参数

- `projectId` (string)，路径，必填，范围 1 到 256 个字符 — 项目编号。
- `Idempotency-Key` (string)，请求头，必填，范围 1 到 256 个字符 — 幂等键，1 到 256 个字符。
- 请求体（JSON，必填）：[DiagnosisQuestion](#diagnosisquestion诊断提问对象)，属性见上文。

#### 返回

- `200` — SSE。text 携带 delta。done 携带平台 sessionId 和可选完整 output。error 携带标准错误体，服务错误码和定位编号用于日志联查。
  - `Content-Type: text/event-stream`
  - `text` 事件：[DiagnosisDelta](#diagnosisdelta增量回复事件)
  - `done` 事件：[DiagnosisDone](#diagnosisdone结束事件)
  - `error` 事件：[ApiError](../conventions.md#apierror错误对象)
- 失败时返回 [ApiError](../conventions.md#apierror错误对象)：
  - 错误码见[错误码总表](error-codes.md)。

#### 示例

```sh
curl -N -X POST "https://<平台地址>/v1/projects/default/diagnosis/streams"
  -H "Authorization: Bearer <项目令牌>"
  -H "Content-Type: application/json"
  -H "Idempotency-Key: 405d3fa6-4c06-2fc1-c55a-4cad8a7fdcc5"
  -d '{
    "executionId": "execution-1",
    "message": "第 3 步为什么超时？"
  }'
```

响应（Server-Sent Events）：

```text
event: text
data: {"delta":"发现工具调用超时。"}

event: done
data: {"sessionId":"diag-session-1"}
```
