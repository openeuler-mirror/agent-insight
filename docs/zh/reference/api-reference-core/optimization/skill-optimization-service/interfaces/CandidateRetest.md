# Interface: CandidateRetest

候选行为复测的结果。

## Properties

### candidateScore

```ts
candidateScore: number;
```

候选的得分；静态检查时取值 0 到 100。

### experimentId

```ts
experimentId: string | null;
```

重新执行测试用例的实验；没有来源实验的静态检查时为 `null`。

### passed

```ts
passed: boolean;
```

候选的得分不低于来源版本时为 `true`。

### sourceScore

```ts
sourceScore: number;
```

来源版本的得分；静态检查时取值 0 到 100。
