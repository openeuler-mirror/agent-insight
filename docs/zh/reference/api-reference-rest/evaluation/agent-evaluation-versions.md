# Agent 评测版本

## AgentEvaluationVersion（Agent 评测版本对象）

```json
{
  "id": "agent-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
  "revision": "3",
  "digest": "sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
  "source": "baseline",
  "note": "第三个稳定版本",
  "externalVersion": "3.0.0",
  "registeredAt": "2026-05-12T09:10:00.000Z"
}
```

### 属性

- `id` (string)，必填，匹配 `^agent-[0-9a-f]{64}$` — Agent 评估版本编号。
- `revision` (string)，必填，匹配 `^[1-9][0-9]*$` — Agent 评测版本号，从 1 开始递增。
- `digest` (string)，必填，匹配 `^sha256:[0-9a-f]{64}$` — Agent 版本内容的摘要。
- `source` (enum)，必填，取值 `"baseline"`、`"declaration"` — 版本来源：`baseline` 为系统基线，`declaration` 为用户声明。
- `note` (string) — 版本说明。
- `externalVersion` (string) — Agent 外部版本号，例如 Agent 自身的版本标识。
- `registeredAt` (string)，format date-time — 登记时间。

## AgentEvaluationVersionHistory（Agent 评测版本历史对象）

```json
{
  "agent": {
    "platform": "opencode",
    "agentName": "order-agent"
  },
  "versions": [
    {
      "id": "agent-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
      "revision": "3",
      "digest": "sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
      "source": "baseline",
      "note": "第三个稳定版本",
      "externalVersion": "3.0.0",
      "registeredAt": "2026-05-12T09:10:00.000Z"
    }
  ]
}
```

### 属性

- `agent` ([AgentIdentity](#agentidentityagent-标识对象))，必填 — Agent 名称。
- `versions` (array of [AgentEvaluationVersion](#agentevaluationversionagent-评测版本对象))，必填，最小 1 项 — Agent 评测版本历史列表。

## AgentIdentity（Agent 标识对象）

```json
{
  "platform": "opencode",
  "agentName": "order-agent"
}
```

### 属性

- `platform` (string)，必填，范围 1 到 100 个字符 — 运行平台标识。
- `agentName` (string)，必填，范围 1 到 200 个字符 — Agent 名称。

## AgentEvaluationVersionDraft（Agent 评测版本草稿对象）

```json
{
  "platform": "opencode",
  "agentName": "order-agent",
  "note": "第三个稳定版本",
  "externalVersion": "3.0.0"
}
```

### 属性

- `platform` (string)，必填，范围 1 到 100 个字符 — 运行平台标识。
- `agentName` (string)，必填，范围 1 到 200 个字符 — Agent 名称。
- `note` (string)，必填，范围 1 到 2000 个字符 — 版本说明。
- `externalVersion` (string)，最大 200 个字符 — Agent 外部版本号，例如 Agent 自身的版本标识。

## 端点

### 读取 Agent 评测版本记录

`GET /v1/projects/{projectId}/evaluation/agent-versions`

按项目、登录身份和 Agent 查询。未登记时返回初始版本。

#### 参数

- `projectId` (string)，路径，必填，匹配 `^[A-Za-z0-9_-]+$` — 项目编号。
- `platform` (string)，查询，必填，范围 1 到 100 个字符 — 运行平台标识，例如 `opencode`。
- `agentName` (string)，查询，必填，范围 1 到 200 个字符 — Agent 名称。

#### 返回

- `200` — 从新到旧排列的版本记录。
  返回一个 [AgentEvaluationVersionHistory](#agentevaluationversionhistoryagent-评测版本历史对象) 对象。
- 失败时返回 [ApiError](../conventions.md#apierror错误对象)：
  - `400` — Agent 标识有误。
  - `401` — 需要登录。
  - `403` — 没有项目访问权限。

#### 示例

```sh
curl "https://<平台地址>/v1/projects/default/evaluation/agent-versions?platform=opencode&agentName=order-agent"
  -H "Authorization: Bearer <项目令牌>"
```

响应：

```json
{
  "agent": {
    "platform": "opencode",
    "agentName": "order-agent"
  },
  "versions": [
    {
      "id": "agent-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
      "revision": "3",
      "digest": "sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
      "source": "baseline",
      "note": "第三个稳定版本",
      "externalVersion": "3.0.0",
      "registeredAt": "2026-05-12T09:10:00.000Z"
    }
  ]
}
```

### 登记外部 Agent 的新评测版本

`POST /v1/projects/{projectId}/evaluation/agent-versions`

递增登记版本号，仅保存版本记录。同一项目、登录身份和 Agent 下，使用相同操作键和内容重试会返回原版本记录。

#### 参数

- `projectId` (string)，路径，必填，匹配 `^[A-Za-z0-9_-]+$` — 项目编号。
- `Idempotency-Key` (string)，请求头，必填，范围 8 到 128 个字符 — 不含空白和逗号的 ASCII 字符。
- 请求体（JSON，必填）：[AgentEvaluationVersionDraft](#agentevaluationversiondraftagent-评测版本草稿对象)，属性见上文。

#### 返回

- `201` — 新登记或幂等重试得到的版本记录。
  返回一个 [AgentEvaluationVersion](#agentevaluationversionagent-评测版本对象) 对象。
- 失败时返回 [ApiError](../conventions.md#apierror错误对象)：
  - `400` — 请求字段或幂等键有误。
  - `401` — 需要登录。
  - `403` — 没有项目访问权限。
  - `409` — 相同操作键已登记不同的内容。
  - `413` — 请求体超过允许的大小。
  - `415` — 需要未压缩的 JSON 请求体。

#### 示例

```sh
curl -X POST "https://<平台地址>/v1/projects/default/evaluation/agent-versions"
  -H "Authorization: Bearer <项目令牌>"
  -H "Content-Type: application/json"
  -H "Idempotency-Key: idem-key-1"
  -d '{
    "platform": "opencode",
    "agentName": "order-agent",
    "note": "第三个稳定版本",
    "externalVersion": "3.0.0"
  }'
```

响应：

```json
{
  "id": "agent-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
  "revision": "3",
  "digest": "sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
  "source": "baseline",
  "note": "第三个稳定版本",
  "externalVersion": "3.0.0",
  "registeredAt": "2026-05-12T09:10:00.000Z"
}
```
