# Interface: TeamOptimizationPlan

从团队运行的诊断发起的 Skill 优化计划。

## Remarks

调用方：`apps/server/src/controllers/optimization/skill-optimization.ts`，通过 `SkillOptimizationService.listTeamPlans` 调用。

## Properties

### id

```ts
id: string;
```

计划的标识符。

### name

```ts
name: string;
```

计划所优化的 Skill 名称。

### selection

```ts
selection: DiagnosisFindingSelection;
```

计划处理的发现及其遵守的约束。

### skill

```ts
skill: SkillReference;
```

已存储的 Skill 基线。

### updatedAt

```ts
updatedAt: string;
```

最后更新时间，ISO 8601 字符串。

### version

```ts
version: number;
```

计划的起始 Skill 版本。
