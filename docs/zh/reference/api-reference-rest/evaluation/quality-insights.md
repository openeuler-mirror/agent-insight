# 质量报告

## QualityOptions（质量监控筛选项对象）

```json
{
  "agents": [
    {
      "name": "订单路由评测",
      "platform": "opencode"
    }
  ],
  "skills": [
    "order-routing"
  ]
}
```

### 属性

- `agents` (array of object)，必填 — Agent 列表。
  - 每一项：
    - `name` (string)，必填 — 名称。
    - `traceCount` (integer)，最小 0 — Trace 数量。
    - `platform` (string)，可为 null — 运行平台标识，例如 `opencode`。
- `skills` (array of string)，必填 — 可选的 Skill 列表。

## QualityDimension（质量维度对象）

```json
{
  "score": 85.5,
  "status": "达标",
  "coverage": 0,
  "n": 0,
  "metrics": [
    {
      "key": "task-completion",
      "label": "订单路由",
      "priority": "P0",
      "score": 85.5,
      "coverage": 0,
      "n": 0,
      "note": "第三个稳定版本"
    }
  ]
}
```

### 属性

- `score` (number)，必填，范围 0 到 100 — 该维度的得分，范围 0 至 100。
- `status` (enum)，必填，取值 `"达标"`、`"关注"`、`"异常"` — 该维度的状态：`达标`、`关注` 或 `异常`。
- `coverage` (number)，必填，范围 0 到 1 — 覆盖率，范围 0 至 1。
- `n` (integer)，必填，最小 0 — 样本数量。
- `signal` (string) — 指标信号说明。
- `metrics` (array of [QualityMetric](#qualitymetric质量指标对象)) — 指标列表。

## QualityMetric（质量指标对象）

```json
{
  "key": "task-completion",
  "label": "订单路由",
  "priority": "P0",
  "score": 85.5,
  "coverage": 0,
  "n": 0,
  "note": "第三个稳定版本"
}
```

### 属性

- `key` (string)，必填 — 指标名。
- `label` (string)，必填 — 指标显示名称。
- `priority` (enum)，必填，取值 `"P0"`、`"P1"`、`"P2"` — 优先级：`P0` 最高，`P2` 最低。
- `score` (number)，必填，范围 0 到 100，可为 null — 该指标的得分。
- `coverage` (number)，必填，范围 0 到 1 — 覆盖率，范围 0 至 1。
- `n` (integer)，必填，最小 0 — 样本数量。
- `note` (string) — 指标条件及样本口径
- `naReason` (string) — 指标不适用时的原因。

## QualityProblem（质量问题对象）

```json
{
  "key": "task-completion",
  "desc": "工具调用连续失败。",
  "source": "错误",
  "frequency": 0,
  "severity": "high",
  "attribution": "Skill 缺少超时处理。"
}
```

### 属性

- `key` (string)，必填 — 问题标识。
- `desc` (string)，必填 — 问题描述。
- `source` (enum)，必填，取值 `"错误"`、`"评测"` — 问题来源：`错误` 来自执行错误，`评测` 来自评测结果。
- `frequency` (integer)，必填，最小 0 — 出现次数。
- `severity` (enum)，必填，取值 `"high"`、`"medium"`、`"low"` — 严重级别：`high` 高，`medium` 中，`low` 低。
- `attribution` (string)，必填 — 问题归因。
- `node` (`QualityErrorNode`)
- `object` (string) — 已记录的工具、模型、Skill 或执行节点名称。
- `relatedTraceCount` (integer)，最小 0 — 同一问题涉及的不同执行数。
- `affectedDimensions` (array of enum) — 受影响的维度列表。
- `impact` (number)，最小 0 — 影响程度。
- `cumulativePct` (number)，范围 0 到 100 — 累计占比百分数，范围 0 至 100。
- `exampleExecutionId` (string) — 当前账号质量报告中支持该问题的一次归档执行。
- `suggestedFix` (string) — 建议的修复措施。

## QualityReport（质量报告对象）

```json
{
  "composite": {
    "score": 85.5,
    "status": "达标",
    "capped": true
  },
  "dimensions": {
    "process": {
      "score": 85.5,
      "status": "达标",
      "coverage": 0,
      "n": 0,
      "metrics": [
        {
          "key": "task-completion",
          "label": "订单路由",
          "priority": "P0",
          "score": 85.5,
          "coverage": 0,
          "n": 0,
          "note": "第三个稳定版本"
        }
      ]
    },
    "cost": {
      "score": 85.5,
      "status": "达标",
      "coverage": 0,
      "n": 0,
      "metrics": [
        {
          "key": "task-completion",
          "label": "订单路由",
          "priority": "P0",
          "score": 85.5,
          "coverage": 0,
          "n": 0,
          "note": "第三个稳定版本"
        }
      ]
    },
    "error": {
      "score": 85.5,
      "status": "达标",
      "coverage": 0,
      "n": 0,
      "metrics": [
        {
          "key": "task-completion",
          "label": "订单路由",
          "priority": "P0",
          "score": 85.5,
          "coverage": 0,
          "n": 0,
          "note": "第三个稳定版本"
        }
      ]
    }
  },
  "problems": [
    {
      "key": "task-completion",
      "desc": "工具调用连续失败。",
      "source": "错误",
      "frequency": 0,
      "severity": "high",
      "attribution": "Skill 缺少超时处理。"
    }
  ],
  "problemCounts": {
    "total": 1,
    "error": 0,
    "eval": 0
  },
  "trend": {
    "granularity": "hour",
    "buckets": [
      {
        "bucket_ts": "2026-05-12T09:00:00.000Z",
        "n_traces": 0,
        "composite": 0,
        "errorCount": 0
      }
    ]
  },
  "meta": {
    "from": "2026-05-12T08:30:00.000Z",
    "to": "2026-05-12T09:10:00.000Z",
    "n": 0,
    "empty": true,
    "lowSample": true
  }
}
```

### 属性

- `composite` (object)，必填 — 综合质量得分。
  - `score` (number)，必填，范围 0 到 100 — 得分。
  - `status` (enum)，必填，取值 `"达标"`、`"关注"`、`"异常"` — 状态。
  - `capped` (boolean)，必填 — 综合得分是否因高优先级问题被封顶。
  - `p0` (`QualityTierScore`)
  - `p1` (`QualityTierScore`)
  - `p2` (`QualityTierScore`)
  - `cappedReason` (string) — 封顶原因。
- `dimensions` (object)，必填 — 各维度的质量得分。
  - `process` ([QualityDimension](#qualitydimension质量维度对象))，必填
  - `cost` ([QualityDimension](#qualitydimension质量维度对象))，必填 — 模型成本，单位为美元。
  - `error` ([QualityDimension](#qualitydimension质量维度对象))，必填 — 错误信息。
- `problems` (array of [QualityProblem](#qualityproblem质量问题对象))，必填 — 问题列表。
- `errorNodeDistribution` (array of object) — 错误按节点分布的统计列表。
  - 每一项：
    - `node` (`QualityErrorNode`)，必填
    - `count` (integer)，必填，最小 0 — 数量。
    - `pct` (number)，必填，范围 0 到 100 — 占比百分数，范围 0 至 100。
- `problemCounts` (object)，必填 — 问题数量统计。
  - `total` (integer)，必填，最小 0 — 总数。
  - `error` (integer)，必填，最小 0 — 错误信息。
  - `errorEvents` (integer)，最小 0 — 报告范围内实际观测到的错误事件数。
  - `eval` (integer)，必填，最小 0 — 来自评测的问题数。
- `trend` (object)，必填 — 按时间桶统计的趋势。
  - `granularity` (enum)，必填，取值 `"hour"`、`"day"`、`"week"` — 时间桶粒度：`hour` 小时，`day` 天，`week` 周。
  - `buckets` (array of [QualityTrendBucket](#qualitytrendbucket质量趋势分桶对象))，必填 — 时间桶列表。
- `meta` (object)，必填 — 报告的统计范围信息。
  - `from` (string)，必填，format date-time — 开始时间，包含边界。
  - `to` (string)，必填，format date-time — 结束时间，不含边界。
  - `n` (integer)，必填，最小 0 — 纳入统计的 Trace 数量。
  - `empty` (boolean)，必填 — 统计范围内是否没有数据。
  - `lowSample` (boolean)，必填 — 样本量是否偏低。
  - `truncated` (boolean) — 数据是否因超出上限而被截断。

## QualityTrendBucket（质量趋势分桶对象）

```json
{
  "bucket_ts": "2026-05-12T09:00:00.000Z",
  "n_traces": 0,
  "composite": 0,
  "errorCount": 0
}
```

### 属性

- `bucket_ts` (string)，必填，format date-time — 时间桶的起始时间。
- `n_traces` (integer)，必填，最小 0 — 该时间桶内的 Trace 数量。
- `composite` (number)，必填，范围 0 到 100 — 综合质量得分。
- `errorCount` (integer)，必填，最小 0 — 该时间桶内的错误数。
- `ratios` (object，值为 number) — 按时间桶聚合的百分制指标，无有效样本时为 null
- `percentiles` (object，值为 object) — 有有效样本的指标分位数，时延单位为毫秒
  - 每一项：
    - `p50` (number)，必填 — 该指标的第 50 百分位；时延类指标单位为毫秒。
    - `p90` (number)，必填 — 该指标的第 90 百分位；时延类指标单位为毫秒。
    - `p95` (number)，必填 — 该指标的第 95 百分位；时延类指标单位为毫秒。
- `anomaly` (boolean) — 该时间桶是否被判定为异常。
- `lowConfidence` (boolean) — 该时间桶的样本量是否不足以置信。

## QualityExecution（质量执行记录对象）

```json
{
  "id": "1",
  "traceId": "a1b2c3d4e5f60718293a4b5c6d7e8f90",
  "timestamp": "2026-05-12T09:00:00.000Z",
  "query": "检查订单路由规则",
  "tool_call_count": 0,
  "llm_call_count": 0,
  "tool_call_error_count": 0,
  "quality_score": 0,
  "tokens": 0,
  "latency": 0,
  "cost": 0
}
```

### 属性

- `id` (string)，必填 — 执行编号。
- `traceId` (string) — 可以打开的观测 Trace 标识
- `timestamp` (string)，必填，format date-time — 执行开始时间。
- `query` (string)，可为 null — 该次执行的输入。
- `tool_call_count` (integer)，必填，最小 0 — 工具调用次数。
- `llm_call_count` (integer)，必填，最小 0 — 模型调用次数。
- `tool_call_error_count` (integer)，必填，最小 0 — 工具调用出错次数。
- `securityHit` (boolean) — 是否在已归档的执行证据中命中质量报告的安全护栏规则。
- `quality_score` (number)，必填，范围 0 到 100，可为 null — 质量得分，范围 0 至 100；无法计算时为 `null`。
- `tokens` (number)，必填，最小 0，可为 null — 消耗的 Token 总量；没有记录时为 `null`。
- `latency` (number)，必填，最小 0，可为 null — 毫秒
- `cost` (number)，必填，最小 0，可为 null — 模型成本，单位为美元。

## QualityExecutions（质量执行明细对象）

```json
{
  "records": [
    {
      "id": "1",
      "traceId": "a1b2c3d4e5f60718293a4b5c6d7e8f90",
      "timestamp": "2026-05-12T09:00:00.000Z",
      "query": "检查订单路由规则",
      "tool_call_count": 0,
      "llm_call_count": 0,
      "tool_call_error_count": 0,
      "quality_score": 0,
      "tokens": 0,
      "latency": 0,
      "cost": 0
    }
  ],
  "total": 1
}
```

### 属性

- `records` (array of [QualityExecution](#qualityexecution质量执行记录对象))，必填 — 执行记录列表。
- `total` (integer)，必填，最小 0 — 记录总数。

## 端点

### 查询质量监控筛选项

`GET /v1/projects/{projectId}/evaluation/quality/agents`

按已认证主体返回项目内可见的 Agent 和 Skill。

#### 参数

- `projectId` (string)，路径，必填，匹配 `^[A-Za-z0-9_-]{1,128}$` — 项目编号。

#### 返回

- `200` — 成功
  返回一个 [QualityOptions](#qualityoptions质量监控筛选项对象) 对象。
- 失败时返回 [ApiError](../conventions.md#apierror错误对象)：
  - `400` — 请求参数有误
  - `401` — 凭据无效
  - `403` — 权限不足
  - `503` — 分析服务暂不可用

#### 示例

```sh
curl "https://<平台地址>/v1/projects/default/evaluation/quality/agents"
  -H "Authorization: Bearer <项目令牌>"
```

响应：

```json
{
  "agents": [
    {
      "name": "订单路由评测",
      "platform": "opencode"
    }
  ],
  "skills": [
    "order-routing"
  ]
}
```

### 读取选定 Agent 的质量报告

`GET /v1/projects/{projectId}/evaluation/quality/report`

在项目和主体授权范围内聚合过程、成本和错误维度。报告返回实际使用的时间区间，以供执行明细使用。

#### 参数

- `projectId` (string)，路径，必填，匹配 `^[A-Za-z0-9_-]{1,128}$` — 项目编号。
- `agent` (string)，查询，必填，范围 1 到 256 个字符 — Agent 名称。
- `skill` (string)，查询，范围 1 到 256 个字符 — Skill 名称。
- `window` (enum)，查询，取值 `"1d"`、`"1w"`、`"1m"`，默认 `"1w"` — 统计时间窗口：`1d` 近 1 天，`1w` 近 1 周，`1m` 近 1 月。

#### 返回

- `200` — 成功
  返回一个 [QualityReport](#qualityreport质量报告对象) 对象。
- 失败时返回 [ApiError](../conventions.md#apierror错误对象)：
  - `400` — 请求参数有误
  - `401` — 凭据无效
  - `403` — 权限不足
  - `503` — 分析服务暂不可用

#### 示例

```sh
curl "https://<平台地址>/v1/projects/default/evaluation/quality/report?agent=order-agent&skill=order-routing&window=1w"
  -H "Authorization: Bearer <项目令牌>"
```

响应：

```json
{
  "composite": {
    "score": 85.5,
    "status": "达标",
    "capped": true
  },
  "dimensions": {
    "process": {
      "score": 85.5,
      "status": "达标",
      "coverage": 0,
      "n": 0,
      "metrics": [
        {
          "key": "task-completion",
          "label": "订单路由",
          "priority": "P0",
          "score": 85.5,
          "coverage": 0,
          "n": 0,
          "note": "第三个稳定版本"
        }
      ]
    },
    "cost": {
      "score": 85.5,
      "status": "达标",
      "coverage": 0,
      "n": 0,
      "metrics": [
        {
          "key": "task-completion",
          "label": "订单路由",
          "priority": "P0",
          "score": 85.5,
          "coverage": 0,
          "n": 0,
          "note": "第三个稳定版本"
        }
      ]
    },
    "error": {
      "score": 85.5,
      "status": "达标",
      "coverage": 0,
      "n": 0,
      "metrics": [
        {
          "key": "task-completion",
          "label": "订单路由",
          "priority": "P0",
          "score": 85.5,
          "coverage": 0,
          "n": 0,
          "note": "第三个稳定版本"
        }
      ]
    }
  },
  "problems": [
    {
      "key": "task-completion",
      "desc": "工具调用连续失败。",
      "source": "错误",
      "frequency": 0,
      "severity": "high",
      "attribution": "Skill 缺少超时处理。"
    }
  ],
  "problemCounts": {
    "total": 1,
    "error": 0,
    "eval": 0
  },
  "trend": {
    "granularity": "hour",
    "buckets": [
      {
        "bucket_ts": "2026-05-12T09:00:00.000Z",
        "n_traces": 0,
        "composite": 0,
        "errorCount": 0
      }
    ]
  },
  "meta": {
    "from": "2026-05-12T08:30:00.000Z",
    "to": "2026-05-12T09:10:00.000Z",
    "n": 0,
    "empty": true,
    "lowSample": true
  }
}
```

### 读取质量报告的执行明细

`GET /v1/projects/{projectId}/evaluation/quality/executions`

按报告或所选趋势桶的时间范围筛选。按执行时间降序及执行编号稳定排序。

#### 参数

- `projectId` (string)，路径，必填，匹配 `^[A-Za-z0-9_-]{1,128}$` — 项目编号。
- `agent` (string)，查询，必填，范围 1 到 256 个字符 — Agent 名称。
- `skill` (string)，查询，范围 1 到 256 个字符 — Skill 名称。
- `from` (string)，查询，必填，format date-time — 时间下界（含）
- `to` (string)，查询，必填，format date-time — 时间上界（不含）
- `page` (integer)，查询，最小 1，默认 `1` — 页码，从 1 开始。
- `pageSize` (integer)，查询，范围 1 到 100，默认 `20` — 每页条数。

#### 返回

- `200` — 成功
  返回一个 [QualityExecutions](#qualityexecutions质量执行明细对象) 对象。
- 失败时返回 [ApiError](../conventions.md#apierror错误对象)：
  - `400` — 请求参数有误
  - `401` — 凭据无效
  - `403` — 权限不足
  - `503` — 分析服务暂不可用

#### 示例

```sh
curl "https://<平台地址>/v1/projects/default/evaluation/quality/executions?agent=order-agent&skill=order-routing&from=2026-05-12T08%3A30%3A00.000Z&to=2026-05-12T09%3A10%3A00.000Z&page=1&pageSize=20"
  -H "Authorization: Bearer <项目令牌>"
```

响应：

```json
{
  "records": [
    {
      "id": "1",
      "traceId": "a1b2c3d4e5f60718293a4b5c6d7e8f90",
      "timestamp": "2026-05-12T09:00:00.000Z",
      "query": "检查订单路由规则",
      "tool_call_count": 0,
      "llm_call_count": 0,
      "tool_call_error_count": 0,
      "quality_score": 0,
      "tokens": 0,
      "latency": 0,
      "cost": 0
    }
  ],
  "total": 1
}
```
