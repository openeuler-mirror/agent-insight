# Interface: VerificationSettings

候选针对其来源实验进行验证的设置。

## Properties

### early

```ts
early: boolean;
```

为 `true` 时在达到 `goal` 后立即停止。

### goal

```ts
goal: number;
```

优化可以提前停止的通过率，单位为百分比。

### maxRounds

```ts
maxRounds: number;
```

优化的最大轮数。

### patience

```ts
patience: number;
```

连续多少轮没有改进后停止优化；0 表示不限制。

### protect

```ts
protect: boolean;
```

为 `true` 时，出现回退的轮次不会成为最佳轮次。

### scoreThreshold?

```ts
scoreThreshold?: number;
```

每个评估器的最低通过分（含）。新请求缺省为 80，只有旧版保存的计划会省略该字段。

### sources

```ts
sources: string[];
```

结果被验证的实验；必须恰好是候选的来源实验。

### traceTargets?

```ts
traceTargets?: TraceVerificationTarget[];
```

每个需要新 Trace 的实验对应一个目标。
