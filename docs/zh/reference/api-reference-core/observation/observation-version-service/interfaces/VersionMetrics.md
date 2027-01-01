# Interface: VersionMetrics

一组执行的汇总指标。

## Properties

### avgCost

```ts
avgCost: number | null;
```

平均成本；没有执行上报成本时为 `null`。

### avgTokens

```ts
avgTokens: number | null;
```

平均 token 数；没有执行上报 token 时为 `null`。

### p95LatencySec

```ts
p95LatencySec: number | null;
```

延迟的第 95 百分位，单位为秒；没有执行上报延迟时为 `null`。

### runSuccessRate

```ts
runSuccessRate: number | null;
```

Trace 成功的执行所占的比例；取值 0 到 1，没有执行时为 `null`。

### taskCompletionScoreAvg

```ts
taskCompletionScoreAvg: number | null;
```

已评分执行的平均答案分数；没有执行被评分时为 `null`。

### taskCompletionScoreCoverage

```ts
taskCompletionScoreCoverage: number;
```

有分数的执行所占的比例；取值 0 到 1。

### traceCount

```ts
traceCount: number;
```

执行数。
