# Interface: CaseVerdict

## Properties

### base

```ts
readonly base: number | null;
```

该用例在基线上的得分；该用例没有在基线上测量时为 `null`。

### cand

```ts
readonly cand: number | null;
```

该用例在候选上的得分；该用例没有在候选上测量时为 `null`。

### caseId

```ts
readonly caseId: string;
```

判定所属的测试用例。

### delta

```ts
readonly delta: number | null;
```

候选相对于基线的分数变化。

### reason

```ts
readonly reason: string;
```

判定的说明。

### targetMet?

```ts
readonly targetMet?: boolean;
```

用例未达到目标时为 `false`；用例达到目标或没有目标时缺省。
