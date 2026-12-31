# 运行记录

## ObservationHistory（运行记录分页对象）

```json
{
  "items": [
    {
      "traceHost": "worker-1",
      "executionId": "exec-1",
      "timestamp": "2026-05-12T09:00:00.000Z",
      "status": "passed",
      "traceId": "a1b2c3d4e5f60718293a4b5c6d7e8f90",
      "taskId": "task-1",
      "platform": "opencode",
      "agentName": "order-agent",
      "observedIp": "203.0.113.10",
      "input": "检查订单路由规则",
      "output": "订单 ord-1001 路由至华东仓",
      "ownership": "user",
      "latencyMs": 18200,
      "answerScore": 0.9,
      "isAnswerCorrect": true,
      "rejudgeJobId": "job-1",
      "rejudgeState": "succeeded",
      "toolCallErrorCount": 1,
      "skills": [
        "order-routing"
      ],
      "agents": [
        "order-agent"
      ],
      "failures": [
        {
          "type": "tool_error",
          "description": "read_file 调用超时"
        }
      ],
      "tags": [
        {
          "id": "tag-1",
          "name": "v3",
          "kind": "version",
          "color": "#2f6fed"
        }
      ],
      "traceStatus": "success",
      "traceRevision": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
      "spanCount": 42,
      "name": "订单路由",
      "model": "gpt-4o-mini",
      "skillName": "order-routing",
      "skillVersion": 3,
      "tokens": 3200,
      "ok": true
    }
  ],
  "nextCursor": "eyJwYWdlIjoyfQ=="
}
```

### 属性

- `items` (array of [ObservedExecution](#observedexecution观测执行记录对象))，必填 — 当前页的执行记录列表。
- `nextCursor` (string)，最小 1 个字符 — 下一页游标；末页省略。

## ObservedExecution（观测执行记录对象）

```json
{
  "traceHost": "worker-1",
  "executionId": "exec-1",
  "timestamp": "2026-05-12T09:00:00.000Z",
  "status": "passed",
  "traceId": "a1b2c3d4e5f60718293a4b5c6d7e8f90",
  "taskId": "task-1",
  "platform": "opencode",
  "agentName": "order-agent",
  "observedIp": "203.0.113.10",
  "input": "检查订单路由规则",
  "output": "订单 ord-1001 路由至华东仓",
  "ownership": "user",
  "latencyMs": 18200,
  "answerScore": 0.9,
  "isAnswerCorrect": true,
  "rejudgeJobId": "job-1",
  "rejudgeState": "succeeded",
  "toolCallErrorCount": 1,
  "skills": [
    "order-routing"
  ],
  "agents": [
    "order-agent"
  ],
  "failures": [
    {
      "type": "tool_error",
      "description": "read_file 调用超时"
    }
  ],
  "tags": [
    {
      "id": "tag-1",
      "name": "v3",
      "kind": "version",
      "color": "#2f6fed"
    }
  ],
  "traceStatus": "success",
  "traceRevision": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
  "spanCount": 42,
  "name": "订单路由",
  "model": "gpt-4o-mini",
  "skillName": "order-routing",
  "skillVersion": 3,
  "tokens": 3200,
  "ok": true
}
```

### 属性

- `traceHost` (string) — 从轨迹中提取的主机标识。无主机信息时省略。
- `executionId` (string)，必填，最小 1 个字符 — 执行编号。
- `timestamp` (string)，必填，format date-time — 执行开始时间。
- `status` (enum)，必填，取值 `"evaluating"`、`"passed"`、`"failed"`、`"unscored"` — 评价状态：`evaluating` 评价中，`passed` 通过，`failed` 未通过，`unscored` 未评分。
- `traceId` (string)，匹配 `^[0-9a-f]{32}$` — 可跳转到新版 Trace 的编号；没有映射时省略。
- `taskId` (string)，可为 null — 任务编号；没有时为 `null`。
- `platform` (string) — 运行平台。
- `agentName` (string) — Agent 名称。
- `observedIp` (string) — 平台从已授权的 OTLP Trace 连接观测到的公网 IP。没有可信公网地址时省略。
- `input` (string) — 用户输入。
- `output` (string) — 模型输出。
- `ownership` (enum)，取值 `"user"`、`"system"` — 执行归属：`user` 为用户执行，`system` 为系统执行。
- `latencyMs` (number)，最小 0 — 执行耗时，单位为毫秒。
- `answerScore` (number)，范围 0 到 1 — 答案得分，范围 0 至 1。
- `isAnswerCorrect` (boolean) — 答案是否正确。
- `rejudgeJobId` (string) — 结果重评作业的编号。
- `rejudgeState` (enum)，取值 `"queued"`、`"running"`、`"succeeded"`、`"failed"`、`"cancelled"` — 结果重评作业的状态：`queued` 排队中，`running` 执行中，`succeeded` 成功，`failed` 失败，`cancelled` 已取消。
- `rejudgeError` ([ApiError](../conventions.md#apierror错误对象))
- `toolCallErrorCount` (integer)，最小 0 — 工具调用出错的次数。
- `skills` (array of string) — 执行中使用的 Skill 名称列表。
- `agents` (array of string) — 参与执行的 Agent 名称列表。
- `failures` (array of object) — 执行中记录的失败事件列表。
  - 每一项：
    - `type` (string)，必填，最小 1 个字符 — 失败类型。
    - `description` (string)，必填 — 失败说明。
- `tags` (array of [ExecutionTag](common.md#executiontag执行标签对象)) — 绑定的标签列表。
- `traceStatus` (enum)，取值 `"running"`、`"success"`、`"failed"`、`"interrupted"`、`"timed_out"` — Trace 执行状态：`running` 执行中，`success` 成功，`failed` 失败，`interrupted` 已中断，`timed_out` 已超时。
- `traceRevision` (string)，匹配 `^[0-9a-f]{64}$` — Trace 版本摘要。
- `spanCount` (integer)，最小 0 — Trace 包含的 Span 数量。
- `name` (string) — 执行名称。
- `model` (string) — 使用的模型。
- `skillName` (string) — 主 Skill 名称。
- `skillVersion` (integer)，最小 0 — 主 Skill 版本号。
- `tokens` (integer)，最小 0 — 消耗的 Token 总量。
- `ok` (boolean) — 执行是否正常结束。

## TraceFacetValues（筛选项取值对象）

```json
{
  "values": [
    {
      "value": "order-agent",
      "count": 128
    }
  ]
}
```

### 属性

- `values` (array of object)，必填，最大 200 项 — 字段候选值及其执行次数，最多 200 项。
  - 每一项：
    - `value` (string)，必填，最小 1 个字符 — 候选值。
    - `count` (integer)，必填，最小 1 — 取该值的执行次数。

## TraceListStatistics（Trace 列表统计对象）

```json
{
  "total": 128,
  "failedCount": 3,
  "avgLatencyMs": 18200,
  "toolErrorRate": 2.1,
  "filterOptions": {
    "frameworks": [
      "opencode"
    ],
    "sources": [
      "otlp"
    ],
    "agents": [
      "order-agent"
    ],
    "hosts": [
      "worker-1"
    ],
    "users": [
      "user-1"
    ]
  }
}
```

### 属性

- `total` (integer)，必填，最小 0 — 匹配的记录总数。
- `failedCount` (integer)，必填，最小 0 — 执行失败的记录数。
- `avgLatencyMs` (number)，必填，最小 0 — 平均执行耗时，单位为毫秒。
- `toolErrorRate` (number)，必填，最小 0 — 工具调用出错率，单位为百分数。
- `filterOptions` (object) — 当前可见记录的筛选候选项，每类最多 200 项。
  - `frameworks` (array of string)，必填，最大 200 项 — 框架候选列表。
  - `sources` (array of string)，必填，最大 200 项 — 上报来源候选列表。
  - `agents` (array of string)，必填，最大 200 项 — Agent 名称候选列表。
  - `hosts` (array of string)，最大 200 项 — 主机候选列表。
  - `users` (array of string)，最大 200 项 — 上报用户候选列表，仅管理员可见。

## DashboardStats（工作台统计对象）

```json
{
  "health": {
    "totalAgents": 6,
    "onlineAgents": 4,
    "todayCalls": 42,
    "yesterdayCalls": 38,
    "successRate1h": 96.4,
    "p95Latency": 42500,
    "avgLatency": 18200,
    "todayCost": 1.86
  },
  "trend": [
    {
      "day": "05-11",
      "calls": 38,
      "success": 36
    },
    {
      "day": "05-12",
      "calls": 42,
      "success": 40
    }
  ],
  "agents": [
    {
      "name": "order-agent",
      "platform": "opencode",
      "status": "idle",
      "calls": 42,
      "successRate": 96.4,
      "p95ms": 42500
    }
  ],
  "alerts": [
    {
      "id": 1,
      "level": "warn",
      "agent": "order-agent",
      "desc": "近 1 小时错误率升高",
      "href": "/agents/order-agent",
      "cta": "查看"
    }
  ],
  "recent": [
    {
      "icon": "✓",
      "text": "检查订单路由规则",
      "time": "2026-05-12T09:10:00.000Z",
      "href": "/traces/a1b2c3d4e5f60718293a4b5c6d7e8f90"
    }
  ],
  "availablePlatforms": [
    "opencode"
  ]
}
```

### 属性

- `health` (object)，必填 — 工作区健康度汇总。
  - `totalAgents` (integer)，必填，最小 0 — 项目内的 Agent 总数。
  - `onlineAgents` (integer)，必填，最小 0 — 当前在线的 Agent 数量。
  - `todayCalls` (integer)，必填，最小 0 — 今日调用次数。
  - `yesterdayCalls` (integer)，必填，最小 0 — 昨日调用次数。
  - `successRate1h` (number)，必填，可为 null — 近 1 小时的成功率百分数；没有调用时为 `null`。
  - `p95Latency` (number)，必填 — 近 1 小时执行耗时的第 95 百分位，单位为毫秒。
  - `avgLatency` (number)，必填 — 近 1 小时的平均执行耗时，单位为毫秒。
  - `todayCost` (number)，必填 — 今日模型成本，单位为美元。
- `trend` (array of object)，必填 — 按日统计的调用趋势。
  - 每一项：
    - `day` (string)，必填 — 日期标签。
    - `calls` (integer)，必填，最小 0 — 当日调用次数。
    - `success` (number)，必填 — 当日成功的调用次数。
- `agents` (array of object)，必填 — 各 Agent 的运行状态与指标。
  - 每一项：
    - `name` (string)，必填，最小 1 个字符 — Agent 名称。
    - `platform` (string)，必填 — 运行平台。
    - `status` (enum)，必填，取值 `"running"`、`"idle"`、`"error"` — 运行状态：`running` 执行中，`idle` 空闲，`error` 异常。
    - `calls` (integer)，必填，最小 0 — 调用次数。
    - `successRate` (number)，必填 — 成功率百分数。
    - `p95ms` (number)，必填 — 执行耗时的第 95 百分位，单位为毫秒。
- `alerts` (array of object)，必填 — 告警列表。
  - 每一项：
    - `id` (integer)，必填，最小 0 — 告警编号。
    - `level` (enum)，必填，取值 `"error"`、`"warn"` — 告警级别：`error` 为错误，`warn` 为警告。
    - `agent` (string)，必填 — 告警关联的 Agent 名称。
    - `desc` (string)，必填 — 告警描述。
    - `href` (string)，必填 — 跳转路径。
    - `cta` (string)，必填 — 操作按钮文案。
- `recent` (array of object)，必填 — 近期活动列表。
  - 每一项：
    - `icon` (string)，必填 — 活动图标。
    - `text` (string)，必填 — 活动文本。
    - `time` (string)，必填 — 发生时间。
    - `href` (string)，必填 — 跳转路径。
- `availablePlatforms` (array of string)，必填 — 近期出现过的运行平台列表。

## TaskStatistics（任务用量统计对象）

```json
{
  "found": true,
  "task_id": "task-1",
  "upload_id": "upload-1",
  "framework": "opencode",
  "model": "gpt-4o-mini",
  "timestamp": "2026-05-12T09:00:00.000Z",
  "latency": 18.2,
  "tokens": 3200,
  "input_tokens": 2560,
  "output_tokens": 640,
  "tool_call_count": 12,
  "llm_call_count": 5,
  "tool_call_error_count": 1,
  "cost": 0.0125
}
```

### 属性

- `found` (enum)，必填，取值 `true` — 是否找到记录，固定为 `true`。
- `task_id` (string)，必填，最小 1 个字符 — 任务编号。
- `upload_id` (string)，必填，最小 1 个字符 — 产生该记录的上传编号。
- `framework` (string)，可为 null — 框架标识；未上报时为 `null`。
- `model` (string)，可为 null — 使用的模型；未上报时为 `null`。
- `timestamp` (string)，format date-time — 执行时间。
- `latency` (number) — 总耗时，单位为秒。
- `tokens` (integer)，最小 0 — Token 总量。
- `input_tokens` (integer)，最小 0 — 输入 Token 数量。
- `output_tokens` (integer)，最小 0 — 输出 Token 数量。
- `tool_call_count` (integer)，最小 0 — 工具调用次数。
- `llm_call_count` (integer)，最小 0 — 模型调用次数。
- `tool_call_error_count` (integer)，最小 0 — 工具调用出错次数。
- `cost` (number) — 模型成本，单位为美元。

## 端点

### 读取项目内的执行记录

`GET /v1/projects/{projectId}/observation/observation-data`

项目授权后按给定筛选条件查询运行记录。query 在输入、输出和 Trace/任务/执行 ID 中搜索。executionId、taskId、traceId 是互斥的精确查询参数。traceId 精确查询按 scope 返回该 Trace 的执行记录。默认按执行时间倒序，排序相同的执行按 executionId 稳定排序。游标与本次筛选及排序绑定。可指定整数页码 page 和每页条数 limit。page 与 cursor 互斥。fields=light 省略完整输出与证据。 view=experiment 使用相同项目可见范围，默认返回可关联实验的根 Trace，指定 scope=subagent 时按主 Agent 名称和框架筛选其子 Agent，并按授权返回输出内容。缺少 canonical Trace 关联时不作为评分输入。

#### 参数

- `projectId` (string)，路径，必填，匹配 `^[A-Za-z0-9_-]{1,128}$` — 项目编号。
- `agentNames` (array of string)，查询，最大 8 项 — 可重复传入，匹配其中任一 Agent 名或历史别名。
- `agentHarnesses` (array of string)，查询，最大 8 项 — 可重复传入，匹配其中任一 Harness。优先取 Trace 的 framework，缺失时取 platform。空字符串仅匹配缺失 Harness 的历史记录。
- `facet` (enum)，查询，取值 `"values"` — 值为 values 时，按当前可见范围和给定筛选返回指定字段的候选及执行次数，不应用分页参数。
- `column` (enum)，查询，取值 `"skill"`、`"subagentType"`、`"framework"`、`"sourceKind"`、`"agentName"`、`"model"` — facet=values 时必填。Skill 对主子执行按执行和 Skill 去重，子 Agent 类型只统计子执行，其余字段统计主执行。
- `summary` (enum)，查询，取值 `"statistics"` — 值为 statistics 时，按相同筛选和项目可见范围统计全部匹配记录。统计忽略分页游标和每页数量。
- `includeFilterOptions` (boolean)，查询，默认 `false` — 仅在 summary=statistics 时使用。为 true 时额外返回可见记录中的筛选候选项，每类最多 200 项。用户候选项仅管理员可见。
- `fields` (enum)，查询，取值 `"light"` — 值为 `light` 时省略完整输出与证据，仅返回轻量字段。
- `executionId` (string)，查询，最小 1 个字符 — 执行编号。
- `taskId` (string)，查询，最小 1 个字符 — 任务编号。
- `skill` (string)，查询，最小 1 个字符 — Skill 名称，精确匹配。
- `page` (integer)，查询，最小 1 — 从 1 开始的页码，与 cursor 互斥。
- `cursor` (string)，查询，最小 1 个字符 — 上一页返回的游标，与本次筛选及排序绑定；与 `page` 互斥。
- `traceId` (string)，查询，最小 1 个字符 — 与 Canonical Trace 关联的根执行查询。
- `query` (string)，查询，最大 300 个字符 — 搜索任务标识、输入摘要和执行标识。
- `timeFrom` (string)，查询，format date-time — 执行开始时间下界，包含边界。
- `timeTo` (string)，查询，format date-time — 执行开始时间上界，不含边界。
- `tagIds` (string)，查询，最大 1500 个字符 — 逗号分隔的版本或业务标签编号。必须包含所选标签。
- `framework` (string)，查询，最大 300 个字符 — 框架或平台。
- `agentName` (string)，查询，最大 300 个字符 — Agent 名称。
- `sourceKind` (string)，查询，最大 300 个字符 — 上报来源类型。
- `traceHost` (string)，查询，最小 1 个字符 — 按轨迹上报的主机名称、地址或设备标识精确筛选。
- `traceUser` (string)，查询，最大 300 个字符 — Trace 记录中的上报用户，用于过滤调用者本就有权看到的数据。
- `ownership` (enum)，查询，取值 `"user"`、`"system"` — 执行归属。
- `scope` (enum)，查询，取值 `"main"`、`"subagent"`、`"all"` — 筛选主 Agent 或子 Agent。all 包含两种层级。
- `status` (enum)，查询，取值 `"running"`、`"success"`、`"failed"`、`"interrupted"`、`"timed_out"` — Trace 执行状态。
- `anomaly` (enum)，查询，取值 `"abnormal"`、`"detecting"`、`"normal"` — 可靠性异常类型。
- `sort` (enum)，查询，取值 `"agent"`、`"status"`、`"tokens"`、`"timestamp"` — 排序字段。默认 timestamp。
- `dir` (enum)，查询，取值 `"asc"`、`"desc"` — 排序方向。默认 desc。
- `filters` (array of [TraceFilterClause](diagnosis-sessions.md#tracefilterclausetrace-筛选条件对象))，查询，json 编码 — JSON 高级过滤器。按 AND 组合，字段、运算符和取值类型须符合列定义。
- `view` (enum)，查询，取值 `"experiment"` — 用于选实验 Trace，补充执行结果和当前可读取的 Trace 版本。
- `model` (string)，查询，最小 1 个字符 — 按执行模型筛选。
- `ok` (boolean)，查询 — 按记录中的执行健康状态筛选。

#### 返回

- `200` — 可见执行、全部匹配记录的统计，或指定字段的候选。
  返回一个对象，字段如下：
    - 包含 `items`：
      - `items` (array of [ObservedExecution](#observedexecution观测执行记录对象))，必填 — 当前页的执行记录列表。
      - `nextCursor` (string)，最小 1 个字符 — 下一页游标；末页省略。
    - 或 包含 `total`、`failedCount`、`avgLatencyMs`、`toolErrorRate`：
      - `total` (integer)，必填，最小 0 — 匹配的记录总数。
      - `failedCount` (integer)，必填，最小 0 — 执行失败的记录数。
      - `avgLatencyMs` (number)，必填，最小 0 — 平均执行耗时，单位为毫秒。
      - `toolErrorRate` (number)，必填，最小 0 — 工具调用出错率，单位为百分数。
      - `filterOptions` (object) — 当前可见记录的筛选候选项，每类最多 200 项。
        - `frameworks` (array of string)，必填，最大 200 项 — 框架候选列表。
        - `sources` (array of string)，必填，最大 200 项 — 上报来源候选列表。
        - `agents` (array of string)，必填，最大 200 项 — Agent 名称候选列表。
        - `hosts` (array of string)，最大 200 项 — 主机候选列表。
        - `users` (array of string)，最大 200 项 — 上报用户候选列表，仅管理员可见。
    - 或 包含 `values`：
      - `values` (array of object)，必填，最大 200 项 — 字段候选值及其执行次数，最多 200 项。
        - 每一项：
          - `value` (string)，必填，最小 1 个字符 — 候选值。
          - `count` (integer)，必填，最小 1 — 取该值的执行次数。
- 失败时返回 [ApiError](../conventions.md#apierror错误对象)：
  - `400` — 查询参数无效。
  - `401` — 缺少有效的项目凭据。
  - `403` — 当前身份无权访问项目资源。

#### 示例

```sh
curl "https://<平台地址>/v1/projects/default/observation/observation-data?agentNames=%5B%27order-agent%27%5D&agentHarnesses=%5B%27opencode%27%5D&facet=values&column=skill&summary=statistics&includeFilterOptions=True&fields=light&executionId=exec-1&taskId=task-1&skill=order-routing&page=1&cursor=eyJwYWdlIjoyfQ%3D%3D&traceId=a1b2c3d4e5f60718293a4b5c6d7e8f90&query=%E8%AE%A2%E5%8D%95&timeFrom=2026-05-12T08%3A30%3A00.000Z&timeTo=2026-05-12T09%3A10%3A00.000Z&tagIds=tag-1%2Ctag-2&framework=opencode&agentName=order-agent&sourceKind=otlp&traceHost=worker-1&traceUser=user-1&ownership=user&scope=main&status=failed&anomaly=abnormal&sort=timestamp&dir=desc&filters=%5B%7B%27column%27%3A%20%27latency%27%2C%20%27operator%27%3A%20%27%3E%27%2C%20%27value%27%3A%2030000%7D%5D&view=experiment&model=gpt-4o-mini&ok=False"
  -H "Authorization: Bearer <项目令牌>"
```

响应：

```json
{
  "items": [
    {
      "traceHost": "worker-1",
      "executionId": "exec-1",
      "timestamp": "2026-05-12T09:00:00.000Z",
      "status": "passed",
      "traceId": "a1b2c3d4e5f60718293a4b5c6d7e8f90",
      "taskId": "task-1",
      "platform": "opencode",
      "agentName": "order-agent",
      "observedIp": "203.0.113.10",
      "input": "检查订单路由规则",
      "output": "订单 ord-1001 路由至华东仓",
      "ownership": "user",
      "latencyMs": 18200,
      "answerScore": 0.9,
      "isAnswerCorrect": true,
      "rejudgeJobId": "job-1",
      "rejudgeState": "succeeded",
      "toolCallErrorCount": 1,
      "skills": [
        "order-routing"
      ],
      "agents": [
        "order-agent"
      ],
      "failures": [
        {
          "type": "tool_error",
          "description": "read_file 调用超时"
        }
      ],
      "tags": [
        {
          "id": "tag-1",
          "name": "v3",
          "kind": "version",
          "color": "#2f6fed"
        }
      ],
      "traceStatus": "success",
      "traceRevision": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
      "spanCount": 42,
      "name": "订单路由",
      "model": "gpt-4o-mini",
      "skillName": "order-routing",
      "skillVersion": 3,
      "tokens": 3200,
      "ok": true
    }
  ],
  "nextCursor": "eyJwYWdlIjoyfQ=="
}
```

### 读取工作区统计、告警与近期活动

`GET /v1/projects/{projectId}/observation/dashboard/stats`

读取工作区统计、告警与近期活动。

#### 参数

- `projectId` (string)，路径，必填，最小 1 个字符 — 项目编号。
- `platform` (string)，查询，最小 1 个字符 — 按 Agent 运行平台筛选，例如 `opencode`。
- `agentOwnership` (enum)，查询，取值 `"all"`、`"user"`、`"system"` — 按执行归属筛选：`all` 为全部，`user` 为用户执行，`system` 为系统执行。

#### 返回

- `200` — 读取工作区统计、告警与近期活动
  返回一个 [DashboardStats](#dashboardstats工作台统计对象) 对象。
- 失败时返回 [ApiError](../conventions.md#apierror错误对象)：
  - 错误响应的状态码分类见[REST API 通用约定](../conventions.md#状态码与错误分类)。

#### 示例

```sh
curl "https://<平台地址>/v1/projects/default/observation/dashboard/stats?platform=opencode&agentOwnership=user"
  -H "Authorization: Bearer <项目令牌>"
```

响应：

```json
{
  "health": {
    "totalAgents": 6,
    "onlineAgents": 4,
    "todayCalls": 42,
    "yesterdayCalls": 38,
    "successRate1h": 96.4,
    "p95Latency": 42500,
    "avgLatency": 18200,
    "todayCost": 1.86
  },
  "trend": [
    {
      "day": "05-11",
      "calls": 38,
      "success": 36
    },
    {
      "day": "05-12",
      "calls": 42,
      "success": 40
    }
  ],
  "agents": [
    {
      "name": "order-agent",
      "platform": "opencode",
      "status": "idle",
      "calls": 42,
      "successRate": 96.4,
      "p95ms": 42500
    }
  ],
  "alerts": [
    {
      "id": 1,
      "level": "warn",
      "agent": "order-agent",
      "desc": "近 1 小时错误率升高",
      "href": "/agents/order-agent",
      "cta": "查看"
    }
  ],
  "recent": [
    {
      "icon": "✓",
      "text": "检查订单路由规则",
      "time": "2026-05-12T09:10:00.000Z",
      "href": "/traces/a1b2c3d4e5f60718293a4b5c6d7e8f90"
    }
  ],
  "availablePlatforms": [
    "opencode"
  ]
}
```

### 删除匹配的运行记录

`DELETE /v1/projects/{projectId}/observation/data`

指定执行 ID、任务 ID 或时间戳、框架和原始请求组合。只有全部匹配记录都在操作者的管理范围内，才会执行删除。

联调模式：OBSERVATION_BROWSER_MOCK=1；只删除当前项目和调用者的模拟执行。

#### 参数

- `projectId` (string)，路径，必填，最小 1 个字符 — 项目编号。
- 请求体（JSON，必填）：
  - `executionId` (string)，最小 1 个字符
  - `taskId` (string)，最小 1 个字符
  - `timestamp` (string)，format date-time
  - `framework` (string)，最小 1 个字符
  - `query` (string)
  - 满足以下任一条件：
    - 包含 `executionId`
    - 包含 `taskId`
    - 包含 `timestamp`，包含 `framework`，包含 `query`

#### 返回

- `200` — 删除匹配的运行记录
  返回一个对象，字段如下：
    - `success` (boolean)，必填 — 是否删除成功。
    - `count` (integer)，必填，最小 0 — 删除的记录数量。
- 失败时返回 [ApiError](../conventions.md#apierror错误对象)：
  - 错误响应的状态码分类见[REST API 通用约定](../conventions.md#状态码与错误分类)。

#### 示例

```sh
curl -X DELETE "https://<平台地址>/v1/projects/default/observation/data"
  -H "Authorization: Bearer <项目令牌>"
  -H "Content-Type: application/json"
  -d '{
    "executionId": "exec-1"
  }'
```

响应：

```json
{
  "success": true,
  "count": 2
}
```

### 修改运行记录的业务标注

`PATCH /v1/projects/{projectId}/observation/data`

按执行编号或唯一任务编号保存调用者的任务文本、标签、反馈或最终结果。修改最终结果同时登记结果重评任务。

联调模式：OBSERVATION_BROWSER_MOCK=1；修改模拟执行，最终输出触发模拟评分。

#### 参数

- `projectId` (string)，路径，必填，最小 1 个字符 — 项目编号。
- 请求体（JSON，必填）：
  - `executionId` (string)，最小 1 个字符 — 执行编号，与 `taskId` 至少提供一个。
  - `taskId` (string)，最小 1 个字符 — 任务编号；匹配多个执行时返回 409。
  - `query` (string)，最小 1 个字符 — 新的任务输入文本。
  - `label` (string) — 新的业务标签。
  - `userFeedback` (任意) — 用户反馈内容，结构由调用方定义。
  - `finalResult` (string) — 新的最终结果；修改后登记结果重评任务。

#### 返回

- `200` — 修改运行记录的业务标注
  返回一个对象，字段如下：
    - `success` (boolean)，必填 — 是否修改成功。
    - `record` (object) — 修改后的记录信息。
      - `rejudgeJobId` (string) — 修改最终结果后可用此编号查询评测作业。
      - `rejudgeState` (enum)，取值 `"queued"`、`"running"`、`"succeeded"`、`"failed"`、`"cancelled"` — 结果重评任务的状态：`queued` 排队中，`running` 执行中，`succeeded` 成功，`failed` 失败，`cancelled` 已取消。
      - `rejudgeError` ([ApiError](../conventions.md#apierror错误对象))
      - `answerScore` (number)，范围 0 到 1 — 答案得分，范围 0 至 1。
      - `isAnswerCorrect` (boolean) — 答案是否正确。
    - `message` (string)，必填 — 处理结果说明。
- 失败时返回 [ApiError](../conventions.md#apierror错误对象)：
  - `404` — 执行编号或任务编号不匹配已索引的执行。
  - `409` — 任务编号匹配多个执行，或所引用的 Trace 版本已变化。
  - `503` — 存储或结果重评服务暂时不可用。

#### 示例

```sh
curl -X PATCH "https://<平台地址>/v1/projects/default/observation/data"
  -H "Authorization: Bearer <项目令牌>"
  -H "Content-Type: application/json"
  -d '{
    "executionId": "exec-1",
    "label": "订单路由"
  }'
```

响应：

```json
{
  "success": true,
  "record": {
    "rejudgeJobId": "job-1",
    "rejudgeState": "queued",
    "answerScore": 0.8,
    "isAnswerCorrect": true
  },
  "message": "已更新"
}
```

### 读取指定任务的用量、耗时和调用次数

`GET /v1/projects/{projectId}/observation/task-stats`

只读取当前项目授权范围内的记录。用量未上报时，相应指标为空或缺省。

#### 参数

- `projectId` (string)，路径，必填，最小 1 个字符 — 项目编号。
- `taskId` (string)，查询，必填，最小 1 个字符 — 任务编号。
- `framework` (string)，查询，最小 1 个字符 — 框架或平台标识，例如 `opencode`。

#### 返回

- `200` — 读取指定任务的用量、耗时和调用次数
  返回一个 [TaskStatistics](#taskstatistics任务用量统计对象) 对象。
- 失败时返回 [ApiError](../conventions.md#apierror错误对象)：
  - 错误响应的状态码分类见[REST API 通用约定](../conventions.md#状态码与错误分类)。

#### 示例

```sh
curl "https://<平台地址>/v1/projects/default/observation/task-stats?taskId=task-1&framework=opencode"
  -H "Authorization: Bearer <项目令牌>"
```

响应：

```json
{
  "found": true,
  "task_id": "task-1",
  "upload_id": "upload-1",
  "framework": "opencode",
  "model": "gpt-4o-mini",
  "timestamp": "2026-05-12T09:00:00.000Z",
  "latency": 18.2,
  "tokens": 3200,
  "input_tokens": 2560,
  "output_tokens": 640,
  "tool_call_count": 12,
  "llm_call_count": 5,
  "tool_call_error_count": 1,
  "cost": 0.0125
}
```
