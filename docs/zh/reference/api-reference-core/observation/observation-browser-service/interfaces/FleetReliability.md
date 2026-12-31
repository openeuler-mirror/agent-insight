# Interface: FleetReliability

集群在一个时间窗口内的故障与恢复数据。

## Properties

### agents

```ts
agents: object[];
```

各 Agent 的故障与恢复数据；`faultRate` 和 `recoveryRate` 为百分数。

#### faultRate

```ts
faultRate: number;
```

#### faults

```ts
faults: number;
```

#### name

```ts
name: string;
```

#### platform

```ts
platform: string;
```

#### recoveryRate

```ts
recoveryRate: number;
```

#### traces

```ts
traces: number;
```

### failureSupplement

```ts
failureSupplement: object;
```

不属于 RAS 故障的失败。

#### errTypes

```ts
errTypes: object;
```

各工具的失败调用数；`judge` 恒为空。

##### errTypes.judge

```ts
judge: CountBucket[];
```

##### errTypes.tool

```ts
tool: CountBucket[];
```

#### failAgents

```ts
failAgents: object[];
```

至少有一次失败执行的 Agent；`errorRate` 为百分数。

### filters

```ts
filters: object;
```

应用任何筛选之前，时间窗口内出现的平台和 Agent。

#### agents

```ts
agents: string[];
```

#### platforms

```ts
platforms: string[];
```

### kpi

```ts
kpi: object;
```

时间窗口内的故障与恢复计数；`faultRate` 和 `recoveryRate` 为百分数。

#### faultRate

```ts
faultRate: number;
```

#### faultTraces

```ts
faultTraces: number;
```

#### recoveredTraces

```ts
recoveredTraces: number;
```

#### recoveryRate

```ts
recoveryRate: number;
```

#### totalTraces

```ts
totalTraces: number;
```

#### unrecoveredTraces

```ts
unrecoveredTraces: number;
```

### modes

```ts
modes: object[];
```

各故障类型的故障数及恢复数。

#### kind

```ts
kind: string;
```

#### recovered

```ts
recovered: number;
```

#### total

```ts
total: number;
```

#### unrecovered

```ts
unrecovered: number;
```

### recentFaultTraces

```ts
recentFaultTraces: object[];
```

最近出现故障的执行。

#### agent

```ts
agent: string;
```

运行该执行的 Agent。

#### executionId

```ts
executionId: string;
```

出现故障的执行。

#### faultMode

```ts
faultMode: string;
```

故障类型。

#### platform

```ts
platform: string;
```

上报该执行的平台。

#### recoveryStatus

```ts
recoveryStatus: "recovered" | "unrecovered";
```

上报了恢复时为 `recovered`；否则为 `unrecovered`。

#### taskId

```ts
taskId: string;
```

执行所属的任务；没有上报时为执行 id。

#### traceId?

```ts
traceId?: string;
```

包含该执行的 Trace。

#### ts

```ts
ts: string;
```

执行的开始时间，ISO 8601 字符串。

### severity

```ts
severity: CountBucket[];
```

各上报严重级别的故障数。

### trend

```ts
trend: object[];
```

时间窗口内各桶的故障数与恢复数。

#### faults

```ts
faults: number;
```

#### label

```ts
label: string;
```

#### recovered

```ts
recovered: number;
```
