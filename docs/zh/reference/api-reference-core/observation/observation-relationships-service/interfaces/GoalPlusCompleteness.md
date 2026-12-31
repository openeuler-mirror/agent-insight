# Interface: GoalPlusCompleteness

GoalPlus 目标投影所依据的观测数据的完整程度。

## Remarks

目标尚未收敛时 `status` 为 `collecting`，预期内容全部观测到后为 `complete`，仍有类别缺失时为 `partial`，无法读取来源 Schema 时为 `unsupported`。

## Properties

### contentFidelity

```ts
contentFidelity: string;
```

快照的内容模式为 `bounded` 或 `metadata-only`，两者不一致时为 `mixed`。

### expectedIterations

```ts
expectedIterations: number;
```

全部候选的迭代总数。

### expectedNativeExecutions

```ts
expectedNativeExecutions: number;
```

预期组成该目标的 Trace 数。

### linkedNativeExecutions

```ts
linkedNativeExecutions: number;
```

已链接到执行的预期 Trace 数。

### missingCategories

```ts
missingCategories: string[];
```

仍缺失的证据类别，已排序。

### observedIterations

```ts
observedIterations: number;
```

已收敛的迭代数。

### semanticCheckpointCaughtUp

```ts
semanticCheckpointCaughtUp: boolean;
```

语义扫描已追上目标快照时为 `true`。

### status

```ts
status: "complete" | "collecting" | "partial" | "unsupported";
```

观测的状态。

### timingFidelity

```ts
timingFidelity: string;
```

没有派生链接时为 `exact`，全部链接都是派生时为 `derived`，没有链接时为 `summary-only`，其余情况为 `mixed`。
