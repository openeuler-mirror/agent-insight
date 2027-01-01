# Type Alias: SkillRetestPlan

```ts
type SkillRetestPlan = object & (
  | {
  evidence: object[];
  mode: "score_only";
}
  | {
  executionTarget: string;
  mode: "execute_then_score";
});
```

候选复测的计划。

## Type Declaration

### dataset

```ts
dataset: SkillReference;
```

用于比较两个版本的测试用例。

### evaluators

```ts
evaluators: object[];
```

为输出评分的评估器；带配置的评估器会被拒绝。

## Remarks

`score_only` 只对给定证据中的输出评分，不执行任何内容；`execute_then_score` 先在给定设备上重新执行两个版本，再评分。
