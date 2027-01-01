# Type Alias: PlanItemUpdate

```ts
type PlanItemUpdate = object;
```

可以应用到计划项上的改动。

## Remarks

目前没有实现读取或写入该字段。

## Properties

### conflictResolution?

```ts
conflictResolution?: string;
```

与该计划项相关的冲突是如何解决的。

### route?

```ts
route?: "core" | "reference" | "backlog";
```

计划项的新去向。

### status?

```ts
status?: "pending" | "dismissed" | "deferred";
```

计划项的新状态。
