# Interface: OptimizationSession

一个优化会话及其消息、迭代草稿和诊断。

## Extends

- [`OptimizationSessionSummary`](OptimizationSessionSummary.md)

## Properties

### baseVersion

```ts
baseVersion: number;
```

优化开始时的版本。

#### Inherited from

[`OptimizationSessionSummary`](OptimizationSessionSummary.md).[`baseVersion`](OptimizationSessionSummary.md#baseversion)

### diagnosisRun?

```ts
diagnosisRun?: DiagnosisOptimizationRun;
```

目前不产出该字段。

### diagnosisSource?

```ts
diagnosisSource?: DiagnosisOptimizationSource;
```

优化所依据的诊断；会话有诊断时出现。

### id

```ts
id: string;
```

会话 id。

#### Inherited from

[`OptimizationSessionSummary`](OptimizationSessionSummary.md).[`id`](OptimizationSessionSummary.md#id)

### iterations

```ts
iterations: SkillIteration[];
```

优化运行产生的草稿。

### messages

```ts
messages: object[];
```

会话的消息，按顺序排列。

#### content

```ts
content: string;
```

消息的文本。

#### id

```ts
id: string;
```

消息 id。

#### role

```ts
role: "user" | "agent";
```

`user` 表示请求，`agent` 表示结果。

#### verification?

```ts
verification?: SkillDraftVerification;
```

该消息所报告的草稿的静态检查。

### skillName

```ts
skillName: string;
```

被优化的 Skill 名称。

#### Inherited from

[`OptimizationSessionSummary`](OptimizationSessionSummary.md).[`skillName`](OptimizationSessionSummary.md#skillname)

### title

```ts
title: string;
```

会话标题。

#### Inherited from

[`OptimizationSessionSummary`](OptimizationSessionSummary.md).[`title`](OptimizationSessionSummary.md#title)

### updatedAt

```ts
updatedAt: string;
```

最后修改时间，ISO 8601 字符串。

#### Inherited from

[`OptimizationSessionSummary`](OptimizationSessionSummary.md).[`updatedAt`](OptimizationSessionSummary.md#updatedat)
