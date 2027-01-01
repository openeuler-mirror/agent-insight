# Interface: FleetMetrics

一组执行的关键指标。

## Properties

### activeAgents

```ts
activeAgents: number;
```

去重后的 Agent 数。

### activeModels

```ts
activeModels: number;
```

去重后的模型数。

### cacheHitRate

```ts
cacheHitRate: number;
```

目前恒为 `0`。

### cacheSavedUsd

```ts
cacheSavedUsd: number;
```

目前恒为 `0`。

### inputTokens

```ts
inputTokens: number;
```

模型输入的 token 数。

### llmCalls

```ts
llmCalls: number;
```

模型调用次数。

### outputTokens

```ts
outputTokens: number;
```

模型输出的 token 数。

### p95Latency

```ts
p95Latency: number;
```

延迟的第 95 百分位，单位为秒。

### successRate

```ts
successRate: number;
```

Trace 成功的执行所占的比例，百分数。

### toolCalls

```ts
toolCalls: number;
```

工具调用次数。

### toolErrorRate

```ts
toolErrorRate: number;
```

失败工具调用所占的比例，百分数。

### totalCost

```ts
totalCost: number;
```

上报成本之和。

### totalTokens

```ts
totalTokens: number;
```

token 总数。

### traces

```ts
traces: number;
```

执行数。
