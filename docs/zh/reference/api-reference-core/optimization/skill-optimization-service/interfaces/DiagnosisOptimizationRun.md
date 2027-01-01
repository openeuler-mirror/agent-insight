# Interface: DiagnosisOptimizationRun

把诊断转化为 Skill 候选的后台运行。

## Properties

### candidateId?

```ts
candidateId?: string;
```

该运行产生的候选。

### error?

```ts
error?: ApiError;
```

失败运行的错误。

### events

```ts
events: DiagnosisOptimizationEvent[];
```

按顺序排列的运行事件；最多 2048 条。

### id

```ts
id: string;
```

运行的 id。

### state

```ts
state: "failed" | "succeeded" | "running" | "queued" | "cancelled";
```

运行的状态；`queued` 和 `running` 是过渡状态。
