# 设备命令与消息

## CommandEnvelope（命令消息信封对象）

```json
{
  "messageId": "msg-1",
  "type": "evaluation.execute",
  "version": 5,
  "correlationId": "corr-1",
  "payload": {
    "runId": "run-1"
  },
  "sequence": 1
}
```

### 属性

- `messageId` (string)，必填，最小 1 个字符 — 消息编号，设备按该编号去重和确认。
- `type` (string)，必填，最小 1 个字符 — 命令类型，例如 `evaluation.execute`。
- `version` (integer)，必填，最小 1 — 命令结构版本号。
- `correlationId` (string)，必填，最小 1 个字符 — 关联编号，用于关联请求与响应。
- `payload` (object)，必填 — 命令内容，结构由 `type` 决定。
- `sequence` (integer)，最小 0 — 命令在设备上的序列号。

## Delivery（消息投递状态对象）

```json
{
  "messageId": "msg-1",
  "state": "processed"
}
```

### 属性

- `messageId` (`Identifier`)，必填
- `state` (enum)，必填，取值 `"queued"`、`"received"`、`"processed"`、`"failed"` — 投递状态：`queued` 已登记待投递，`received` 设备已接收，`processed` 设备已处理，`failed` 处理失败。
- `error` ([ApiError](../conventions.md#apierror错误对象))

## Artifact（产物对象）

```json
{
  "projectId": "default",
  "id": "artifact-1",
  "revision": "2",
  "digest": "sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
  "sizeBytes": 2048
}
```

### 属性

- `projectId` (string)，必填 — 产物所属的项目编号。
- `id` (string)，必填 — 产物编号。
- `revision` (string)，必填 — 产物版本号。
- `digest` (`Digest`)，必填
- `sizeBytes` (integer)，必填，最小 0 — 产物的字节大小。

## Command（设备命令对象）

```json
{
  "messageId": "msg-1",
  "type": "evaluation.execute",
  "version": "5",
  "correlationId": "corr-1",
  "payload": {
    "projectId": "default",
    "id": "artifact-1",
    "revision": "2",
    "digest": "sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
    "sizeBytes": 2048
  },
  "attempt": 1,
  "input": {
    "executionMode": "harbor",
    "parallelCases": true,
    "runId": "run-1",
    "caseId": "case-1",
    "prompt": "为订单 SO-1024 选择发货仓库。",
    "timeoutMs": 120000,
    "model": "gpt-4o-mini",
    "traceId": "4bf92f3577b34da6a3ce929d0e0e4736",
    "spanId": "00f067aa0ba902b7"
  }
}
```

### 属性

- `messageId` (`Identifier`)，必填
- `type` (enum)，必填，取值 `"evaluation.execute"` — 命令类型，固定为 `evaluation.execute`。
- `version` (enum)，必填，取值 `"5"` — 命令结构版本号，固定为 `5`。
- `correlationId` (string)，必填 — 关联编号，用于关联请求与响应。
- `payload` ([Artifact](#artifact产物对象))，必填
- `attempt` (`Attempt`)，必填
- `input` ([ExecutionInput](#executioninput执行输入对象))，必填

## ExecutionInput（执行输入对象）

```json
{
  "executionMode": "harbor",
  "parallelCases": true,
  "runId": "run-1",
  "caseId": "case-1",
  "prompt": "为订单 SO-1024 选择发货仓库。",
  "timeoutMs": 120000,
  "model": "gpt-4o-mini",
  "traceId": "4bf92f3577b34da6a3ce929d0e0e4736",
  "spanId": "00f067aa0ba902b7"
}
```

### 属性

- `executionMode` (enum)，必填，取值 `"harbor"` — 执行模式，固定为 `harbor`。
- `parallelCases` (enum)，取值 `true` — 是否并行执行用例，固定为 `true`。
- `conversation` (object) — 仅 OpenCode 可用，不能同时下发 skillExecution。首轮输入等于 prompt。
  - `version` (enum)，必填，取值 `1` — 多轮对话结构版本号，固定为 `1`。
  - `turns` (array of object)，必填，范围 2 到 20 项 — 对话轮次列表，至少两轮。
    - 每一项：
      - `id` (string)，必填 — 轮次编号。
      - `input` (string)，必填 — 该轮的用户输入。
- `skillExecution` (object) — 仅支持声明相应能力的 OpenCode、xiaoO 和 Jiuwen。仅声明 parallelSkillCases 的设备可并发执行。禁止多轮。对照组的 skill 为 null。
  - `skill` (object)，必填，可为 null — 要执行的 Skill；不执行 Skill 时为 `null`。
    - `name` (string)，必填 — Skill 名称。
    - `version` (integer)，必填 — Skill 版本号。
    - `files` (object，值为 string)，必填 — Skill 文件内容，键为文件相对路径。
- `runId` (string)，必填 — 执行运行编号。
- `caseId` (string)，必填 — 用例编号。
- `prompt` (string)，必填 — 用例的输入提示词。
- `timeoutMs` (integer)，必填，最小 1 — 执行超时时间，单位为毫秒。
- `model` (string)，最大 256 个字符 — 执行使用的模型；省略时使用设备配置的模型。
- `runtime` (object 或 object 或 object) — 固定设备和通用 OpenCode 入口可省略，由设备选择配置的 Agent，缺省为 build。
- `traceId` (string)，必填，匹配 `^[0-9a-f]{32}$` — Trace 编号。
- `spanId` (string)，必填，匹配 `^[0-9a-f]{16}$` — Span 编号。

## ExecutionResult（执行结果对象）

```json
{
  "messageId": "msg-1",
  "attempt": 1,
  "outcome": "processed",
  "sourceTrial": {
    "result": {
      "answer": "华东仓"
    },
    "manifest": [
      {
        "path": "answer.txt",
        "sha256": "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"
      }
    ],
    "answerSha256": "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"
  },
  "trace": {
    "resourceSpans": [
      {
        "resource": {
          "attributes": []
        },
        "scopeSpans": []
      }
    ]
  }
}
```

### 属性

- `outcome` 为 `"processed"`：
  - `messageId` (`Identifier`)，必填
  - `attempt` (`Attempt`)，必填
  - `outcome` (enum)，必填，取值 `"processed"` — 处理结果，固定为 `processed`。
  - `sourceTrial` ([SourceTrial](#sourcetrial评测来源记录对象))，必填
  - `trace` (object)，必填 — 按 OpenTelemetry 格式回传的 Trace 数据。
    - `resourceSpans` (array of object)，必填，最小 1 项 — Trace 中的资源 Span 列表，至少一项。
- 或 `outcome` 为 `"processed"`：
  - `messageId` (`Identifier`)，必填
  - `attempt` (`Attempt`)，必填
  - `outcome` (enum)，必填，取值 `"processed"` — 处理结果，固定为 `processed`。
  - `sourceTrial` ([SourceTrial](#sourcetrial评测来源记录对象))，必填
  - `nativeTrace` (object)，必填 — JiuwenSwarm 企业版必须提供 requestId。平台核对回答摘要与原生会话。
    - `sessionId` (`Identifier`)，必填
    - `requestId` (`Identifier`)
    - `skillEvidence` (object)，可为 null — Jiuwen 指定版本评测在验证本会话 read_file 的完整 SKILL.md 内容后上报。对照组为 null，普通实验省略。
      - `name` (string)，必填，匹配 `^[a-zA-Z0-9][a-zA-Z0-9_-]{0,199}$` — 实际读取的 Skill 名称。
      - `version` (integer)，必填，范围 0 到 2147483647 — 实际读取的 Skill 版本号。
      - `contentSha256` (string)，必填，匹配 `^[a-f0-9]{64}$` — 实际读取的 Skill 文件内容摘要。
    - `text` (string)，必填 — Agent 的回答文本。
- 或 `outcome` 为 `"failed"`：
  - `messageId` (`Identifier`)，必填
  - `attempt` (`Attempt`)，必填
  - `outcome` (enum)，必填，取值 `"failed"` — 处理结果，固定为 `failed`。
  - `error` ([ApiError](../conventions.md#apierror错误对象))，必填

## SourceTrial（评测来源记录对象）

设备源 Trial 的可移植记录，最大 64 KiB。

```json
{
  "result": {
    "answer": "华东仓"
  },
  "manifest": [
    {
      "path": "answer.txt",
      "sha256": "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"
    }
  ],
  "answerSha256": "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"
}
```

### 属性

- `result` (object)，必填 — 用例执行结果。
- `manifest` (array of object)，必填 — 产物清单。
- `answerSha256` (string)，必填，匹配 `^[0-9a-f]{64}$` — 回答文本的 SHA-256 摘要。

## 端点

### 登记投递给指定设备的命令

`POST /v1/projects/{projectId}/clients/{clientId}/commands`

调用者须拥有该设备与命令类型的下发权限。相同幂等键与内容返回同一命令。投递代次由服务维护。

#### 参数

- `projectId` (string)，路径，必填，最小 1 个字符 — 项目编号。
- `clientId` (string)，路径，必填，最小 1 个字符 — 设备（客户端）编号。
- `Idempotency-Key` (string)，请求头，必填，最小 1 个字符 — 幂等键。相同请求重复提交时使用相同的值。
- 请求体（JSON，必填）：[CommandEnvelope](#commandenvelope命令消息信封对象)，属性见上文。

#### 返回

- `202` — 登记投递给指定设备的命令
  返回一个对象，字段如下：
    - `id` (string)，必填，最小 1 个字符 — 登记后的命令编号，查询状态时作为 `messageId` 使用。
- 失败时返回 [ApiError](../conventions.md#apierror错误对象)：
  - 错误响应的状态码分类见[REST API 通用约定](../conventions.md#状态码与错误分类)。

#### 示例

```sh
curl -X POST "https://<平台地址>/v1/projects/default/clients/client-7f3a/commands"
  -H "Authorization: Bearer <项目令牌>"
  -H "Content-Type: application/json"
  -H "Idempotency-Key: 6d47f092-25e2-d9b8-1cd0-e6b48e9c24f5"
  -d '{
    "messageId": "msg-1",
    "type": "evaluation.execute",
    "version": 5,
    "correlationId": "corr-1",
    "payload": {
      "runId": "run-1"
    },
    "sequence": 1
  }'
```

响应：

```json
{
  "id": "msg-1"
}
```

### 建立设备命令 WebSocket

`GET /v1/projects/{projectId}/clients/{clientId}/commands`

常驻客户端使用设备 Bearer 升级到 WebSocket。

#### 参数

- `projectId` (`Identifier`)，路径，必填 — 项目编号。
- `clientId` (`Identifier`)，路径，必填 — 设备（客户端）编号。

#### 返回

- `101` — WebSocket 握手完成，后续消息遵循 x-websocket 定义。
- 失败时返回 [ApiError](../conventions.md#apierror错误对象)：
  - 错误响应的状态码分类见[REST API 通用约定](../conventions.md#状态码与错误分类)。

### 查询设备消息状态

`GET /v1/projects/{projectId}/clients/{clientId}/messages/{messageId}`

查询登记给指定设备的某条消息的投递状态。

#### 参数

- `projectId` (string)，路径，必填，最小 1 个字符 — 项目编号。
- `clientId` (string)，路径，必填，最小 1 个字符 — 设备（客户端）编号。
- `messageId` (string)，路径，必填，最小 1 个字符 — 消息编号，取值为登记命令时返回的 `id`。

#### 返回

- `200` — 查询设备消息状态
  返回一个 [Delivery](#delivery消息投递状态对象) 对象。
- 失败时返回 [ApiError](../conventions.md#apierror错误对象)：
  - 错误响应的状态码分类见[REST API 通用约定](../conventions.md#状态码与错误分类)。

#### 示例

```sh
curl "https://<平台地址>/v1/projects/default/clients/client-7f3a/messages/msg-1"
  -H "Authorization: Bearer <项目令牌>"
```

响应：

```json
{
  "messageId": "msg-1",
  "state": "processed"
}
```
