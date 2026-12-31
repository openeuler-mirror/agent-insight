# Agent 总览

## AgentPage（Agent 分页对象）

```json
{
  "items": [
    {
      "id": "agent-1",
      "name": "order-agent",
      "platform": "opencode",
      "description": "负责订单路由的主 Agent",
      "agentType": "main",
      "agentOwnership": "user",
      "traceCount": 128,
      "todayCalls": 12,
      "lastExecutedAt": "2026-05-12T09:10:00.000Z"
    }
  ],
  "nextCursor": "eyJvZmZzZXQiOjEwMH0="
}
```

### 属性

- `items` (array of [AgentSummary](#agentsummaryagent-摘要对象))，必填 — 当前页的 Agent 摘要列表。
- `nextCursor` (string) — 下一页游标；末页省略。

## AgentSummary（Agent 摘要对象）

```json
{
  "id": "agent-1",
  "name": "order-agent",
  "platform": "opencode",
  "description": "负责订单路由的主 Agent",
  "agentType": "main",
  "agentOwnership": "user",
  "traceCount": 128,
  "todayCalls": 12,
  "lastExecutedAt": "2026-05-12T09:10:00.000Z"
}
```

### 属性

- `id` (string)，必填 — Agent 编号。
- `name` (string)，必填 — Agent 名称。
- `platform` (string)，必填 — 运行平台标识，例如 `opencode`。
- `description` (string) — Agent 描述；没有时省略。
- `agentType` (enum)，必填，取值 `"main"`、`"subagent"` — Agent 类型：`main` 为主 Agent，`subagent` 为子 Agent。
- `agentOwnership` (enum)，必填，取值 `"system"`、`"user"` — Agent 归属：`system` 为系统 Agent，受保护且不可删除，`user` 为用户 Agent。
- `traceCount` (integer)，最小 0 — 项目内与该 Agent 关联的 Trace 数量。
- `todayCalls` (integer)，必填，最小 0 — 项目时区自然日内的调用数
- `lastExecutedAt` (string)，必填，format date-time，可为 null — 从未执行时为 null

## AgentDeletionResult（Agent 删除结果对象）

```json
{
  "deletedTraces": 32
}
```

### 属性

- `deletedTraces` (integer)，必填，最小 0 — 随 Agent 一并删除的 Trace 数量。

## 端点

### 查询 Agent 总览

`GET /v1/projects/{projectId}/observation/agents`

根据已验证身份查询项目内可见的 Agent。按所选顺序和 Agent 编号稳定排序。游标只用于生成它时的筛选和排序组合。

#### 参数

- `projectId` (string)，路径，必填，匹配 `^[A-Za-z0-9_-]{1,128}$` — 项目编号。
- `platform` (string)，查询，最大 128 个字符 — 按 Agent 运行平台筛选，例如 `opencode`。
- `agentType` (enum)，查询，取值 `"main"`、`"subagent"` — 按 Agent 类型筛选：`main` 为主 Agent，`subagent` 为子 Agent。
- `agentOwnership` (enum)，查询，取值 `"system"`、`"user"` — 按 Agent 归属筛选：`system` 为系统 Agent，`user` 为用户 Agent。
- `from` (string)，查询，format date-time — 最近执行时间下界（含）
- `to` (string)，查询，format date-time — 最近执行时间上界（不含）。与 from 同时出现时必须晚于 from。
- `sort` (enum)，查询，取值 `"lastExecutedDesc"`、`"lastExecutedAsc"`、`"platformAsc"`、`"nameAsc"`，默认 `"lastExecutedDesc"` — 排序方式：`lastExecutedDesc`、`lastExecutedAsc` 按最近执行时间降序、升序，`platformAsc` 按平台升序，`nameAsc` 按名称升序。
- `cursor` (string)，查询，最大 4096 个字符 — 上一页返回的游标；须与生成该游标时的筛选和排序参数相同。

#### 返回

- `200` — 成功
  返回一个 [AgentPage](#agentpageagent-分页对象) 对象。
- 失败时返回 [ApiError](../conventions.md#apierror错误对象)：
  - `400` — 请求参数有误
  - `401` — 凭据无效
  - `403` — 权限不足
  - `503` — 观测服务暂不可用

#### 示例

```sh
curl "https://<平台地址>/v1/projects/default/observation/agents?platform=opencode&agentType=main&agentOwnership=user&from=2026-05-12T08%3A30%3A00.000Z&to=2026-05-12T09%3A10%3A00.000Z&sort=lastExecutedDesc&cursor=eyJvZmZzZXQiOjEwMH0%3D"
  -H "Authorization: Bearer <项目令牌>"
```

响应：

```json
{
  "items": [
    {
      "id": "agent-1",
      "name": "order-agent",
      "platform": "opencode",
      "description": "负责订单路由的主 Agent",
      "agentType": "main",
      "agentOwnership": "user",
      "traceCount": 128,
      "todayCalls": 12,
      "lastExecutedAt": "2026-05-12T09:10:00.000Z"
    },
    {
      "id": "agent-2",
      "name": "inventory-agent",
      "platform": "opencode",
      "description": "库存查询子 Agent",
      "agentType": "subagent",
      "agentOwnership": "user",
      "traceCount": 32,
      "todayCalls": 3,
      "lastExecutedAt": "2026-05-12T09:10:00.000Z"
    }
  ],
  "nextCursor": "eyJvZmZzZXQiOjEwMH0="
}
```

### 删除用户 Agent 及其关联 Trace

`DELETE /v1/projects/{projectId}/observation/agents/{id}`

只允许有删除权限的调用者删除项目内的用户 Agent 和关联 Trace。系统 Agent 受保护。成功表示关联数据清理已完成。

联调模式：OBSERVATION_BROWSER_MOCK=1；基于示例执行和已有 Trace 汇总；删除仅作用于示例执行。

#### 参数

- `projectId` (string)，路径，必填，匹配 `^[A-Za-z0-9_-]{1,128}$` — 项目编号。
- `id` (string)，路径，必填，范围 1 到 256 个字符 — Agent 编号。

#### 返回

- `200` — 成功
  返回一个 [AgentDeletionResult](#agentdeletionresultagent-删除结果对象) 对象。
- 失败时返回 [ApiError](../conventions.md#apierror错误对象)：
  - `400` — 请求参数有误
  - `401` — 凭据无效
  - `403` — 权限不足
  - `404` — 资源不可见或不存在
  - `409` — 状态冲突
  - `503` — 观测服务暂不可用

#### 示例

```sh
curl -X DELETE "https://<平台地址>/v1/projects/default/observation/agents/agent-2"
  -H "Authorization: Bearer <项目令牌>"
```

响应：

```json
{
  "deletedTraces": 32
}
```
