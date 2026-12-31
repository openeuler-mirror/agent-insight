# 项目指标看板

## FleetMetrics（项目指标对象）

```json
{
  "traces": 128,
  "successRate": 96.9,
  "p95Latency": 42.5,
  "activeAgents": 6,
  "activeModels": 3,
  "toolCalls": 1536,
  "toolErrorRate": 2.1,
  "llmCalls": 640,
  "totalTokens": 2048000,
  "inputTokens": 1638400,
  "outputTokens": 409600,
  "totalCost": 12.48,
  "cacheHitRate": 0,
  "cacheSavedUsd": 0
}
```

### 属性

- `traces` (integer)，必填，最小 0 — 时间窗口内的 Trace 数量。
- `successRate` (number)，必填，范围 0 到 100 — 执行成功的数量占执行总数的百分数，数值范围 0 至 100。
- `p95Latency` (number)，必填，最小 0 — 秒
- `activeAgents` (integer)，必填，最小 0 — 有执行记录的 Agent 数量。
- `activeModels` (integer)，必填，最小 0 — 有调用记录的模型数量。
- `toolCalls` (integer)，必填，最小 0 — 工具调用总次数。
- `toolErrorRate` (number)，必填，范围 0 到 100 — 工具调用出错的数量占工具调用总数的百分数，数值范围 0 至 100；没有工具调用时为 0。
- `llmCalls` (integer)，必填，最小 0 — 模型调用总次数。
- `totalTokens` (integer)，必填，最小 0 — 消耗的 Token 总量。
- `inputTokens` (integer)，必填，最小 0 — 输入 Token 总量。
- `outputTokens` (integer)，必填，最小 0 — 输出 Token 总量。
- `totalCost` (number)，必填，最小 0 — 模型成本合计，单位为美元。
- `cacheHitRate` (number)，必填，范围 0 到 100 — 缓存命中率的百分数，数值范围 0 至 100。当前尚未统计，固定为 0。
- `cacheSavedUsd` (number)，必填，最小 0 — 缓存节省的成本，单位为美元。当前尚未统计，固定为 0。

## FleetTrendBucket（指标趋势分桶对象）

```json
{
  "ts": "2026-05-12T09:00:00.000Z",
  "label": "05-12 09:00",
  "traces": 12,
  "success": 11,
  "fail": 1,
  "errorRate": 8.3,
  "latencyP50": 18.2,
  "latencyP95": 42.5,
  "latencyP99": 61.0,
  "totalTokens": 204800,
  "cost": 1.25,
  "inputTokens": 163840,
  "outputTokens": 40960,
  "avgTokens": 17066.7,
  "avgCost": 0.1,
  "modelTimeP50": 6.5,
  "modelTimeP95": 20.1,
  "modelTimeP99": 35.2,
  "overheadP50": 2.3,
  "overheadP95": 5.6,
  "overheadP99": 9.1,
  "concurrencyPeak": 3,
  "concurrencyAvg": 0.8
}
```

### 属性

- `ts` (string)，必填，format date-time — 时间桶的起始时间。
- `label` (string)，必填 — 时间桶的显示标签。
- `traces` (integer)，必填，最小 0 — 该时间桶内的 Trace 数量。
- `success` (integer)，必填，最小 0 — 执行成功的 Trace 数量。
- `fail` (integer)，必填，最小 0 — 执行失败的 Trace 数量。
- `errorRate` (number)，必填，范围 0 到 100 — 百分数，数值范围 0 至 100
- `latencyP50` (number)，必填，最小 0 — 执行耗时的第 50 百分位，单位为秒。
- `latencyP95` (number)，必填，最小 0 — 执行耗时的第 95 百分位，单位为秒。
- `latencyP99` (number)，必填，最小 0 — 执行耗时的第 99 百分位，单位为秒。
- `totalTokens` (integer)，必填，最小 0 — 该时间桶内消耗的 Token 总量。
- `cost` (number)，必填，最小 0 — 该时间桶内的模型成本，单位为美元。
- `inputTokens` (integer)，最小 0 — 该时间桶内的输入 Token 总量。
- `outputTokens` (integer)，最小 0 — 该时间桶内的输出 Token 总量。
- `avgTokens` (number)，最小 0 — 平均每个 Trace 消耗的 Token 数量。
- `avgCost` (number)，最小 0 — 平均每个 Trace 的模型成本，单位为美元。
- `modelTimeP50` (number)，最小 0，可为 null — 模型调用耗时的第 50 百分位，单位为秒。缺少计时数据时为 null。
- `modelTimeP95` (number)，最小 0，可为 null — 模型调用耗时的第 95 百分位，单位为秒。缺少计时数据时为 null。
- `modelTimeP99` (number)，最小 0，可为 null — 模型调用耗时的第 99 百分位，单位为秒。缺少计时数据时为 null。
- `overheadP50` (number)，最小 0，可为 null — 执行耗时扣除模型调用和工具调用耗时后，剩余耗时的第 50 百分位，单位为秒。缺少计时数据时为 null。
- `overheadP95` (number)，最小 0，可为 null — 执行耗时扣除模型调用和工具调用耗时后，剩余耗时的第 95 百分位，单位为秒。缺少计时数据时为 null。
- `overheadP99` (number)，最小 0，可为 null — 执行耗时扣除模型调用和工具调用耗时后，剩余耗时的第 99 百分位，单位为秒。缺少计时数据时为 null。
- `concurrencyPeak` (integer)，最小 0，可为 null — 该时间桶内同时执行的 Trace 峰值；无法计算时为 `null`。
- `concurrencyAvg` (number)，最小 0，可为 null — 该时间桶内的平均并发数；无法计算时为 `null`。

## FleetTrends（项目指标趋势对象）

```json
{
  "window": "1d",
  "granularity": "hour",
  "currency": "USD",
  "pricingMissingModels": [],
  "kpi": {
    "current": {
      "traces": 128,
      "successRate": 96.9,
      "p95Latency": 42.5,
      "activeAgents": 6,
      "activeModels": 3,
      "toolCalls": 1536,
      "toolErrorRate": 2.1,
      "llmCalls": 640,
      "totalTokens": 2048000,
      "inputTokens": 1638400,
      "outputTokens": 409600,
      "totalCost": 12.48,
      "cacheHitRate": 0,
      "cacheSavedUsd": 0
    },
    "previous": {
      "traces": 120,
      "successRate": 96.9,
      "p95Latency": 42.5,
      "activeAgents": 6,
      "activeModels": 3,
      "toolCalls": 1536,
      "toolErrorRate": 2.1,
      "llmCalls": 640,
      "totalTokens": 2048000,
      "inputTokens": 1638400,
      "outputTokens": 409600,
      "totalCost": 12.48,
      "cacheHitRate": 0,
      "cacheSavedUsd": 0
    }
  },
  "buckets": [
    {
      "ts": "2026-05-12T09:00:00.000Z",
      "label": "05-12 09:00",
      "traces": 12,
      "success": 11,
      "fail": 1,
      "errorRate": 8.3,
      "latencyP50": 18.2,
      "latencyP95": 42.5,
      "latencyP99": 61.0,
      "totalTokens": 204800,
      "cost": 1.25,
      "inputTokens": 163840,
      "outputTokens": 40960,
      "avgTokens": 17066.7,
      "avgCost": 0.1,
      "modelTimeP50": 6.5,
      "modelTimeP95": 20.1,
      "modelTimeP99": 35.2,
      "overheadP50": 2.3,
      "overheadP95": 5.6,
      "overheadP99": 9.1,
      "concurrencyPeak": 3,
      "concurrencyAvg": 0.8
    },
    {
      "ts": "2026-05-12T09:10:00.000Z",
      "label": "05-12 10:00",
      "traces": 14,
      "success": 11,
      "fail": 1,
      "errorRate": 8.3,
      "latencyP50": 18.2,
      "latencyP95": 42.5,
      "latencyP99": 61.0,
      "totalTokens": 204800,
      "cost": 1.25,
      "inputTokens": 163840,
      "outputTokens": 40960,
      "avgTokens": 17066.7,
      "avgCost": 0.1,
      "modelTimeP50": 6.5,
      "modelTimeP95": 20.1,
      "modelTimeP99": 35.2,
      "overheadP50": 2.3,
      "overheadP95": 5.6,
      "overheadP99": 9.1,
      "concurrencyPeak": 3,
      "concurrencyAvg": 0.8
    }
  ],
  "errorThreshold": 5
}
```

### 属性

- `window` (enum)，必填，取值 `"1d"`、`"1w"`、`"1m"` — 统计时间窗口：`1d` 最近 1 天，`1w` 最近 1 周，`1m` 最近 1 个月。
- `granularity` (enum)，必填，取值 `"hour"`、`"day"` — 时间桶粒度：`1d` 窗口按小时分桶，`1w` 和 `1m` 窗口按天分桶。
- `currency` (enum)，必填，取值 `"USD"` — 成本所用货币，固定为 `USD`。
- `pricingMissingModels` (array of string)，必填 — 缺少价格配置、未计入成本的模型列表。
- `kpi` (object)，必填 — 当前窗口与上一等长时段的汇总指标。
  - `current` ([FleetMetrics](#fleetmetrics项目指标对象))，必填
  - `previous` ([FleetMetrics](#fleetmetrics项目指标对象))，必填
- `buckets` (array of [FleetTrendBucket](#fleettrendbucket指标趋势分桶对象))，必填 — 按时间桶排列的趋势数据。
- `errorThreshold` (number)，范围 0 到 100 — 错误率参考线，单位为百分数

## FleetBreakdowns（项目指标分布对象）

```json
{
  "performance": {
    "latHist": [
      {
        "label": "<1s",
        "count": 110
      },
      {
        "label": "1s+",
        "count": 18
      }
    ],
    "latP50": 18.2,
    "latP95": 42.5,
    "ctxHist": [
      {
        "label": "<1000",
        "count": 96
      },
      {
        "label": "1000+",
        "count": 32
      }
    ],
    "slowTraces": [
      {
        "taskId": "task-1",
        "traceId": "a1b2c3d4e5f60718293a4b5c6d7e8f90",
        "executionId": "exec-1",
        "query": "检查订单路由规则",
        "latency": 61.0,
        "avgLlmMs": 2200.5,
        "ok": false
      }
    ]
  },
  "model": {
    "callRank": [
      {
        "model": "gpt-4o-mini",
        "calls": 640
      }
    ],
    "tokenComp": [
      {
        "model": "gpt-4o-mini",
        "input": 1638400,
        "output": 409600
      }
    ],
    "costRank": [
      {
        "model": "gpt-4o-mini",
        "cost": 12.48
      }
    ],
    "latRank": [
      {
        "model": "gpt-4o-mini",
        "calls": 640,
        "coveredN": 640,
        "avgMs": 1250.5,
        "p50Ms": 1100.2,
        "p95Ms": 3200.8,
        "p99Ms": 4800.1
      }
    ],
    "box": [
      {
        "model": "gpt-4o-mini",
        "p10": 800.1,
        "p25": 950.4,
        "p50": 1100.2,
        "p75": 1500.6,
        "p90": 2100.3
      }
    ],
    "trend": [
      {
        "label": "05-12 09:00",
        "avgMs": 1250.5,
        "tokPerSec": 85.4
      }
    ],
    "pricingMissingModels": [
      "custom-model"
    ]
  },
  "tool": {
    "trend": [
      {
        "label": "05-12 09:00",
        "calls": 320,
        "successRate": 98.4,
        "avgMs": 210.5
      }
    ],
    "rank": [
      {
        "tool": "read_file",
        "calls": 320,
        "coveredN": 320,
        "successRate": 98.4,
        "avgMs": 210.5,
        "p50Ms": 180.2,
        "p95Ms": 460.7,
        "p99Ms": 720.3
      }
    ]
  },
  "agent": {
    "trend": [
      {
        "label": "05-12 09:00",
        "avgTools": 12.0,
        "avgModels": 5.0,
        "avgSteps": 8.0
      }
    ],
    "tokenRank": [
      {
        "name": "order-agent",
        "tokens": 2048000
      }
    ],
    "callRank": [
      {
        "name": "order-agent",
        "traces": 128
      }
    ],
    "unitTokenRank": [
      {
        "name": "order-agent",
        "traces": 128,
        "avgTokens": 16000.0
      }
    ],
    "skillRank": [
      {
        "skill": "order-routing",
        "calls": 128
      }
    ]
  },
  "orchestration": {
    "complexityHist": [
      {
        "label": "Single agent",
        "count": 100
      },
      {
        "label": "Multiple agents",
        "count": 28
      }
    ],
    "collab": {
      "nodes": [
        {
          "id": "order-agent",
          "degree": 12
        },
        {
          "id": "inventory-agent",
          "degree": 7
        }
      ],
      "edges": [
        {
          "from": "order-agent",
          "to": "inventory-agent",
          "weight": 7
        }
      ],
      "traceCount": 28,
      "truncated": false
    }
  }
}
```

### 属性

- `performance` (object)，必填 — 耗时与上下文长度分布，以及近期慢 Trace。
  - `latHist` (array of object)，必填 — 执行耗时分布直方图。
    - 每一项：
      - `label` (string)，必填 — 耗时区间标签：`<1s` 为 1 秒以内，`1s+` 为 1 秒及以上。
      - `count` (number)，必填 — 落在该耗时区间的 Trace 数量。
  - `latP50` (number)，必填 — 执行耗时的第 50 百分位，单位为秒。
  - `latP95` (number)，必填 — 执行耗时的第 95 百分位，单位为秒。
  - `ctxHist` (array of object)，必填 — 输入 Token 数量分布直方图。
    - 每一项：
      - `label` (string)，必填 — 区间标签：`<1000` 为 1000 以内，`1000+` 为 1000 及以上。
      - `count` (number)，必填 — 落在该区间的 Trace 数量。
  - `slowTraces` (array of object)，必填 — 近期耗时最长的 Trace。
    - 每一项：
      - `taskId` (string)，必填 — 任务编号。
      - `traceId` (string) — Trace 编号；没有映射时省略。
      - `executionId` (string) — 执行编号。
      - `query` (string)，必填 — 用户输入。
      - `latency` (number)，必填 — 执行耗时，单位为秒。
      - `avgLlmMs` (number)，必填，可为 null — 平均每次模型调用的耗时，单位为毫秒；没有模型调用时为 `null`。
      - `ok` (boolean)，必填 — 执行是否成功。
- `model` (object)，必填 — 模型维度的调用、Token、成本与耗时分布。
  - `callRank` (array of object)，必填 — 按调用量排序的模型列表。
    - 每一项：
      - `model` (string)，必填 — 模型名称。
      - `calls` (number)，必填 — 模型调用次数。
  - `tokenComp` (array of object)，必填 — 各模型的输入、输出 Token 构成。
    - 每一项：
      - `model` (string)，必填 — 模型名称。
      - `input` (number)，必填 — 输入 Token 总量。
      - `output` (number)，必填 — 输出 Token 总量。
  - `costRank` (array of object)，必填 — 按成本排序的模型列表，不含缺少价格配置的模型。
    - 每一项：
      - `model` (string)，必填 — 模型名称。
      - `cost` (number)，必填 — 模型成本，单位为美元。
  - `latRank` (array of object)，必填 — 模型调用耗时排名。
    - 每一项：
      - `model` (string)，必填 — 模型名称。
      - `calls` (number)，必填 — 模型调用次数。
      - `coveredN` (number)，必填 — 参与耗时统计的调用次数。
      - `avgMs` (number)，必填，可为 null — 平均模型调用耗时，单位为毫秒；没有计时数据时为 `null`。
      - `p50Ms` (number)，必填，可为 null — 模型调用耗时的第 50 百分位，单位为毫秒；没有计时数据时为 `null`。
      - `p95Ms` (number)，必填，可为 null — 模型调用耗时的第 95 百分位，单位为毫秒；没有计时数据时为 `null`。
      - `p99Ms` (number)，必填，可为 null — 模型调用耗时的第 99 百分位，单位为毫秒；没有计时数据时为 `null`。
  - `box` (array of object)，必填 — 模型调用耗时的分位数，用于绘制箱线图。
    - 每一项：
      - `model` (string)，必填 — 模型名称。
      - `p10` (number)，必填，可为 null — 模型调用耗时的第 10 百分位，单位为毫秒；没有计时数据时为 `null`。
      - `p25` (number)，必填，可为 null — 模型调用耗时的第 25 百分位，单位为毫秒；没有计时数据时为 `null`。
      - `p50` (number)，必填，可为 null — 模型调用耗时的第 50 百分位，单位为毫秒；没有计时数据时为 `null`。
      - `p75` (number)，必填，可为 null — 模型调用耗时的第 75 百分位，单位为毫秒；没有计时数据时为 `null`。
      - `p90` (number)，必填，可为 null — 模型调用耗时的第 90 百分位，单位为毫秒；没有计时数据时为 `null`。
  - `trend` (array of object)，必填 — 按时间桶统计的模型调用耗时与生成速度。
    - 每一项：
      - `label` (string)，必填 — 时间桶的显示标签。
      - `avgMs` (number)，必填，可为 null — 该时间桶内的平均模型调用耗时，单位为毫秒；没有计时数据时为 `null`。
      - `tokPerSec` (number)，必填，可为 null — 该时间桶内的平均生成速度，单位为 Token 每秒；没有计时数据时为 `null`。
  - `pricingMissingModels` (array of string)，必填 — 缺少价格配置、未计入成本的模型列表。
- `tool` (object)，必填 — 工具维度的调用趋势与排名。
  - `trend` (array of object)，必填 — 按时间桶统计的工具调用趋势。
    - 每一项：
      - `label` (string)，必填 — 时间桶的显示标签。
      - `calls` (number)，必填 — 该时间桶内的工具调用次数。
      - `successRate` (number)，必填 — 该时间桶内工具调用的成功率百分数。
      - `avgMs` (number)，必填，可为 null — 该时间桶内的平均工具调用耗时，单位为毫秒；没有计时数据时为 `null`。
  - `rank` (array of object)，必填 — 按调用量排序的工具列表。
    - 每一项：
      - `tool` (string)，必填 — 工具名称。
      - `calls` (number)，必填 — 工具调用次数。
      - `coveredN` (number)，必填 — 参与耗时统计的调用次数。
      - `successRate` (number)，必填 — 工具调用的成功率百分数。
      - `avgMs` (number)，必填，可为 null — 平均工具调用耗时，单位为毫秒；没有计时数据时为 `null`。
      - `p50Ms` (number)，必填，可为 null — 工具调用耗时的第 50 百分位，单位为毫秒；没有计时数据时为 `null`。
      - `p95Ms` (number)，必填，可为 null — 工具调用耗时的第 95 百分位，单位为毫秒；没有计时数据时为 `null`。
      - `p99Ms` (number)，必填，可为 null — 工具调用耗时的第 99 百分位，单位为毫秒；没有计时数据时为 `null`。
- `agent` (object)，必填 — Agent 维度的行为趋势与排名。
  - `trend` (array of object)，必填 — 按时间桶统计的 Agent 行为趋势。
    - 每一项：
      - `label` (string)，必填 — 时间桶的显示标签。
      - `avgTools` (number)，必填 — 平均每个 Trace 的工具调用次数。
      - `avgModels` (number)，必填 — 平均每个 Trace 的模型调用次数。
      - `avgSteps` (number)，必填，可为 null — 平均每个 Trace 的步骤数。当前尚未统计，固定为 `null`。
  - `tokenRank` (array of object)，必填 — 按 Token 消耗排序的 Agent 列表。
    - 每一项：
      - `name` (string)，必填 — Agent 名称。
      - `tokens` (number)，必填 — Token 消耗总量。
  - `callRank` (array of object)，必填 — 按 Trace 数量排序的 Agent 列表。
    - 每一项：
      - `name` (string)，必填 — Agent 名称。
      - `traces` (number)，必填 — Trace 数量。
  - `unitTokenRank` (array of object)，必填 — 按单个 Trace 平均 Token 消耗排序的 Agent 列表。
    - 每一项：
      - `name` (string)，必填 — Agent 名称。
      - `traces` (number)，必填 — Trace 数量。
      - `avgTokens` (number)，必填 — 单个 Trace 的平均 Token 消耗。
  - `skillRank` (array of object)，必填 — 按调用次数排序的 Skill 列表。
    - 每一项：
      - `skill` (string)，必填 — Skill 名称。
      - `calls` (number)，必填 — 包含该 Skill 的 Trace 数量。
- `orchestration` (object)，必填 — 多 Agent 编排结构分布。
  - `complexityHist` (array of object)，必填 — 按参与 Agent 数量划分的 Trace 分布。
    - 每一项：
      - `label` (string)，必填 — 分类标签：`Single agent` 为单 Agent，`Multiple agents` 为多 Agent。
      - `count` (number)，必填 — 该分类下的 Trace 数量。
  - `collab` (object)，必填 — Agent 之间的协作关系图。
    - `nodes` (array of object)，必填 — 协作图中的节点，按关联数量降序最多保留 40 个。
      - 每一项：
        - `id` (string)，必填 — 节点标识，即 Agent 名称。
        - `degree` (number)，必填 — 与该 Agent 建立协作关系的 Agent 数量。
    - `edges` (array of object)，必填 — 协作图中的边。
      - 每一项：
        - `from` (string)，必填 — 发起方 Agent 名称。
        - `to` (string)，必填 — 接收方 Agent 名称。
        - `weight` (number)，必填 — 两 Agent 之间协作出现的次数。
    - `traceCount` (integer)，必填，最小 0 — 参与协作统计的 Trace 数量。
    - `truncated` (boolean)，必填 — 节点是否因超出上限而被截断。

## FleetReliability（项目可靠性指标对象）

```json
{
  "filters": {
    "platforms": [
      "opencode"
    ],
    "agents": [
      "order-agent"
    ]
  },
  "kpi": {
    "totalTraces": 128,
    "faultTraces": 6,
    "faultRate": 4.7,
    "recoveredTraces": 4,
    "recoveryRate": 66.7,
    "unrecoveredTraces": 2
  },
  "trend": [
    {
      "label": "05-12 09:00",
      "faults": 2,
      "recovered": 1
    },
    {
      "label": "05-12 10:00",
      "faults": 4,
      "recovered": 3
    }
  ],
  "severity": [
    {
      "label": "high",
      "count": 2
    },
    {
      "label": "low",
      "count": 4
    }
  ],
  "modes": [
    {
      "kind": "tool-timeout",
      "total": 4,
      "recovered": 3,
      "unrecovered": 1
    }
  ],
  "agents": [
    {
      "name": "order-agent",
      "platform": "opencode",
      "traces": 128,
      "faults": 6,
      "faultRate": 4.7,
      "recoveryRate": 66.7
    }
  ],
  "failureSupplement": {
    "failAgents": [
      {
        "name": "order-agent",
        "total": 128,
        "fail": 3,
        "errorRate": 2.3
      }
    ],
    "errTypes": {
      "tool": [
        {
          "label": "read_file",
          "count": 2
        }
      ],
      "judge": []
    }
  },
  "recentFaultTraces": [
    {
      "taskId": "task-1",
      "executionId": "exec-1",
      "traceId": "a1b2c3d4e5f60718293a4b5c6d7e8f90",
      "agent": "order-agent",
      "platform": "opencode",
      "faultMode": "tool-timeout",
      "recoveryStatus": "recovered",
      "ts": "2026-05-12T09:10:00.000Z"
    }
  ]
}
```

### 属性

- `filters` (object)，必填 — 本次统计实际生效的筛选项。
  - `platforms` (array of string)，必填 — 时间窗口内出现过的运行平台列表。
  - `agents` (array of string)，必填 — 时间窗口内出现过的 Agent 名称列表。
- `kpi` (object)，必填 — 可靠性汇总指标。
  - `totalTraces` (number)，必填 — 时间窗口内的 Trace 数量。
  - `faultTraces` (number)，必填 — 检测到故障的 Trace 数量。
  - `faultRate` (number)，必填 — 故障率百分数。
  - `recoveredTraces` (number)，必填 — 已恢复的故障 Trace 数量。
  - `recoveryRate` (number)，必填 — 恢复率百分数，即已恢复故障占故障 Trace 的比例。
  - `unrecoveredTraces` (number)，必填 — 未恢复的故障 Trace 数量。
- `trend` (array of object)，必填 — 按时间桶统计的故障与恢复趋势。
  - 每一项：
    - `label` (string)，必填 — 时间桶的显示标签。
    - `faults` (number)，必填 — 该时间桶内检测到故障的 Trace 数量。
    - `recovered` (number)，必填 — 该时间桶内恢复的 Trace 数量。
- `severity` (array of object)，必填 — 按严重级别统计的故障分布。
  - 每一项：
    - `label` (string)，必填 — 严重级别。
    - `count` (number)，必填 — 该级别下的故障 Trace 数量。
- `modes` (array of object)，必填 — 按故障模式统计的恢复情况。
  - 每一项：
    - `kind` (string)，必填 — 故障模式。
    - `total` (number)，必填 — 该故障模式的 Trace 数量。
    - `recovered` (number)，必填 — 已恢复的 Trace 数量。
    - `unrecovered` (number)，必填 — 未恢复的 Trace 数量。
- `agents` (array of object)，必填 — 按 Agent 统计的可靠性指标。
  - 每一项：
    - `name` (string)，必填 — Agent 名称。
    - `platform` (string)，必填 — 运行平台。
    - `traces` (number)，必填 — 该 Agent 的 Trace 数量。
    - `faults` (number)，必填 — 检测到故障的 Trace 数量。
    - `faultRate` (number)，必填 — 故障率百分数。
    - `recoveryRate` (number)，必填 — 恢复率百分数。
- `failureSupplement` (object)，必填 — 执行失败与错误类型的补充统计。
  - `failAgents` (array of object)，必填 — 存在失败执行的 Agent 列表。
    - 每一项：
      - `name` (string)，必填 — Agent 名称。
      - `total` (number)，必填 — 该 Agent 的 Trace 数量。
      - `fail` (number)，必填 — 执行失败的 Trace 数量。
      - `errorRate` (number)，必填 — 失败率百分数。
  - `errTypes` (object)，必填 — 按来源分类的错误统计：`tool` 为工具调用错误，`judge` 为评审错误。
    - `tool` (array of object)，必填 — 工具调用错误列表。
      - 每一项：
        - `label` (string)，必填 — 工具名称。
        - `count` (number)，必填 — 该工具的调用出错次数。
    - `judge` (array of object)，必填 — 评审错误列表。
      - 每一项：
        - `label` (string)，必填 — 评审错误类型。
        - `count` (number)，必填 — 该类型的错误次数。
- `recentFaultTraces` (array of object)，必填 — 近期的故障 Trace 列表。
  - 每一项：
    - `taskId` (string)，必填 — 任务编号。
    - `executionId` (string)，必填 — 执行编号。
    - `traceId` (string) — Trace 编号；没有映射时省略。
    - `agent` (string)，必填 — Agent 名称。
    - `platform` (string)，必填 — 运行平台。
    - `faultMode` (string)，必填 — 故障模式。
    - `recoveryStatus` (enum)，必填，取值 `"recovered"`、`"unrecovered"` — 恢复状态：`recovered` 已恢复，`unrecovered` 未恢复。
    - `ts` (string)，必填，format date-time — 故障发生时间。

## FleetAgent（Agent 运行指标对象）

```json
{
  "name": "order-agent",
  "found": true,
  "currency": "USD",
  "stats": {
    "traces": 128,
    "successRate": 96.9,
    "totalTokens": 2048000,
    "p95Latency": 42.5,
    "cost": 12.48,
    "toolCalls": 1536,
    "toolErrorRate": 2.1,
    "llmCalls": 640
  },
  "trend": [
    {
      "label": "05-12 09:00",
      "calls": 12,
      "tokens": 204800,
      "latencyP95": 42.5,
      "cost": 1.25,
      "avgTools": 12.0,
      "avgModels": 5.0,
      "avgSteps": 8.0
    }
  ],
  "topModels": [
    {
      "model": "gpt-4o-mini",
      "calls": 640,
      "tokens": 2048000
    }
  ],
  "toolMix": [
    {
      "tool": "read_file",
      "calls": 320,
      "errN": 5
    }
  ],
  "errTypes": {
    "tool": [
      {
        "label": "read_file",
        "count": 5
      }
    ],
    "judge": []
  },
  "slowTraces": [
    {
      "taskId": "task-1",
      "traceId": "a1b2c3d4e5f60718293a4b5c6d7e8f90",
      "executionId": "exec-1",
      "query": "检查订单路由规则",
      "latency": 61.0,
      "avgLlmMs": 2200.5,
      "ok": false
    }
  ]
}
```

### 属性

- `name` (string)，必填 — Agent 名称。
- `found` (boolean)，必填 — 时间窗口内是否存在该 Agent 的执行记录。
- `currency` (string)，必填 — 成本所用货币，固定为 `USD`。
- `stats` (object)，必填 — 时间窗口内的汇总指标。
  - `traces` (number)，必填 — Trace 数量。
  - `successRate` (number)，必填 — 成功率百分数。
  - `totalTokens` (number)，必填 — Token 消耗总量。
  - `p95Latency` (number)，必填 — 执行耗时的第 95 百分位，单位为秒。
  - `cost` (number)，必填 — 模型成本，单位为美元。
  - `toolCalls` (number)，必填 — 工具调用次数。
  - `toolErrorRate` (number)，必填 — 工具调用出错率百分数。
  - `llmCalls` (number)，必填 — 模型调用次数。
- `trend` (array of object)，必填 — 按时间桶统计的趋势。
  - 每一项：
    - `label` (string)，必填 — 时间桶的显示标签。
    - `calls` (number)，必填 — 该时间桶内的 Trace 数量。
    - `tokens` (number)，必填 — 该时间桶内消耗的 Token 总量。
    - `latencyP95` (number)，必填 — 执行耗时的第 95 百分位，单位为秒。
    - `cost` (number)，必填 — 该时间桶内的模型成本，单位为美元。
    - `avgTools` (number)，必填，可为 null — 平均每个 Trace 的工具调用次数；没有记录时为 `null`。
    - `avgModels` (number)，必填，可为 null — 平均每个 Trace 的模型调用次数；没有记录时为 `null`。
    - `avgSteps` (number)，必填，可为 null — 平均每个 Trace 的步骤数。当前尚未统计，固定为 `null`。
- `topModels` (array of object)，必填 — 调用量最高的模型列表。
  - 每一项：
    - `model` (string)，必填 — 模型名称。
    - `calls` (number)，必填 — 调用次数。
    - `tokens` (number)，必填 — 输入与输出 Token 总量。
- `toolMix` (array of object)，必填 — 工具调用构成。
  - 每一项：
    - `tool` (string)，必填 — 工具名称。
    - `calls` (number)，必填 — 调用次数。
    - `errN` (number)，必填 — 调用出错次数。
- `errTypes` (object)，必填 — 按来源分类的错误统计：`tool` 为工具调用错误，`judge` 为评审错误。
  - `tool` (array of object)，必填 — 工具调用错误列表。
    - 每一项：
      - `label` (string)，必填 — 工具名称。
      - `count` (number)，必填 — 该工具的调用出错次数。
  - `judge` (array of object)，必填 — 评审错误列表。
    - 每一项：
      - `label` (string)，必填 — 评审错误类型。
      - `count` (number)，必填 — 该类型的错误次数。
- `slowTraces` (array of object)，必填 — 近期耗时最长的 Trace。
  - 每一项：
    - `taskId` (string)，必填 — 任务编号。
    - `traceId` (string) — Trace 编号；没有映射时省略。
    - `executionId` (string) — 执行编号。
    - `query` (string)，必填 — 用户输入。
    - `latency` (number)，必填 — 执行耗时，单位为秒。
    - `avgLlmMs` (number)，必填，可为 null — 平均每次模型调用的耗时，单位为毫秒；没有模型调用时为 `null`。
    - `ok` (boolean)，必填 — 执行是否成功。

## 端点

### 查询项目系统指标与趋势

`GET /v1/projects/{projectId}/observation/fleet/trends`

基于调用者可见的项目 Trace 聚合。1d 使用小时分桶，1w 和 1m 使用天分桶。previous 为紧邻当前窗口的上一等长时段。

#### 参数

- `projectId` (string)，路径，必填，匹配 `^[A-Za-z0-9_-]{1,128}$` — 项目编号。
- `window` (enum)，查询，取值 `"1d"`、`"1w"`、`"1m"`，默认 `"1w"` — 统计时间窗口：`1d` 最近 1 天，`1w` 最近 1 周，`1m` 最近 1 个月。

#### 返回

- `200` — 成功
  返回一个 [FleetTrends](#fleettrends项目指标趋势对象) 对象。
- 失败时返回 [ApiError](../conventions.md#apierror错误对象)：
  - `400` — 请求参数有误
  - `401` — 凭据无效
  - `403` — 权限不足
  - `503` — 观测服务暂不可用

#### 示例

```sh
curl "https://<平台地址>/v1/projects/default/observation/fleet/trends?window=1d"
  -H "Authorization: Bearer <项目令牌>"
```

响应：

```json
{
  "window": "1d",
  "granularity": "hour",
  "currency": "USD",
  "pricingMissingModels": [],
  "kpi": {
    "current": {
      "traces": 128,
      "successRate": 96.9,
      "p95Latency": 42.5,
      "activeAgents": 6,
      "activeModels": 3,
      "toolCalls": 1536,
      "toolErrorRate": 2.1,
      "llmCalls": 640,
      "totalTokens": 2048000,
      "inputTokens": 1638400,
      "outputTokens": 409600,
      "totalCost": 12.48,
      "cacheHitRate": 0,
      "cacheSavedUsd": 0
    },
    "previous": {
      "traces": 120,
      "successRate": 96.9,
      "p95Latency": 42.5,
      "activeAgents": 6,
      "activeModels": 3,
      "toolCalls": 1536,
      "toolErrorRate": 2.1,
      "llmCalls": 640,
      "totalTokens": 2048000,
      "inputTokens": 1638400,
      "outputTokens": 409600,
      "totalCost": 12.48,
      "cacheHitRate": 0,
      "cacheSavedUsd": 0
    }
  },
  "buckets": [
    {
      "ts": "2026-05-12T09:00:00.000Z",
      "label": "05-12 09:00",
      "traces": 12,
      "success": 11,
      "fail": 1,
      "errorRate": 8.3,
      "latencyP50": 18.2,
      "latencyP95": 42.5,
      "latencyP99": 61.0,
      "totalTokens": 204800,
      "cost": 1.25,
      "inputTokens": 163840,
      "outputTokens": 40960,
      "avgTokens": 17066.7,
      "avgCost": 0.1,
      "modelTimeP50": 6.5,
      "modelTimeP95": 20.1,
      "modelTimeP99": 35.2,
      "overheadP50": 2.3,
      "overheadP95": 5.6,
      "overheadP99": 9.1,
      "concurrencyPeak": 3,
      "concurrencyAvg": 0.8
    },
    {
      "ts": "2026-05-12T09:10:00.000Z",
      "label": "05-12 10:00",
      "traces": 14,
      "success": 11,
      "fail": 1,
      "errorRate": 8.3,
      "latencyP50": 18.2,
      "latencyP95": 42.5,
      "latencyP99": 61.0,
      "totalTokens": 204800,
      "cost": 1.25,
      "inputTokens": 163840,
      "outputTokens": 40960,
      "avgTokens": 17066.7,
      "avgCost": 0.1,
      "modelTimeP50": 6.5,
      "modelTimeP95": 20.1,
      "modelTimeP99": 35.2,
      "overheadP50": 2.3,
      "overheadP95": 5.6,
      "overheadP99": 9.1,
      "concurrencyPeak": 3,
      "concurrencyAvg": 0.8
    }
  ],
  "errorThreshold": 5
}
```

### 查询性能、模型、工具、Agent 及编排分布

`GET /v1/projects/{projectId}/observation/fleet/breakdowns`

查询性能、模型、工具、Agent 及编排分布。

#### 参数

- `projectId` (string)，路径，必填，最小 1 个字符 — 项目编号。
- `window` (enum)，查询，必填，取值 `"1d"`、`"1w"`、`"1m"` — 统计时间窗口：`1d` 最近 1 天，`1w` 最近 1 周，`1m` 最近 1 个月。

#### 返回

- `200` — 查询性能、模型、工具、Agent 及编排分布
  返回一个 [FleetBreakdowns](#fleetbreakdowns项目指标分布对象) 对象。
- 失败时返回 [ApiError](../conventions.md#apierror错误对象)：
  - 错误响应的状态码分类见[REST API 通用约定](../conventions.md#状态码与错误分类)。

#### 示例

```sh
curl "https://<平台地址>/v1/projects/default/observation/fleet/breakdowns?window=1d"
  -H "Authorization: Bearer <项目令牌>"
```

响应：

```json
{
  "performance": {
    "latHist": [
      {
        "label": "<1s",
        "count": 110
      },
      {
        "label": "1s+",
        "count": 18
      }
    ],
    "latP50": 18.2,
    "latP95": 42.5,
    "ctxHist": [
      {
        "label": "<1000",
        "count": 96
      },
      {
        "label": "1000+",
        "count": 32
      }
    ],
    "slowTraces": [
      {
        "taskId": "task-1",
        "traceId": "a1b2c3d4e5f60718293a4b5c6d7e8f90",
        "executionId": "exec-1",
        "query": "检查订单路由规则",
        "latency": 61.0,
        "avgLlmMs": 2200.5,
        "ok": false
      }
    ]
  },
  "model": {
    "callRank": [
      {
        "model": "gpt-4o-mini",
        "calls": 640
      }
    ],
    "tokenComp": [
      {
        "model": "gpt-4o-mini",
        "input": 1638400,
        "output": 409600
      }
    ],
    "costRank": [
      {
        "model": "gpt-4o-mini",
        "cost": 12.48
      }
    ],
    "latRank": [
      {
        "model": "gpt-4o-mini",
        "calls": 640,
        "coveredN": 640,
        "avgMs": 1250.5,
        "p50Ms": 1100.2,
        "p95Ms": 3200.8,
        "p99Ms": 4800.1
      }
    ],
    "box": [
      {
        "model": "gpt-4o-mini",
        "p10": 800.1,
        "p25": 950.4,
        "p50": 1100.2,
        "p75": 1500.6,
        "p90": 2100.3
      }
    ],
    "trend": [
      {
        "label": "05-12 09:00",
        "avgMs": 1250.5,
        "tokPerSec": 85.4
      }
    ],
    "pricingMissingModels": [
      "custom-model"
    ]
  },
  "tool": {
    "trend": [
      {
        "label": "05-12 09:00",
        "calls": 320,
        "successRate": 98.4,
        "avgMs": 210.5
      }
    ],
    "rank": [
      {
        "tool": "read_file",
        "calls": 320,
        "coveredN": 320,
        "successRate": 98.4,
        "avgMs": 210.5,
        "p50Ms": 180.2,
        "p95Ms": 460.7,
        "p99Ms": 720.3
      }
    ]
  },
  "agent": {
    "trend": [
      {
        "label": "05-12 09:00",
        "avgTools": 12.0,
        "avgModels": 5.0,
        "avgSteps": 8.0
      }
    ],
    "tokenRank": [
      {
        "name": "order-agent",
        "tokens": 2048000
      }
    ],
    "callRank": [
      {
        "name": "order-agent",
        "traces": 128
      }
    ],
    "unitTokenRank": [
      {
        "name": "order-agent",
        "traces": 128,
        "avgTokens": 16000.0
      }
    ],
    "skillRank": [
      {
        "skill": "order-routing",
        "calls": 128
      }
    ]
  },
  "orchestration": {
    "complexityHist": [
      {
        "label": "Single agent",
        "count": 100
      },
      {
        "label": "Multiple agents",
        "count": 28
      }
    ],
    "collab": {
      "nodes": [
        {
          "id": "order-agent",
          "degree": 12
        },
        {
          "id": "inventory-agent",
          "degree": 7
        }
      ],
      "edges": [
        {
          "from": "order-agent",
          "to": "inventory-agent",
          "weight": 7
        }
      ],
      "traceCount": 28,
      "truncated": false
    }
  }
}
```

### 查询可靠性指标和异常 Trace

`GET /v1/projects/{projectId}/observation/fleet/reliability`

查询可靠性指标和异常 Trace。

#### 参数

- `projectId` (string)，路径，必填，最小 1 个字符 — 项目编号。
- `window` (enum)，查询，必填，取值 `"1d"`、`"1w"`、`"1m"` — 统计时间窗口：`1d` 最近 1 天，`1w` 最近 1 周，`1m` 最近 1 个月。
- `platform` (string)，查询 — 按 Agent 运行平台筛选，例如 `opencode`。
- `agent` (string)，查询 — 按 Agent 名称筛选。

#### 返回

- `200` — 查询可靠性指标和异常 Trace
  返回一个 [FleetReliability](#fleetreliability项目可靠性指标对象) 对象。
- 失败时返回 [ApiError](../conventions.md#apierror错误对象)：
  - 错误响应的状态码分类见[REST API 通用约定](../conventions.md#状态码与错误分类)。

#### 示例

```sh
curl "https://<平台地址>/v1/projects/default/observation/fleet/reliability?window=1d&platform=opencode&agent=order-agent"
  -H "Authorization: Bearer <项目令牌>"
```

响应：

```json
{
  "filters": {
    "platforms": [
      "opencode"
    ],
    "agents": [
      "order-agent"
    ]
  },
  "kpi": {
    "totalTraces": 128,
    "faultTraces": 6,
    "faultRate": 4.7,
    "recoveredTraces": 4,
    "recoveryRate": 66.7,
    "unrecoveredTraces": 2
  },
  "trend": [
    {
      "label": "05-12 09:00",
      "faults": 2,
      "recovered": 1
    },
    {
      "label": "05-12 10:00",
      "faults": 4,
      "recovered": 3
    }
  ],
  "severity": [
    {
      "label": "high",
      "count": 2
    },
    {
      "label": "low",
      "count": 4
    }
  ],
  "modes": [
    {
      "kind": "tool-timeout",
      "total": 4,
      "recovered": 3,
      "unrecovered": 1
    }
  ],
  "agents": [
    {
      "name": "order-agent",
      "platform": "opencode",
      "traces": 128,
      "faults": 6,
      "faultRate": 4.7,
      "recoveryRate": 66.7
    }
  ],
  "failureSupplement": {
    "failAgents": [
      {
        "name": "order-agent",
        "total": 128,
        "fail": 3,
        "errorRate": 2.3
      }
    ],
    "errTypes": {
      "tool": [
        {
          "label": "read_file",
          "count": 2
        }
      ],
      "judge": []
    }
  },
  "recentFaultTraces": [
    {
      "taskId": "task-1",
      "executionId": "exec-1",
      "traceId": "a1b2c3d4e5f60718293a4b5c6d7e8f90",
      "agent": "order-agent",
      "platform": "opencode",
      "faultMode": "tool-timeout",
      "recoveryStatus": "recovered",
      "ts": "2026-05-12T09:10:00.000Z"
    }
  ]
}
```

### 查询 Agent 运行指标和慢 Trace

`GET /v1/projects/{projectId}/observation/fleet/agent`

查询指定 Agent 运行指标和近期慢 Trace。

#### 参数

- `projectId` (string)，路径，必填，最小 1 个字符 — 项目编号。
- `window` (enum)，查询，必填，取值 `"1d"`、`"1w"`、`"1m"` — 统计时间窗口：`1d` 最近 1 天，`1w` 最近 1 周，`1m` 最近 1 个月。
- `name` (string)，查询，必填，最小 1 个字符 — Agent 名称。

#### 返回

- `200` — 查询指定 Agent 运行指标和近期慢 Trace
  返回一个 [FleetAgent](#fleetagentagent-运行指标对象) 对象。
- 失败时返回 [ApiError](../conventions.md#apierror错误对象)：
  - 错误响应的状态码分类见[REST API 通用约定](../conventions.md#状态码与错误分类)。

#### 示例

```sh
curl "https://<平台地址>/v1/projects/default/observation/fleet/agent?window=1d&name=order-agent"
  -H "Authorization: Bearer <项目令牌>"
```

响应：

```json
{
  "name": "order-agent",
  "found": true,
  "currency": "USD",
  "stats": {
    "traces": 128,
    "successRate": 96.9,
    "totalTokens": 2048000,
    "p95Latency": 42.5,
    "cost": 12.48,
    "toolCalls": 1536,
    "toolErrorRate": 2.1,
    "llmCalls": 640
  },
  "trend": [
    {
      "label": "05-12 09:00",
      "calls": 12,
      "tokens": 204800,
      "latencyP95": 42.5,
      "cost": 1.25,
      "avgTools": 12.0,
      "avgModels": 5.0,
      "avgSteps": 8.0
    }
  ],
  "topModels": [
    {
      "model": "gpt-4o-mini",
      "calls": 640,
      "tokens": 2048000
    }
  ],
  "toolMix": [
    {
      "tool": "read_file",
      "calls": 320,
      "errN": 5
    }
  ],
  "errTypes": {
    "tool": [
      {
        "label": "read_file",
        "count": 5
      }
    ],
    "judge": []
  },
  "slowTraces": [
    {
      "taskId": "task-1",
      "traceId": "a1b2c3d4e5f60718293a4b5c6d7e8f90",
      "executionId": "exec-1",
      "query": "检查订单路由规则",
      "latency": 61.0,
      "avgLlmMs": 2200.5,
      "ok": false
    }
  ]
}
```
