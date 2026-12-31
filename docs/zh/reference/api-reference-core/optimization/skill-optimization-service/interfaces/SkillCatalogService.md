# Interface: SkillCatalogService

管理 Skill 库中的 Skill 及其版本。

## Remarks

权限范围：调用限定在部署所属的项目内；属于其他项目或工作空间的上下文会以 `PROJECT_FORBIDDEN` 被拒绝。
跨请求状态：Skill 以名称标识，版本以版本号标识；每次存储改动都会追加一个版本。
调用方：`apps/server/src/controllers/optimization/skill-optimization.ts`、`packages/core/observation/application/skill-sync-manifest.ts`、`packages/core/evaluation/application/workbench-native.ts`。

## Methods

### activateVersion()

```ts
activateVersion(
   context, 
   name, 
   version
): Promise<SkillVersionReceipt>;
```

把 Skill 的某个版本设为生效版本。

#### Parameters

##### context

`CallContext`

调用上下文；携带调用方身份、项目范围，以及可选的中止信号。

##### name

`string`

Skill 名称；1 到 128 个字符，以字母或数字开头。

##### version

`number`

要激活的版本号。

#### Returns

`Promise`\<[`SkillVersionReceipt`](SkillVersionReceipt.md)\>

被激活版本的回执。

#### Throws

OPTIMIZATION_INVALID_REQUEST - `name` 格式不合法。

OPTIMIZATION_RESOURCE_NOT_FOUND - Skill 或该版本不存在。

OPTIMIZATION_VERIFICATION_REQUIRED - 该版本正在等待外部验证，或外部验证未通过。

#### Remarks

REST 对应接口：`POST /v1/projects/{projectId}/optimization/skills/{name}/activate`。

### createVersion()

```ts
createVersion(
   context, 
   name, 
   content, 
   changeLog?, 
   operationKey?
): Promise<SkillVersionReceipt>;
```

追加一个版本，其 `SKILL.md` 替换为给定内容。

#### Parameters

##### context

`CallContext`

调用上下文；携带调用方身份、项目范围，以及可选的中止信号。

##### name

`string`

Skill 名称；1 到 128 个字符，以字母或数字开头。

##### content

`string`

`SKILL.md` 的新文本；不能为空白，最多 256 KiB。

##### changeLog?

`string`

随版本存储的变更记录。

##### operationKey?

`string`

幂等键；1 到 256 个可见 ASCII 字符。

#### Returns

`Promise`\<[`SkillVersionReceipt`](SkillVersionReceipt.md)\>

被追加版本的回执；该版本不会被激活。

#### Throws

OPTIMIZATION_INVALID_REQUEST - `name`、`content` 或 `operationKey` 格式不合法。

OPTIMIZATION_RESOURCE_NOT_FOUND - Skill 不存在。

OPTIMIZATION_STATE_CONFLICT - 该键已被用于另一个请求。

#### Remarks

幂等：同一个 `operationKey` 配合相同的内容和变更记录会返回先前的回执。
REST 对应接口：`POST /v1/projects/{projectId}/optimization/skills/{name}/versions`。

### deleteSkill()

```ts
deleteSkill(context, name): Promise<void>;
```

删除 Skill 及其全部版本。

#### Parameters

##### context

`CallContext`

调用上下文；携带调用方身份、项目范围，以及可选的中止信号。

##### name

`string`

Skill 名称；1 到 128 个字符，以字母或数字开头。

#### Returns

`Promise`\<`void`\>

Skill 删除后兑现的 Promise。

#### Throws

OPTIMIZATION_INVALID_REQUEST - `name` 格式不合法。

OPTIMIZATION_RESOURCE_NOT_FOUND - Skill 不存在。

#### Remarks

REST 对应接口：`DELETE /v1/projects/{projectId}/optimization/skills?name={name}`。

### deleteVersion()

```ts
deleteVersion(
   context, 
   name, 
   version
): Promise<void>;
```

删除 Skill 的一个版本。

#### Parameters

##### context

`CallContext`

调用上下文；携带调用方身份、项目范围，以及可选的中止信号。

##### name

`string`

Skill 名称；1 到 128 个字符，以字母或数字开头。

##### version

`number`

要删除的版本号。

#### Returns

`Promise`\<`void`\>

版本删除后兑现的 Promise。

#### Throws

OPTIMIZATION_STATE_CONFLICT - 该版本是生效版本。

OPTIMIZATION_RESOURCE_NOT_FOUND - Skill 或该版本不存在。

#### Remarks

REST 对应接口：`DELETE /v1/projects/{projectId}/optimization/skills/{name}/versions/{version}`。

### downloadVersion()

```ts
downloadVersion(
   context, 
   name, 
   version
): Promise<Uint8Array<ArrayBufferLike>>;
```

下载 Skill 的一个版本。

#### Parameters

##### context

`CallContext`

调用上下文；携带调用方身份、项目范围，以及可选的中止信号。

##### name

`string`

Skill 名称；1 到 128 个字符，以字母或数字开头。

##### version

`number`

要下载的版本号。

#### Returns

`Promise`\<`Uint8Array`\<`ArrayBufferLike`\>\>

该版本的文件，打包为未压缩的 ZIP 压缩包，不含目录项。

#### Throws

OPTIMIZATION_INVALID_REQUEST - `name` 格式不合法。

OPTIMIZATION_RESOURCE_NOT_FOUND - Skill 或该版本不存在。

#### Remarks

REST 对应接口：`GET /v1/projects/{projectId}/optimization/skills/{name}/versions/{version}/download`。

### getEnterpriseSync()

```ts
getEnterpriseSync(context): Promise<{
  enabled: boolean;
  isSyncing: boolean;
  lastResult?: EnterpriseSkillSync;
}>;
```

返回企业 Skill 同步的状态。

#### Parameters

##### context

`CallContext`

调用上下文；携带调用方身份、项目范围，以及可选的中止信号。

#### Returns

`Promise`\<\{
  `enabled`: `boolean`;
  `isSyncing`: `boolean`;
  `lastResult?`: [`EnterpriseSkillSync`](EnterpriseSkillSync.md);
\}\>

配置了企业来源时 `enabled` 为真，同步进行期间 `isSyncing` 为真，同步完成后带有 `lastResult`。

#### Remarks

REST 对应接口：`GET /v1/projects/{projectId}/optimization/skills/sync-enterprise`。

### getFile()

```ts
getFile(
   context, 
   name, 
   version, 
   path
): Promise<{
  content: string;
  isText: true;
  size: number;
  truncated: boolean;
}>;
```

返回某个版本中的一个文本文件。

#### Parameters

##### context

`CallContext`

调用上下文；携带调用方身份、项目范围，以及可选的中止信号。

##### name

`string`

Skill 名称；1 到 128 个字符，以字母或数字开头。

##### version

`number`

存放该文件的版本号。

##### path

`string`

文件在 Skill 内的相对路径。

#### Returns

`Promise`\<\{
  `content`: `string`;
  `isText`: `true`;
  `size`: `number`;
  `truncated`: `boolean`;
\}\>

文件的文本及其以字节计的大小；`truncated` 恒为 `false`，因为文件在存储时已被限制为不超过 256 KiB。

#### Throws

OPTIMIZATION_INVALID_REQUEST - `name` 或 `path` 格式不合法。

OPTIMIZATION_RESOURCE_NOT_FOUND - Skill、版本或文件不存在。

#### Remarks

REST 对应接口：`GET /v1/projects/{projectId}/optimization/skills/{name}/versions/{version}/files/{path}`。

### getFlow()

```ts
getFlow(
   context, 
   name, 
   version
): Promise<SkillFlow>;
```

返回某个版本已存储的工作流，不重新解析。

#### Parameters

##### context

`CallContext`

调用上下文；携带调用方身份、项目范围，以及可选的中止信号。

##### name

`string`

Skill 名称；1 到 128 个字符，以字母或数字开头。

##### version

`number`

版本号。

#### Returns

`Promise`\<[`SkillFlow`](../type-aliases/SkillFlow.md)\>

已存储的工作流；该版本从未被解析时为 `parsed: false`。

#### Throws

OPTIMIZATION_INVALID_REQUEST - `name` 格式不合法。

OPTIMIZATION_RESOURCE_NOT_FOUND - Skill 或该版本不存在。

#### Remarks

REST 对应接口：`GET /v1/projects/{projectId}/optimization/skills/{name}/versions/{version}/parse-flow`。

### getSkill()

```ts
getSkill(
   context, 
   name, 
   previewVersion?
): Promise<SkillSummary & object>;
```

返回一个 Skill 及其全部版本和其中一个版本的文件。

#### Parameters

##### context

`CallContext`

调用上下文；携带调用方身份、项目范围，以及可选的中止信号。

##### name

`string`

Skill 名称；1 到 128 个字符，以字母或数字开头。

##### previewVersion?

`number`

要列出文件的版本号；缺省或为 0 时为生效版本。

#### Returns

`Promise`\<[`SkillSummary`](SkillSummary.md) & `object`\>

该 Skill；`files` 包含被预览版本中每个文件的路径、以字节计的大小和可执行标志。

#### Throws

OPTIMIZATION_INVALID_REQUEST - `name` 格式不合法。

OPTIMIZATION_RESOURCE_NOT_FOUND - Skill 或被预览的版本不存在。

#### Remarks

REST 对应接口：`GET /v1/projects/{projectId}/optimization/skills/by-name?name={name}&previewVersion={previewVersion}`。

### getVersion()

```ts
getVersion(
   context, 
   name, 
   version, 
   includeFiles
): Promise<SkillVersionFiles>;
```

返回 Skill 的一个版本。

#### Parameters

##### context

`CallContext`

调用上下文；携带调用方身份、项目范围，以及可选的中止信号。

##### name

`string`

Skill 名称；1 到 128 个字符，以字母或数字开头。

##### version

`number`

要读取的版本号。

##### includeFiles

`boolean`

为 `true` 时在 `fileContents` 中包含每个文件的内容。

#### Returns

`Promise`\<[`SkillVersionFiles`](SkillVersionFiles.md)\>

该版本，附带 `SKILL.md` 的全文和文件列表。

#### Throws

OPTIMIZATION_INVALID_REQUEST - `name` 格式不合法。

OPTIMIZATION_RESOURCE_NOT_FOUND - Skill 或该版本不存在。

#### Remarks

REST 对应接口：`GET /v1/projects/{projectId}/optimization/skills/{name}/versions/{version}?includeFiles={includeFiles}`。

#### Example

```ts
import type { SkillCatalogService } from './skill-optimization-service';
import type { CallContext } from '../../foundation/common/context/call-context';

declare const service: SkillCatalogService;
declare const context: CallContext;

const version = await service.getVersion(context, 'release-notes', 1, false);
console.log(version.content.length);
```

### listLogs()

```ts
listLogs(
   context, 
   name, 
   version?, 
   page?
): Promise<{
  items: unknown[];
  nextCursor?: string;
  total: number;
}>;
```

列出 Skill 的运行记录。

#### Parameters

##### context

`CallContext`

调用上下文；携带调用方身份、项目范围，以及可选的中止信号。

##### name

`string`

Skill 名称；1 到 128 个字符，以字母或数字开头。

##### version?

`number`

要列出运行记录的版本号；缺省时为全部版本。

##### page?

页大小和上一页的游标；缺省时每页 50 条运行记录。

###### cursor?

`string`

###### limit

`number`

#### Returns

`Promise`\<\{
  `items`: `unknown`[];
  `nextCursor?`: `string`;
  `total`: `number`;
\}\>

按创建时间降序排列的运行记录，及其总数和下一页的游标。

#### Throws

OPTIMIZATION_INVALID_REQUEST - `name` 或 `page.cursor` 格式不合法。

OPTIMIZATION_RESOURCE_NOT_FOUND - Skill 或该版本不存在。

OPTIMIZATION_USAGE_PROJECTION_REQUIRED - 部署没有配置用量投影。

OPTIMIZATION_USAGE_SCAN_LIMIT - 属于该 Skill 的 Trace 超过 2000 条。

#### Remarks

REST 对应接口：`GET /v1/projects/{projectId}/optimization/skills/logs?skill={name}&version={version}`。

### listSkills()

```ts
listSkills(context, query): Promise<{
  items: SkillSummary[];
  nextCursor?: string;
  page: number;
  pages: number;
  pageSize: number;
  total: number;
}>;
```

列出 Skill 库中的 Skill。

#### Parameters

##### context

`CallContext`

调用上下文；携带调用方身份、项目范围，以及可选的中止信号。

##### query

[`SkillCatalogQuery`](SkillCatalogQuery.md)

列表的筛选和分页。

#### Returns

`Promise`\<\{
  `items`: [`SkillSummary`](SkillSummary.md)[];
  `nextCursor?`: `string`;
  `page`: `number`;
  `pages`: `number`;
  `pageSize`: `number`;
  `total`: `number`;
\}\>

一页结果：Skill 列表、作为下一个 `cursor` 传入的名称，以及整个结果的计数和页码。

#### Remarks

REST 对应接口：`GET /v1/projects/{projectId}/optimization/skills`。

### parseFlow()

```ts
parseFlow(
   context, 
   name, 
   version
): Promise<SkillFlow>;
```

重新解析某个版本的工作流并保存。

#### Parameters

##### context

`CallContext`

调用上下文；携带调用方身份、项目范围，以及可选的中止信号。

##### name

`string`

Skill 名称；1 到 128 个字符，以字母或数字开头。

##### version

`number`

版本号。

#### Returns

`Promise`\<[`SkillFlow`](../type-aliases/SkillFlow.md)\>

解析出的工作流及其 Mermaid 代码。

#### Throws

OPTIMIZATION_INVALID_REQUEST - `name` 格式不合法。

OPTIMIZATION_RESOURCE_NOT_FOUND - Skill 或该版本不存在。

OPTIMIZATION_STATE_CONFLICT - 该版本在解析期间发生了变化。

OPTIMIZATION_FLOW_INPUT_TOO_LARGE - `SKILL.md` 超过 32000 字节。

OPTIMIZATION_FLOW_MODEL_RESULT_INVALID - 模型返回的工作流不符合规则。

OPTIMIZATION_FLOW_STEPS_NOT_FOUND - 内容中没有可作为回退的有序步骤。

#### Remarks

取消：模型分析结束后检查 `context.signal`。
REST 对应接口：`POST /v1/projects/{projectId}/optimization/skills/{name}/versions/{version}/parse-flow`。

### recordExternalVerification()

```ts
recordExternalVerification(
   context, 
   name, 
   version, 
   result, 
   note?
): Promise<SkillVersionSummary>;
```

记录外部验证的结果。

#### Parameters

##### context

`CallContext`

调用上下文；携带调用方身份、项目范围，以及可选的中止信号。

##### name

`string`

Skill 名称；1 到 128 个字符，以字母或数字开头。

##### version

`number`

被验证版本的版本号。

##### result

[`ExternalVerificationResult`](../type-aliases/ExternalVerificationResult.md)

验证的结果。

##### note?

`string`

随结果一起存储的备注；最多 2000 个字符。

#### Returns

`Promise`\<[`SkillVersionSummary`](SkillVersionSummary.md)\>

更新后的版本。

#### Throws

OPTIMIZATION_INVALID_REQUEST - `name`、`result` 或 `note` 格式不合法。

OPTIMIZATION_RESOURCE_NOT_FOUND - Skill 或该版本不存在。

OPTIMIZATION_STATE_CONFLICT - 该版本不是为外部验证而发布的，或对生效版本记录了 `failed`。

#### Remarks

幂等：再次记录结果会覆盖先前的结果。
REST 对应接口：`POST /v1/projects/{projectId}/optimization/skills/{name}/versions/{version}/verification`。

### storeSkill()

```ts
storeSkill(
   context, 
   name, 
   files, 
   activate, 
   origin?, 
   operationKey?
): Promise<SkillVersionReceipt>;
```

把 Skill 的文件存储为一个新版本。

#### Parameters

##### context

`CallContext`

调用上下文；携带调用方身份、项目范围，以及可选的中止信号。

##### name

`string`

Skill 名称；1 到 128 个字符，以字母或数字开头。

##### files

[`SkillFiles`](../type-aliases/SkillFiles.md)

按相对路径索引的新版本文件；必须有非空白的 `SKILL.md`，最多 128 个文件，每个不超过 256 KiB。

##### activate

`boolean`

为 `true` 时把新版本设为生效版本。

##### origin?

`"uploaded"` \| `"generated"`

`uploaded` 或 `generated`；只在新 Skill 时存储，缺省为 `uploaded`。

##### operationKey?

`string`

幂等键；1 到 256 个可见 ASCII 字符。

#### Returns

`Promise`\<[`SkillVersionReceipt`](SkillVersionReceipt.md)\>

被存储版本的回执；新 Skill 的版本为 1。

#### Throws

OPTIMIZATION_INVALID_REQUEST - `name`、`files` 或 `operationKey` 格式不合法。

OPTIMIZATION_STATE_CONFLICT - 该键已被用于另一个请求，或版本号将超出上限。

#### Remarks

幂等：同一个 `operationKey` 配合相同的名称、文件、激活选项和来源会返回先前的回执。
REST 对应接口：`POST /v1/projects/{projectId}/optimization/skills/upload`。

### storeVersionedSkill()

```ts
storeVersionedSkill(
   context, 
   name, 
   input
): Promise<SkillVersionReceipt>;
```

仅当内容与之前所有版本都不同时才追加一个版本。

#### Parameters

##### context

`CallContext`

调用上下文；携带调用方身份、项目范围，以及可选的中止信号。

##### name

`string`

Skill 名称；1 到 128 个字符，以字母或数字开头。

##### input

版本的内容生成函数和变更记录。

###### changeLog

`string`

随新版本存储的变更记录。

###### createIfMissing?

`boolean`

为 `true` 时，Skill 不存在则创建版本 1。

###### renderContent

(`version`) => `string`

返回某个版本号对应的 `SKILL.md` 内容；同一个版本号必须始终返回相同的内容。

#### Returns

`Promise`\<[`SkillVersionReceipt`](SkillVersionReceipt.md)\>

被追加版本的回执，或内容相同的先前版本的回执。

#### Throws

OPTIMIZATION_INVALID_REQUEST - `name` 格式不合法，或 `renderContent` 返回的 `SKILL.md` 不合法。

OPTIMIZATION_RESOURCE_NOT_FOUND - Skill 不存在，且没有设置 `createIfMissing`。

OPTIMIZATION_STATE_CONFLICT - 版本号将超出上限。

#### Remarks

幂等：版本按内容比较，因此未变化的版本只存储一次。

### syncEnterprise()

```ts
syncEnterprise(context): Promise<EnterpriseSkillSync>;
```

把企业来源的 Skill 导入 Skill 库。

#### Parameters

##### context

`CallContext`

调用上下文；携带调用方身份、项目范围，以及可选的中止信号。

#### Returns

`Promise`\<[`EnterpriseSkillSync`](EnterpriseSkillSync.md)\>

同步结果，每个 Skill 一项。

#### Throws

OPTIMIZATION_ENTERPRISE_PROVIDER_REQUIRED - 没有配置企业来源。

OPTIMIZATION_ENTERPRISE_SYNC_IN_PROGRESS - 另一个同步仍在运行。

OPTIMIZATION_ENTERPRISE_PROVIDER_FAILED - 无法连接企业端点，或它返回了无效响应；可重试。

PROJECT_FORBIDDEN - `context` 属于其他项目或工作空间。

#### Remarks

幂等：每个 Skill 以其 id、版本、名称和内容摘要为键，因此未变化的 Skill 不会产生新版本。
取消：拉取 Skill 时检查 `context.signal`；被取消的下载记为失败条目。
REST 对应接口：`POST /v1/projects/{projectId}/optimization/skills/sync-enterprise`。

### toggleSkill()

```ts
toggleSkill(
   context, 
   name, 
   enabled
): Promise<void>;
```

打开或关闭 Skill 的启用标志。

#### Parameters

##### context

`CallContext`

调用上下文；携带调用方身份、项目范围，以及可选的中止信号。

##### name

`string`

Skill 名称；1 到 128 个字符，以字母或数字开头。

##### enabled

`boolean`

标志的新值；为 `false` 时该 Skill 不再出现在设备同步清单中。

#### Returns

`Promise`\<`void`\>

标志修改后兑现的 Promise。

#### Throws

OPTIMIZATION_INVALID_REQUEST - `name` 格式不合法。

OPTIMIZATION_RESOURCE_NOT_FOUND - Skill 不存在。

#### Remarks

REST 对应接口：`POST /v1/projects/{projectId}/optimization/skills/{name}/toggle`。

### versionStatistics()

```ts
versionStatistics(context, name): Promise<{
  versions: (SkillVersionSummary & object)[];
}>;
```

返回 Skill 每个版本的使用数据。

#### Parameters

##### context

`CallContext`

调用上下文；携带调用方身份、项目范围，以及可选的中止信号。

##### name

`string`

Skill 名称；1 到 128 个字符，以字母或数字开头。

#### Returns

`Promise`\<\{
  `versions`: ([`SkillVersionSummary`](SkillVersionSummary.md) & `object`)[];
\}\>

每个版本的摘要、最近 7 天的 `usage`、最近 14 天的每日调用 `trend`，以及最多 30 条 `executions`；`successRate` 为百分数，`p95Latency` 的单位为毫秒。

#### Throws

OPTIMIZATION_INVALID_REQUEST - `name` 格式不合法。

OPTIMIZATION_RESOURCE_NOT_FOUND - Skill 不存在。

OPTIMIZATION_USAGE_PROJECTION_REQUIRED - 部署没有配置用量投影。

OPTIMIZATION_USAGE_SCAN_LIMIT - 属于该 Skill 的 Trace 超过 2000 条。

#### Remarks

REST 对应接口：`GET /v1/projects/{projectId}/optimization/skills/{name}/versions`。
