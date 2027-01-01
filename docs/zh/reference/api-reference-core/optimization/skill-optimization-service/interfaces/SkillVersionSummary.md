# Interface: SkillVersionSummary

Skill 的一个已存储版本。

## Properties

### changeLog?

```ts
changeLog?: string;
```

存储该版本时给出的变更记录；没有给出时缺省。

### createdAt

```ts
createdAt: string;
```

创建时间，ISO 8601 UTC 字符串。

### externalVerification?

```ts
externalVerification?: ExternalSkillVerification;
```

外部验证的状态；版本不需要外部验证时缺省。

### optimizationVerification?

```ts
optimizationVerification?: "platform" | "manual";
```

为由优化候选发布的版本设置：人工确认的候选为 `manual`，经平台验证的候选为 `platform`。

### version

```ts
version: number;
```

版本号；Skill 的第一个版本为 1。
