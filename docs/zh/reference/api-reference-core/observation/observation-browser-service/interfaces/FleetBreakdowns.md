# Interface: FleetBreakdowns

集群在一个时间窗口内的详细分布。

## Properties

### agent

```ts
agent: object;
```

时间窗口内各 Agent 的统计。

#### callRank

```ts
callRank: object[];
```

按执行数降序排列的 Agent。

#### skillRank

```ts
skillRank: object[];
```

按加载过该 Skill 的执行数降序排列的 Skill。

#### tokenRank

```ts
tokenRank: object[];
```

按 token 数降序排列的 Agent。

#### trend

```ts
trend: object[];
```

各桶每个执行的平均工具数、模型数和步数；`avgSteps` 恒为 `null`。

#### unitTokenRank

```ts
unitTokenRank: object[];
```

按每个执行的平均 token 数降序排列的 Agent。

### model

```ts
model: object;
```

时间窗口内模型调用的统计。

#### box

```ts
box: object[];
```

各模型模型调用的延迟百分位，单位为毫秒。

#### callRank

```ts
callRank: object[];
```

按调用数降序排列的模型。

#### costRank

```ts
costRank: object[];
```

按成本降序排列的模型；不含没有上报成本的模型。

#### latRank

```ts
latRank: object[];
```

各模型模型调用的延迟；`coveredN` 是上报了时长的调用数，时间单位为毫秒。

#### pricingMissingModels

```ts
pricingMissingModels: string[];
```

存在未上报成本调用的模型。

#### tokenComp

```ts
tokenComp: object[];
```

各模型的输入和输出 token 数。

#### trend

```ts
trend: object[];
```

各桶的平均延迟（毫秒）和每秒 token 数；桶内没有样本时为 `null`。

### orchestration

```ts
orchestration: object;
```

时间窗口内的编排数据。

#### collab

```ts
collab: object;
```

由时间窗口内各协作图推导出的 Agent 之间的交接。

##### collab.edges

```ts
edges: object[];
```

从一个 Agent 到另一个 Agent 的交接；`weight` 是交接发生的次数。

##### collab.nodes

```ts
nodes: object[];
```

按交接次数降序排列的 Agent；`degree` 是该 Agent 的交接次数。

##### collab.traceCount

```ts
traceCount: number;
```

至少有一次交接的 Trace 数。

##### collab.truncated

```ts
truncated: boolean;
```

时间窗口内的 Trace 多于读取数量、协作图因此被截断时为 `true`。

#### complexityHist

```ts
complexityHist: CountBucket[];
```

执行的分布，桶为 `Single agent` 和 `Multiple agents`。

### performance

```ts
performance: object;
```

时间窗口内的延迟分布和上下文大小分布。

#### ctxHist

```ts
ctxHist: CountBucket[];
```

输入 token 的直方图，桶为 `<1000` 和 `1000+`。

#### latHist

```ts
latHist: CountBucket[];
```

延迟直方图，桶为 `<1s` 和 `1s+`。

#### latP50

```ts
latP50: number;
```

延迟的第 50 百分位，单位为秒。

#### latP95

```ts
latP95: number;
```

延迟的第 95 百分位，单位为秒。

#### slowTraces

```ts
slowTraces: SlowRun[];
```

时间窗口内最慢的六个执行。

### tool

```ts
tool: object;
```

时间窗口内工具调用的统计。

#### rank

```ts
rank: object[];
```

各工具的统计；`calls` 是列出的工具调用数，`coveredN` 是上报了时长的调用数，`successRate` 为百分数，时间单位为毫秒。

#### trend

```ts
trend: object[];
```

各桶的工具调用；`successRate` 为百分数，`avgMs` 的单位为毫秒。
