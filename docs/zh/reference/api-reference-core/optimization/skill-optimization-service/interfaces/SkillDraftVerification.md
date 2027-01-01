# Interface: SkillDraftVerification

Skill 草稿静态检查的结果。

## Properties

### blockingFindings

```ts
blockingFindings: number;
```

静态检查发现的高严重级别问题数。

### missingReferences

```ts
missingReferences: string[];
```

`SKILL.md` 引用、但草稿中缺失的 `scripts/`、`references/` 或 `assets/` 下的路径。

### restoredPaths

```ts
restoredPaths: string[];
```

草稿遗漏、从基线补回的文件。
