# Interface: SkillSummary

Skill 库中的一个 Skill 及其全部版本。

## Properties

### activeVersion

```ts
activeVersion: number;
```

读取方未指定版本时得到的版本。

### canManage

```ts
canManage: boolean;
```

目前恒为 `true`；没有实现返回 `false`。

### category

```ts
category: string;
```

来自 `SKILL.md` frontmatter 的分类；frontmatter 中没有时为 `general`。

### description

```ts
description: string;
```

来自 `SKILL.md` frontmatter 的描述；frontmatter 中没有时为名称。

### isUploaded

```ts
isUploaded: boolean;
```

Skill 的启用标志；为 `false` 时该 Skill 不再出现在设备同步清单中。

### name

```ts
name: string;
```

Skill 名称。

### versions

```ts
versions: SkillVersionSummary[];
```

该 Skill 的全部版本，最新的在前。
