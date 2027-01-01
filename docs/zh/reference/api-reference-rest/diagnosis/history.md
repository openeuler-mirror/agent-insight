# 调试记录

把一次调试的输入和结果保存为记录，之后可以按条件列出或删除。记录字段在保存时的请求体基础上增加 `id` 和 `createdAt`。

## DebugHistoryEntry（调试记录对象）

```json
{
  "skillName": "order-lookup",
  "versionA": 2,
  "versionB": 3,
  "query": "帮我查一下订单 A-1024 的状态",
  "results": [
    {
      "jobId": "job-57",
      "side": "a",
      "output": "订单 A-1024 已发货。",
      "timeCost": "3.9s",
      "tokenUsage": 1710
    },
    {
      "jobId": "job-58",
      "side": "b",
      "output": "订单 A-1024 已发货，预计明天送达。",
      "timeCost": "4.2s",
      "tokenUsage": 1830
    }
  ],
  "id": "history-12",
  "createdAt": "2026-12-29T08:00:00.000Z"
}
```

### 属性

- `skillName` (string)，最小 1 个字符 — 调试的 Skill。
- `versionA` (integer)，必填，最小 0，可为 null — 对比的两个 Skill 版本。只调试一个版本时另一侧为 `null`。
- `versionB` (integer)，必填，最小 0，可为 null — 对比的两个 Skill 版本。只调试一个版本时另一侧为 `null`。
- `query` (string)，必填，范围 1 到 20000 个字符 — 调试请求，1 到 20000 个字符。
- `temperature` (number)，范围 0 到 2 — 使用的温度，0 到 2。
- `results` (array of object)，必填，范围 1 到 2 项 — 每一侧的结果，1 到 2 项。
  - 每一项：
    - `jobId` (string)，必填，最小 1 个字符 — 调试任务编号。
    - `side` (enum)，必填，取值 `"a"`、`"b"` — `a` 或 `b`。
    - `output` (string)，必填 — 模型输出。
    - `timeCost` (string) — 耗时。
    - `tokenUsage` (integer)，最小 0 — 消耗的 Token 数。
    - `sessionId` (string)，最小 1 个字符 — 任务产生的会话、执行和 Trace。
    - `executionId` (string)，最小 1 个字符 — 任务产生的会话、执行和 Trace。
    - `traceId` (string)，最小 1 个字符 — 任务产生的会话、执行和 Trace。
- `id` (string)，必填，最小 1 个字符 — 记录编号。
- `createdAt` (string)，必填，format date-time — 保存时间。

## 端点

### 列出调试记录

`GET /v1/projects/{projectId}/diagnosis/history`

分页读取当前操作者保存的调试输入和版本对比输出，按创建时间倒序返回。可通过 page 与 cursor 逐页读取。

#### 参数

- `projectId` (string)，路径，必填，最小 1 个字符 — 项目编号。
- `skillName` (string)，查询，最小 1 个字符 — 只返回该 Skill 的记录。
- `cursor` (string)，查询，最小 1 个字符 — 上一次响应返回的 `nextCursor`。

#### 返回

- `200` — 读取已保存的调试记录
  返回一个对象，字段如下：
    - `items` (array of [DebugHistoryEntry](#debughistoryentry调试记录对象))，必填 — 当前页的记录。
    - `nextCursor` (string)，最小 1 个字符 — 下一页的游标。
- 失败时返回 [ApiError](../conventions.md#apierror错误对象)：
  - 错误码见[错误码总表](error-codes.md)。

#### 示例

```sh
curl "https://<平台地址>/v1/projects/default/diagnosis/history?skillName=order-lookup"
  -H "Authorization: Bearer <项目令牌>"
```

响应：

```json
{
  "items": [
    {
      "id": "history-12",
      "createdAt": "2026-12-29T08:30:00.000Z",
      "skillName": "order-lookup",
      "versionA": 2,
      "versionB": 3,
      "query": "帮我查一下订单 A-1024 的状态",
      "results": [
        {
          "jobId": "job-57",
          "side": "a",
          "output": "订单 A-1024 已发货。",
          "timeCost": "3.9s",
          "tokenUsage": 1710
        }
      ]
    }
  ]
}
```

### 保存调试记录

`POST /v1/projects/{projectId}/diagnosis/history`

保存查询、Skill 版本 A/B、可选温度与输出。校验关联调试任务属于当前操作者且终态。历史归档读取应保留原有的输出、耗时和 Token 数据。

#### 参数

- `projectId` (string)，路径，必填，最小 1 个字符 — 项目编号。
- `Idempotency-Key` (string)，请求头，必填，最小 1 个字符 — 相同请求重复提交时使用相同的值。
- 请求体（JSON，必填）：
  - `skillName` (string)，最小 1 个字符 — 调试的 Skill。
  - `versionA` (integer)，必填，最小 0，可为 null — 对比的两个 Skill 版本。只调试一个版本时另一侧为 `null`。
  - `versionB` (integer)，必填，最小 0，可为 null — 对比的两个 Skill 版本。只调试一个版本时另一侧为 `null`。
  - `query` (string)，必填，范围 1 到 20000 个字符 — 调试请求，1 到 20000 个字符。
  - `temperature` (number)，范围 0 到 2 — 使用的温度，0 到 2。
  - `results` (array of object)，必填，范围 1 到 2 项 — 每一侧的结果，1 到 2 项。
    - 每一项：
      - `jobId` (string)，必填，最小 1 个字符 — 调试任务编号。
      - `side` (enum)，必填，取值 `"a"`、`"b"` — `a` 或 `b`。
      - `output` (string)，必填 — 模型输出。
      - `timeCost` (string) — 耗时。
      - `tokenUsage` (integer)，最小 0 — 消耗的 Token 数。
      - `sessionId` (string)，最小 1 个字符 — 任务产生的会话、执行和 Trace。
      - `executionId` (string)，最小 1 个字符 — 任务产生的会话、执行和 Trace。
      - `traceId` (string)，最小 1 个字符 — 任务产生的会话、执行和 Trace。

#### 返回

- `201` — 保存一条调试记录
  返回一个 [DebugHistoryEntry](#debughistoryentry调试记录对象) 对象。
- 失败时返回 [ApiError](../conventions.md#apierror错误对象)：
  - 错误码见[错误码总表](error-codes.md)。

#### 示例

```sh
curl -X POST "https://<平台地址>/v1/projects/default/diagnosis/history"
  -H "Authorization: Bearer <项目令牌>"
  -H "Content-Type: application/json"
  -H "Idempotency-Key: 23976ccf-e813-32ab-3170-237b149c23f5"
  -d '{
    "skillName": "order-lookup",
    "versionA": 2,
    "versionB": 3,
    "query": "帮我查一下订单 A-1024 的状态",
    "results": [
      {
        "jobId": "job-57",
        "side": "a",
        "output": "订单 A-1024 已发货。",
        "timeCost": "3.9s",
        "tokenUsage": 1710
      },
      {
        "jobId": "job-58",
        "side": "b",
        "output": "订单 A-1024 已发货，预计明天送达。",
        "timeCost": "4.2s",
        "tokenUsage": 1830
      }
    ]
  }'
```

响应：

```json
{
  "skillName": "order-lookup",
  "versionA": 2,
  "versionB": 3,
  "query": "帮我查一下订单 A-1024 的状态",
  "results": [
    {
      "jobId": "job-57",
      "side": "a",
      "output": "订单 A-1024 已发货。",
      "timeCost": "3.9s",
      "tokenUsage": 1710
    },
    {
      "jobId": "job-58",
      "side": "b",
      "output": "订单 A-1024 已发货，预计明天送达。",
      "timeCost": "4.2s",
      "tokenUsage": 1830
    }
  ],
  "id": "history-12",
  "createdAt": "2026-12-29T08:00:00.000Z"
}
```

### 删除调试记录

`DELETE /v1/projects/{projectId}/diagnosis/history/{id}`

按记录编号和操作者删除一条调试历史条目，保留调试任务自身的运行记录和 Trace。

#### 参数

- `projectId` (string)，路径，必填，最小 1 个字符 — 项目编号。
- `id` (string)，路径，必填，最小 1 个字符 — 记录编号。

#### 返回

- `204` — 删除一条已保存的调试记录
- 失败时返回 [ApiError](../conventions.md#apierror错误对象)：
  - 错误码见[错误码总表](error-codes.md)。
