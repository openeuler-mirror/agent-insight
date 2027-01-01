# Interface: FleetAgent

一个 Agent 在一个时间窗口内的数据。

## Properties

### currency

```ts
currency: string;
```

成本字段的币种代码；`USD`。

### errTypes

```ts
errTypes: object;
```

各工具的失败调用数；`judge` 恒为空。

#### judge

```ts
judge: CountBucket[];
```

#### tool

```ts
tool: CountBucket[];
```

### found

```ts
found: boolean;
```

该 Agent 在时间窗口内没有执行时为 `false`。

### name

```ts
name: string;
```

查询所用的 Agent 名称。

### slowTraces

```ts
slowTraces: SlowRun[];
```

该 Agent 在时间窗口内最慢的六个执行。

### stats

```ts
stats: object;
```

该 Agent 的关键指标；`successRate` 和 `toolErrorRate` 为百分数，`p95Latency` 的单位为秒。

#### cost

```ts
cost: number;
```

#### llmCalls

```ts
llmCalls: number;
```

#### p95Latency

```ts
p95Latency: number;
```

#### successRate

```ts
successRate: number;
```

#### toolCalls

```ts
toolCalls: number;
```

#### toolErrorRate

```ts
toolErrorRate: number;
```

#### totalTokens

```ts
totalTokens: number;
```

#### traces

```ts
traces: number;
```

### toolMix

```ts
toolMix: object[];
```

各工具的调用数；`errN` 是失败的调用数。

#### calls

```ts
calls: number;
```

#### errN

```ts
errN: number;
```

#### tool

```ts
tool: string;
```

### topModels

```ts
topModels: object[];
```

按调用数降序排列的模型；`tokens` 是输入与输出 token 数之和。

#### calls

```ts
calls: number;
```

#### model

```ts
model: string;
```

#### tokens

```ts
tokens: number;
```

### trend

```ts
trend: object[];
```

时间窗口内各桶的数据；`latencyP95` 的单位为秒，桶为空时 `avgTools` 和 `avgModels` 为 `null`。

#### avgModels

```ts
avgModels: number | null;
```

#### avgSteps

```ts
avgSteps: number | null;
```

#### avgTools

```ts
avgTools: number | null;
```

#### calls

```ts
calls: number;
```

#### cost

```ts
cost: number;
```

#### label

```ts
label: string;
```

#### latencyP95

```ts
latencyP95: number;
```

#### tokens

```ts
tokens: number;
```
