# Interface: OpenCodeSkillSync

以同步清单的形式向 OpenCode 客户端提供已上传的 Skill。

## Remarks

调用方：`apps/server/src/controllers/observation/collector-integration.ts`。

## Methods

### listManifest()

```ts
listManifest(context): Promise<{
  skills: object[];
}>;
```

列出有生效版本的 Skill。

#### Parameters

##### context

`WorkspaceContext`

调用上下文；携带调用方身份、项目与工作空间范围，以及可选的中止信号。

#### Returns

`Promise`\<\{
  `skills`: `object`[];
\}\>

Skill 列表；`id` 和 `name` 是 Skill 名称，`version` 是生效版本，`updatedAt` 是该版本的创建时间（ISO 8601 字符串），`downloadUrl` 是下载路径。

#### Throws

SKILL_SYNC_MANIFEST_CURSOR_STALLED - Skill 目录两次返回同一页游标；可重试。

#### Remarks

取消：每读取一页 Skill 目录之前检查 `context.signal`。
REST 对应接口：`GET /v1/projects/{projectId}/observation/ingest/sync/manifest`。

### syncVersion()

```ts
syncVersion(context, ref): Promise<{
  skillId: string;
  success: true;
  version: string;
}>;
```

把已上传 Skill 的一个版本提供给调用方的 OpenCode 工作区。

#### Parameters

##### context

`WorkspaceContext`

调用上下文；携带调用方身份、项目与工作空间范围，以及可选的中止信号。

##### ref

Skill 名称和要启用的版本。

###### skillId

`string`

###### version

`string`

#### Returns

`Promise`\<\{
  `skillId`: `string`;
  `success`: `true`;
  `version`: `string`;
\}\>

传入的引用；返回时工作区已指向该版本。

#### Throws

OPENCODE_SKILL_SYNC_INVALID - `skillId` 或 `version` 格式不合法，或该版本没有 `SKILL.md`。

OPENCODE_SKILL_DIRECTORY_NOT_CONFIGURED - 服务端没有配置 Skill 目录；可重试。

OPENCODE_SKILL_DESTINATION_CONFLICT - 版本的目标位置被托管链接之外的文件或链接占用。

#### Remarks

REST 对应接口：`POST /v1/projects/{projectId}/observation/ingest/sync/opencode`。
