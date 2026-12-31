# Interface: OptimizationPlan

优化所提议改动的计划。

## Properties

### id

```ts
id: string;
```

计划的标识符。

### items

```ts
items: PlanItem[];
```

按顺序排列的计划改动。

### status

```ts
status: "applied" | "draft";
```

计划执行后为 `applied`。
