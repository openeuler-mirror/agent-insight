# Interface: PlanItem

优化计划中的一项计划改动。

## Properties

### id

```ts
id: string;
```

计划项的标识符。

### rank

```ts
rank: number;
```

该计划项在计划中的位置。

### rationale?

```ts
rationale?: string;
```

提出该改动的原因。

### route

```ts
route: NonNullable<"core" | "reference" | "backlog" | undefined>;
```

改动的归属：`core`、`reference` 或 `backlog`。

### sourceFinding?

```ts
sourceFinding?: DiagnosisOptimizationFinding;
```

引出该计划项的发现。

### status

```ts
status: 
  | NonNullable<"pending" | "dismissed" | "deferred" | undefined>
  | "applied";
```

计划项的状态；`applied` 表示改动已执行。

### targetFile?

```ts
targetFile?: string | null;
```

改动所针对的文件；不针对单个文件时为 `null`。

### title

```ts
title: string;
```

计划改动的标题。
