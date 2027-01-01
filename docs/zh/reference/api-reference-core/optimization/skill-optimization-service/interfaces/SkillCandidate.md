# Interface: SkillCandidate

对 Skill 的一项提议改动，发布前需要经过验证。

## Properties

### baseVersion

```ts
baseVersion: number;
```

候选所基于的 Skill 版本。

### canConfirmManually?

```ts
canConfirmManually?: boolean;
```

允许人工确认候选、无需复测时为 `true`。

### candidateVersionLabel

```ts
candidateVersionLabel: string;
```

候选版本的标签，例如 `v3-candidate`。

### canRetryVerification?

```ts
canRetryVerification?: boolean;
```

被中断的验证可以重新发起时为 `true`。

### createdAt?

```ts
createdAt?: string;
```

创建时间，ISO 8601 字符串。

### diff

```ts
diff: object[];
```

被改动的文件；只列出内容与基线不同的路径。

#### after?

```ts
after?: string;
```

#### before?

```ts
before?: string;
```

#### path

```ts
path: string;
```

### error?

```ts
error?: ApiError;
```

失败的优化或复测的错误。

### hasRetestableSource

```ts
hasRetestableSource: boolean;
```

候选有可供复测比较的来源实验时为 `true`。

### id

```ts
id: string;
```

候选的标识符。

### manuallyVerifiedAt?

```ts
manuallyVerifiedAt?: string;
```

人工确认的时间，ISO 8601 字符串。

### publishedVersion?

```ts
publishedVersion?: number;
```

候选发布时创建的版本。

### requiresTeamRetest?

```ts
requiresTeamRetest?: boolean;
```

候选由团队运行得出时为 `true`；从该候选复测或重试验证会以 `TEAM_RETEST_REQUIRED` 拒绝。

### retest?

```ts
retest?: CandidateRetest;
```

候选最近一次行为复测。

### sourceDiagnosisId?

```ts
sourceDiagnosisId?: string;
```

候选所来源的诊断。

### sourceExperimentId?

```ts
sourceExperimentId?: string;
```

产生来源 Trace 的实验。

### status

```ts
status: 
  | "pending_retest"
  | "retesting"
  | "retest_passed"
  | "retest_failed"
  | "manual_verified"
  | "published"
  | "abandoned"
  | "optimization_failed";
```

候选的状态；复测进行期间显示为派生状态 `retesting`。

### summary

```ts
summary: string;
```

改动的摘要。

### verification?

```ts
verification?: SkillDraftVerification;
```

候选草稿的静态检查。

### verificationMode?

```ts
verificationMode?: "platform" | "manual";
```

人工确认的候选为 `manual`，经实验验证的候选为 `platform`。

### workflow?

```ts
workflow?: ExperimentOptimization;
```

候选的优化轮次；基于实验的候选才有。
