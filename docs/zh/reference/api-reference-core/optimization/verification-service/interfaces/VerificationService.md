# Interface: VerificationService

汇总 Skill 候选的行为验证结果。

## Remarks

调用方：本仓库的生产代码目前不调用它，只有单元测试使用。

## Methods

### summarizeBehavior()

```ts
summarizeBehavior(
   perCase, 
   expected, 
   reused?
): BehavioralVerificationSummary;
```

汇总一次行为验证的各项判定。

#### Parameters

##### perCase

readonly [`CaseVerdict`](CaseVerdict.md)[]

各个测试用例的判定。

##### expected

`number`

验证计划测量的测试用例数。

##### reused?

`number`

复用而非重新测量的比较次数；缺省时为零。

#### Returns

[`BehavioralVerificationSummary`](BehavioralVerificationSummary.md)

汇总结果；没有用例回退且没有用例未达目标时 `ok` 为 `true`，与 `incomplete` 无关。

#### Example

```ts
import type { VerificationService } from './verification-service';

declare const service: VerificationService;

const summary = service.summarizeBehavior([
  { caseId: 'case-1', base: 0.6, cand: 0.9, delta: 0.3, reason: 'improved' },
], 2, 1);
console.log(summary.ok, summary.incomplete);
```
