# Interface: GeneratorPublication

把会话发布为 Skill 的结果。

## Properties

### isNewSkill

```ts
isNewSkill: boolean;
```

发布之前该 Skill 不存在时为 `true`。

### skill

```ts
skill: object;
```

被发布的 Skill；其名称由会话标题和会话 id 派生。

#### name

```ts
name: string;
```

### version

```ts
version: object;
```

发布时创建的版本。

#### version

```ts
version: number;
```
