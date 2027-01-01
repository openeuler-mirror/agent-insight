# 优化 API 通用对象

下列对象被多个端点引用，统一在这里说明。各资源页遇到这些对象时链接到这里。

状态码与错误分类的对应关系见 [REST API 通用约定](../conventions.md#状态码与错误分类)。

## SkillVersionSummary（版本摘要对象）

```json
{
  "version": 4,
  "createdAt": "2026-05-12T09:00:00.000Z",
  "changeLog": "补充跨境订单的税费计算说明。",
  "optimizationVerification": "platform",
  "externalVerification": {
    "status": "pending"
  }
}
```

### 属性

- `version` (integer)，必填，format int32，最小 0 — 版本号，创建新版本时按顺序递增分配。
- `createdAt` (string)，必填，format date-time — 版本的创建时间。
- `semanticVersion` (string)，可为 null — 语义化版本号，用于展示以及匹配 Trace 中上报的版本；未指定时为 `null`，以 `version` 标识版本。
- `changeLog` (string) — 版本的变更说明，创建版本时填写。
- `optimizationVerification` (enum)，取值 `"manual"`、`"platform"` — 由优化候选发布的版本所采用的验证方式：`manual` 表示用户自行验证后确认发布，`platform` 表示由平台按来源实验复测。其他来源的版本省略此字段。
- `externalVerification` (`ExternalSkillVerification`) — 外部验证的登记结果，仅由优化候选发布的版本返回。
  - `status` (enum)，必填，取值 `"pending"`、`"passed"`、`"failed"` — 外部验证状态：`pending` 表示等待目标环境验证，`passed` 表示验证通过，`failed` 表示验证失败。
  - `verifiedAt` (string)，format date-time — 登记验证结果的时间。
  - `verifiedBy` (string) — 登记验证结果的用户标识。
  - `note` (string)，最大 2000 个字符 — 验证结果的补充说明。

## Asset（资源引用对象）

```json
{
  "id": "skill-1",
  "revision": "v3",
  "digest": "sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
}
```

### 属性

- `id` (string)，必填，最小 1 个字符 — Skill 在目录中的编号。
- `revision` (string)，必填，最小 1 个字符 — 版本标识，为版本号的字符串形式，例如 `v3`。
- `digest` (string)，必填，最小 1 个字符 — 该版本全部文件内容的 SHA-256 摘要，格式为 `sha256:` 加 64 位十六进制字符，用于确认引用的版本内容未变化。
