# Interface: EnterpriseSkillSync

一次企业 Skill 同步的结果。

## Properties

### failedCount

```ts
failedCount: number;
```

失败的 Skill 数。

### results

```ts
results: (
  | {
  skillName: string;
  success: true;
  version: number;
}
  | {
  error: {
     code: string;
     error_id: string;
     message: string;
     request_id: string;
     retryable: boolean;
  };
  skillName: string;
  success: false;
})[];
```

每个 Skill 一项：成功时为新版本号，失败时为错误。

### successCount

```ts
successCount: number;
```

已存储或内容未变化的 Skill 数。

### totalSkills

```ts
totalSkills: number;
```

企业来源提供的 Skill 数。
