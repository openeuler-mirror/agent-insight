# Interface: GoalPlusDetail

GoalPlus 目标的投影，包含工作项、运行和 Trace 链接。

## Extends

- `GoalPlusHeader`

## Properties

### boundedGoal?

```ts
boundedGoal?: string | null;
```

#### Inherited from

`GoalPlusHeader.boundedGoal`

### completeness

```ts
completeness: GoalPlusCompleteness;
```

#### Inherited from

`GoalPlusHeader.completeness`

### currentRevision

```ts
currentRevision: number;
```

#### Inherited from

`GoalPlusHeader.currentRevision`

### finalChecks

```ts
finalChecks: unknown[];
```

快照中存储的目标最终检查。

### goalPlusId

```ts
goalPlusId: string;
```

#### Inherited from

`GoalPlusHeader.goalPlusId`

### links

```ts
links: GoalPlusTraceLink[];
```

主会话、工作项和最终检查的 Trace 链接。

### observedAt

```ts
observedAt: string;
```

#### Inherited from

`GoalPlusHeader.observedAt`

### phase

```ts
phase: string;
```

#### Inherited from

`GoalPlusHeader.phase`

### runs

```ts
runs: GoalPlusRun[];
```

目标的每次运行一项。

### status

```ts
status: string;
```

#### Inherited from

`GoalPlusHeader.status`

### workItems

```ts
workItems: GoalPlusWorkItem[];
```

目标的工作项。
