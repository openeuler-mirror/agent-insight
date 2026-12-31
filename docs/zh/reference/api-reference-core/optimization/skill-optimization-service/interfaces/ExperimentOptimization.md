# Interface: ExperimentOptimization

候选在多轮验证中的优化过程。

## Properties

### bestRound?

```ts
bestRound?: number;
```

最佳轮次的序号；没有合格的轮次时缺省。

### current?

```ts
current?: object;
```

正在进行的轮次，以及它已经启动的实验。

#### ids

```ts
ids: string[];
```

#### round

```ts
round: number;
```

### points

```ts
points: SourceFinding[];
```

优化所处理的发现。

### rounds

```ts
rounds: VerificationRound[];
```

已完成的轮次。

### settings?

```ts
settings?: VerificationSettings;
```

验证的设置；请求验证后出现。

### stop?

```ts
stop?: "stalled" | "limit" | "goal";
```

优化停止的原因：轮次用完为 `limit`，达到目标为 `goal`，耐心轮次耗尽为 `stalled`。
