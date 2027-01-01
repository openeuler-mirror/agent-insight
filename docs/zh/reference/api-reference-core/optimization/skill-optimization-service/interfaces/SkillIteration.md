# Interface: SkillIteration

优化运行产生的一份草稿。

## Extends

- [`SkillDraft`](SkillDraft.md)

## Properties

### appliedPlanItemIds?

```ts
appliedPlanItemIds?: string[];
```

目前没有实现读取或写入该字段。

#### Inherited from

[`SkillDraft`](SkillDraft.md).[`appliedPlanItemIds`](SkillDraft.md#appliedplanitemids)

### draftNumber

```ts
draftNumber: number;
```

迭代序号，从 1 开始。

### files

```ts
files: SkillFiles;
```

草稿的完整文件集。

#### Inherited from

[`SkillDraft`](SkillDraft.md).[`files`](SkillDraft.md#files)

### resolvedIssueIds?

```ts
resolvedIssueIds?: string[];
```

目前没有实现读取或写入该字段。

#### Inherited from

[`SkillDraft`](SkillDraft.md).[`resolvedIssueIds`](SkillDraft.md#resolvedissueids)

### summary

```ts
summary: string;
```

改动的摘要；最多 1024 个字符。

#### Inherited from

[`SkillDraft`](SkillDraft.md).[`summary`](SkillDraft.md#summary)
