# 版本分析

## VersionCompare（版本对比结果对象）

```json
{
  "versions": [],
  "questions": [
    {
      "key": "task-completion",
      "label": "订单路由",
      "traceCount": 0,
      "versionCount": 0,
      "taskCompletionScoreAvg": 0
    }
  ],
  "summary": {
    "traceCount": 0,
    "taskCompletionScoreAvg": 0,
    "taskCompletionScoreCoverage": 0,
    "runSuccessRate": 0,
    "avgTokens": 0,
    "p95LatencySec": 0,
    "avgCost": 0,
    "versionTagCount": 0
  }
}
```

### 属性

- `versions` (array of object)，必填 — 参与对比的版本列表。
  - 每一项：
    - `traceCount` (integer)，必填，最小 0 — Trace 数量。
    - `taskCompletionScoreAvg` (number)，必填，范围 0 到 100，可为 null — 任务完成度平均分，范围 0 至 100；没有样本时为 `null`。
    - `taskCompletionScoreCoverage` (number)，必填，范围 0 到 1 — 任务完成度的评分覆盖率，范围 0 至 1。
    - `runSuccessRate` (number)，必填，范围 0 到 1，可为 null — 执行成功率，范围 0 至 1；没有样本时为 `null`。
    - `avgTokens` (number)，必填，最小 0，可为 null — 平均 Token 消耗；没有记录时为 `null`。
    - `p95LatencySec` (number)，必填，最小 0，可为 null — 执行耗时的第 95 百分位，单位为秒；没有记录时为 `null`。
    - `avgCost` (number)，必填，最小 0，可为 null — 平均模型成本，单位为美元。
    - `tag` (`VersionTag`)，必填
      - `id` (string)，必填 — 编号。
      - `name` (string)，必填 — 名称。
      - `description` (string)，可为 null — 说明。
- `questions` (array of object)，必填 — 按问题聚合的版本对比列表。
  - 每一项：
    - `key` (string)，必填 — 标识键。
    - `label` (string)，必填 — 显示名称。
    - `traceCount` (integer)，必填，最小 0 — Trace 数量。
    - `versionCount` (integer)，必填，最小 0 — 涉及的版本数量。
    - `taskCompletionScoreAvg` (number)，必填，范围 0 到 100，可为 null — 任务完成度平均分，范围 0 至 100；没有样本时为 `null`。
- `summary` (object)，必填 — 对比摘要。
  - `traceCount` (integer)，必填，最小 0 — Trace 数量。
  - `taskCompletionScoreAvg` (number)，必填，范围 0 到 100，可为 null — 任务完成度平均分，范围 0 至 100；没有样本时为 `null`。
  - `taskCompletionScoreCoverage` (number)，必填，范围 0 到 1 — 任务完成度的评分覆盖率，范围 0 至 1。
  - `runSuccessRate` (number)，必填，范围 0 到 1，可为 null — 执行成功率，范围 0 至 1；没有样本时为 `null`。
  - `avgTokens` (number)，必填，最小 0，可为 null — 平均 Token 消耗；没有记录时为 `null`。
  - `p95LatencySec` (number)，必填，最小 0，可为 null — 执行耗时的第 95 百分位，单位为秒；没有记录时为 `null`。
  - `avgCost` (number)，必填，最小 0，可为 null — 平均模型成本，单位为美元。
  - `versionTagCount` (integer)，必填，最小 0 — 版本标签数量。

## VersionTraces（版本 Trace 列表对象）

```json
{
  "tag": {
    "id": "1",
    "name": "订单路由评测",
    "description": "检查订单路由 Skill 在工具超时时的恢复能力。"
  },
  "traces": [
    {
      "id": "1",
      "traceId": "a1b2c3d4e5f60718293a4b5c6d7e8f90",
      "query": "检查订单路由规则",
      "timestamp": "2026-05-12T09:00:00.000Z",
      "traceStatus": "running",
      "taskCompletionScore": 0,
      "tokens": 0,
      "latencySec": 0,
      "cost": 0,
      "finalResult": "订单 ord-1001 路由至华东仓"
    }
  ],
  "total": 1
}
```

### 属性

- `tag` (`VersionTag`)，必填
  - `id` (string)，必填 — 编号。
  - `name` (string)，必填 — 名称。
  - `description` (string)，可为 null — 说明。
- `traces` (array of `VersionTrace`)，必填 — Trace 列表。
  - 每一项：
    - `id` (string)，必填 — 编号。
    - `traceId` (string) — 可以打开的观测 Trace 标识
    - `query` (string)，必填，可为 null — 查询文本。
    - `timestamp` (string)，必填，format date-time — 执行开始时间。
    - `traceStatus` (enum)，必填，取值 `"running"`、`"success"`
    - `taskCompletionScore` (number)，必填，范围 0 到 100，可为 null — 任务完成度得分，范围 0 至 100；没有评分时为 `null`。
    - `tokens` (number)，必填，最小 0，可为 null — 消耗的 Token 总量；没有记录时为 `null`。
    - `latencySec` (number)，必填，最小 0，可为 null — 执行耗时，单位为秒；没有记录时为 `null`。
    - `cost` (number)，必填，最小 0，可为 null — 模型成本，单位为美元。
    - `finalResult` (string)，必填，可为 null — 最终输出；没有记录时为 `null`。
- `total` (integer)，必填，最小 0 — Trace 总数。

## 端点

### 比较 Trace 版本标签

`GET /v1/projects/{projectId}/observation/version-analysis/compare`

在项目授权范围内按指标聚合同组 Trace，空指标返回 null。

#### 参数

- `scope` (enum)，查询，取值 `"main"`、`"subagent"`，默认 `"main"` — 主 Agent 与子 Agent 分开统计。
- `projectId` (string)，路径，必填，匹配 `^[A-Za-z0-9_-]{1,128}$` — 项目编号。
- `agent` (string)，查询，范围 1 到 256 个字符 — Agent 名称。
- `framework` (string)，查询，范围 1 到 256 个字符 — 框架或平台标识，例如 `opencode`。
- `from` (string)，查询，format date-time — 时间下界（含）
- `to` (string)，查询，format date-time — 时间上界（不含）
- `questionKey` (string)，查询，最小 1 个字符 — 比较列表返回的任务输入标识

#### 返回

- `200` — 成功
  返回一个 [VersionCompare](#versioncompare版本对比结果对象) 对象。
- 失败时返回 [ApiError](../conventions.md#apierror错误对象)：
  - `400` — 请求参数有误
  - `401` — 凭据无效
  - `403` — 权限不足
  - `503` — 分析服务暂不可用

#### 示例

```sh
curl "https://<平台地址>/v1/projects/default/observation/version-analysis/compare?scope=main&agent=order-agent&framework=opencode&from=2026-05-12T08%3A30%3A00.000Z&to=2026-05-12T09%3A10%3A00.000Z&questionKey=q-1"
  -H "Authorization: Bearer <项目令牌>"
```

响应：

```json
{
  "versions": [],
  "questions": [
    {
      "key": "task-completion",
      "label": "订单路由",
      "traceCount": 0,
      "versionCount": 0,
      "taskCompletionScoreAvg": 0
    }
  ],
  "summary": {
    "traceCount": 0,
    "taskCompletionScoreAvg": 0,
    "taskCompletionScoreCoverage": 0,
    "runSuccessRate": 0,
    "avgTokens": 0,
    "p95LatencySec": 0,
    "avgCost": 0,
    "versionTagCount": 0
  }
}
```

### 查询版本下的 Trace 明细

`GET /v1/projects/{projectId}/observation/version-analysis/tags/{tagId}/traces`

沿用参与比较的同一组过滤条件。

#### 参数

- `scope` (enum)，查询，取值 `"main"`、`"subagent"`，默认 `"main"` — 主 Agent 与子 Agent 分开统计。
- `projectId` (string)，路径，必填，匹配 `^[A-Za-z0-9_-]{1,128}$` — 项目编号。
- `tagId` (string)，路径，必填，范围 1 到 256 个字符 — 版本标签编号。
- `agent` (string)，查询，范围 1 到 256 个字符 — Agent 名称。
- `framework` (string)，查询，范围 1 到 256 个字符 — 框架或平台标识，例如 `opencode`。
- `from` (string)，查询，format date-time — 时间下界（含）
- `to` (string)，查询，format date-time — 时间上界（不含）
- `questionKey` (string)，查询，最小 1 个字符 — 比较列表返回的任务输入标识
- `limit` (integer)，查询，范围 1 到 100，默认 `100` — 返回的最大条数。

#### 返回

- `200` — 成功
  返回一个 [VersionTraces](#versiontraces版本-trace-列表对象) 对象。
- 失败时返回 [ApiError](../conventions.md#apierror错误对象)：
  - `400` — 请求参数有误
  - `401` — 凭据无效
  - `403` — 权限不足
  - `404` — 资源不可见或不存在
  - `503` — 分析服务暂不可用

#### 示例

```sh
curl "https://<平台地址>/v1/projects/default/observation/version-analysis/tags/tag-1/traces?scope=main&agent=order-agent&framework=opencode&from=2026-05-12T08%3A30%3A00.000Z&to=2026-05-12T09%3A10%3A00.000Z&questionKey=q-1&limit=100"
  -H "Authorization: Bearer <项目令牌>"
```

响应：

```json
{
  "tag": {
    "id": "1",
    "name": "订单路由评测",
    "description": "检查订单路由 Skill 在工具超时时的恢复能力。"
  },
  "traces": [
    {
      "id": "1",
      "traceId": "a1b2c3d4e5f60718293a4b5c6d7e8f90",
      "query": "检查订单路由规则",
      "timestamp": "2026-05-12T09:00:00.000Z",
      "traceStatus": "running",
      "taskCompletionScore": 0,
      "tokens": 0,
      "latencySec": 0,
      "cost": 0,
      "finalResult": "订单 ord-1001 路由至华东仓"
    }
  ],
  "total": 1
}
```
