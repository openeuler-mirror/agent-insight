# Interface: FleetTrends

集群在一个时间窗口内的趋势。

## Properties

### buckets

```ts
buckets: object[];
```

时间窗口内每小时或每天一项。

#### avgCost?

```ts
avgCost?: number;
```

桶内每个执行的平均成本。

#### avgTokens?

```ts
avgTokens?: number;
```

桶内每个执行的平均 token 数。

#### concurrencyAvg?

```ts
concurrencyAvg?: number | null;
```

桶内同时运行的执行数的平均值；桶为空时为 `null`。

#### concurrencyPeak?

```ts
concurrencyPeak?: number | null;
```

桶内同时运行的执行数的峰值；桶为空时为 `null`。

#### cost

```ts
cost: number;
```

桶内上报成本之和。

#### errorRate

```ts
errorRate: number;
```

桶内失败执行所占的比例，百分数。

#### fail

```ts
fail: number;
```

桶内 Trace 失败、被中断或超时的执行数。

#### inputTokens?

```ts
inputTokens?: number;
```

桶内的输入 token 数。

#### label

```ts
label: string;
```

小时桶为 `HH:MM`，天桶为 `YYYY-MM-DD`。

#### latencyP50

```ts
latencyP50: number;
```

桶内延迟的第 50 百分位，单位为秒。

#### latencyP95

```ts
latencyP95: number;
```

桶内延迟的第 95 百分位，单位为秒。

#### latencyP99

```ts
latencyP99: number;
```

桶内延迟的第 99 百分位，单位为秒。

#### modelTimeP50?

```ts
modelTimeP50?: number | null;
```

桶内模型时间的第 50 百分位，单位为秒；没有执行上报时为 `null`。

#### modelTimeP95?

```ts
modelTimeP95?: number | null;
```

桶内模型时间的第 95 百分位，单位为秒；没有执行上报时为 `null`。

#### modelTimeP99?

```ts
modelTimeP99?: number | null;
```

桶内模型时间的第 99 百分位，单位为秒；没有执行上报时为 `null`。

#### outputTokens?

```ts
outputTokens?: number;
```

桶内的输出 token 数。

#### overheadP50?

```ts
overheadP50?: number | null;
```

桶内模型和工具调用之外时间的第 50 百分位，单位为秒；无法计算时为 `null`。

#### overheadP95?

```ts
overheadP95?: number | null;
```

桶内模型和工具调用之外时间的第 95 百分位，单位为秒；无法计算时为 `null`。

#### overheadP99?

```ts
overheadP99?: number | null;
```

桶内模型和工具调用之外时间的第 99 百分位，单位为秒；无法计算时为 `null`。

#### success

```ts
success: number;
```

桶内 Trace 成功的执行数。

#### totalTokens

```ts
totalTokens: number;
```

桶内的 token 总数。

#### traces

```ts
traces: number;
```

桶内的执行数。

#### ts

```ts
ts: string;
```

桶的起点时间，ISO 8601 UTC 字符串。

### currency

```ts
currency: string;
```

成本字段的币种代码；`USD`。

### errorThreshold?

```ts
errorThreshold?: number;
```

趋势图的错误率阈值；目前为 `5`。

### granularity

```ts
granularity: "day" | "hour";
```

`1d` 为 `hour`；`1w` 和 `1m` 为 `day`。

### kpi

```ts
kpi: object;
```

本时间窗口以及前一个时间窗口的关键指标。

#### current

```ts
current: FleetMetrics;
```

本时间窗口的指标。

#### previous

```ts
previous: FleetMetrics;
```

前面等长时间窗口的指标。

### pricingMissingModels

```ts
pricingMissingModels: string[];
```

没有定价的模型；目前恒为空。

### window

```ts
window: FleetWindow;
```

被分析的时间窗口。
