# Type Alias: ExternalSkillVerification

```ts
type ExternalSkillVerification = 
  | {
  status: "pending";
}
  | {
  note?: string;
  status: ExternalVerificationResult;
  verifiedAt: string;
  verifiedBy: string;
};
```

Skill 版本的外部验证状态。

## Remarks

`{ status: 'pending' }` 成员表示等待外部验证的版本。
记录结果后出现另一个成员：`verifiedAt` 是 ISO 8601 UTC 字符串，`verifiedBy` 是记录结果的主体，`note` 只在给出了备注时出现。
不需要外部验证的版本没有该字段。
