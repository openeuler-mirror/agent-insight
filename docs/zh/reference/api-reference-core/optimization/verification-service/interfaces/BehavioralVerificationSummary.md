# Interface: BehavioralVerificationSummary

行为验证的汇总结果。

## Properties

### baseMean

```ts
readonly baseMean: number | null;
```

已测量用例的基线平均分，保留一位小数；没有用例被测量时为 `null`。

### candMean

```ts
readonly candMean: number | null;
```

已测量用例的候选平均分，保留一位小数；没有用例被测量时为 `null`。

### delta

```ts
readonly delta: number | null;
```

`candMean` 减去 `baseMean`，保留一位小数；没有用例被测量时为 `null`。

### incomplete?

```ts
readonly incomplete?: string;
```

实际测量的用例少于预期时出现，并带有说明。

### measured

```ts
readonly measured: number;
```

在两个版本上都测量过的用例数。

### ok

```ts
readonly ok: boolean;
```

是否有任何已测量的用例出现回退或未达目标。发布前先检查是否完整。

### perCase

```ts
readonly perCase: readonly CaseVerdict[];
```

传入的每个判定。

### regressions

```ts
readonly regressions: readonly CaseVerdict[];
```

`delta` 小于零的已测量用例。

### reused

```ts
readonly reused: number;
```

复用而非重新测量的比较次数；缺省为零。

### targetFailures

```ts
readonly targetFailures: readonly CaseVerdict[];
```

`targetMet` 为 `false` 的已测量用例。
