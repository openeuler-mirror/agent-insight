# Interface: ObservationDashboard

观测范围内执行的总览数据。

## Properties

### agents

```ts
readonly agents: object[];
```

观测范围内有执行的 Agent。

#### calls

```ts
calls: number;
```

该 Agent 的执行数。

#### name

```ts
name: string;
```

Agent 名称。

#### p95ms

```ts
p95ms: number;
```

该 Agent 延迟的第 95 百分位，单位为毫秒。

#### platform

```ts
platform: string;
```

最近一次执行的平台。

#### status

```ts
status: "error" | "idle" | "running";
```

`running`、`idle` 或 `error`。

#### successRate

```ts
successRate: number;
```

该 Agent 的成功率，百分数。

### alerts

```ts
readonly alerts: object[];
```

最近失败的执行。

#### agent

```ts
agent: string;
```

失败的 Agent。

#### cta

```ts
cta: string;
```

链接的文案。

#### desc

```ts
desc: string;
```

告警的描述。

#### href

```ts
href: string;
```

相关页面的路径。

#### id

```ts
id: number;
```

告警在列表中的位置。

#### level

```ts
level: "error" | "warn";
```

`error`；目前不产出 `warn`。

### availablePlatforms

```ts
readonly availablePlatforms: string[];
```

观测范围内出现过的去重平台。

### health

```ts
readonly health: object;
```

观测范围内执行的健康度数据。

#### avgLatency?

```ts
avgLatency?: number;
```

今日延迟的平均值，单位为毫秒。

#### onlineAgents

```ts
onlineAgents: number;
```

最近一小时内有过执行的 Agent。

#### p95Latency

```ts
p95Latency: number;
```

今日延迟的第 95 百分位，单位为毫秒。

#### successRate1h

```ts
successRate1h: number | null;
```

最近一小时的成功率，百分数；该时段没有执行时为 `null`。

#### todayCalls

```ts
todayCalls: number;
```

当前 UTC 日零点以来的执行数。

#### todayCost

```ts
todayCost: number;
```

今日上报成本之和。

#### totalAgents

```ts
totalAgents: number;
```

观测范围内有执行的去重 Agent 数。

#### yesterdayCalls

```ts
yesterdayCalls: number;
```

前一个 UTC 日的执行数。

### recent

```ts
readonly recent: object[];
```

最近的执行。

#### href

```ts
href: string;
```

相关页面的路径。

#### icon

```ts
icon: string;
```

结果的标记。

#### text

```ts
text: string;
```

执行的输入或执行 id。

#### time

```ts
time: string;
```

执行的开始时间，ISO 8601 字符串。

### trend

```ts
readonly trend: object[];
```

最近七天的每日调用数。

#### calls

```ts
calls: number;
```

当天的执行数。

#### day

```ts
day: string;
```

日期，UTC 时区的 `YYYY-MM-DD`。

#### success

```ts
success: number;
```

当天 Trace 成功的执行数。
