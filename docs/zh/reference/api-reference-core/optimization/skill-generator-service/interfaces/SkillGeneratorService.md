# Interface: SkillGeneratorService

通过对话生成 Skill，并管理每个会话的工作区。

## Remarks

权限范围：会话属于创建它的主体；其他主体的会话，或其他项目的上下文，会被报告为不存在。
跨请求状态：会话包含消息、文件草稿和附件；每个会话同一时间最多运行一次生成。
调用方：`apps/server/src/controllers/optimization/skill-optimization.ts`、`apps/server/src/controllers/foundation/agent-runtime/platform-operations.ts`。

## Methods

### downloadFile()

```ts
downloadFile(
   context, 
   id, 
   path
): Promise<Uint8Array<ArrayBufferLike>>;
```

下载工作区中的一个文件。

#### Parameters

##### context

`CallContext`

调用上下文；携带调用方身份、项目范围，以及可选的中止信号。

##### id

`string`

会话 id。

##### path

`string`

要下载的文件；`/workspace` 或其下的路径。

#### Returns

`Promise`\<`Uint8Array`\<`ArrayBufferLike`\>\>

文件的内容，UTF-8 字节。

#### Throws

OPTIMIZATION_RESOURCE_NOT_FOUND - 会话或文件不存在。

#### Remarks

REST 对应接口：`GET /v1/projects/{projectId}/optimization/skill-generator/files/download?threadId={id}&path={path}`。

### downloadSession()

```ts
downloadSession(context, id): Promise<Uint8Array<ArrayBufferLike>>;
```

把工作区的全部文件下载为一个压缩包。

#### Parameters

##### context

`CallContext`

调用上下文；携带调用方身份、项目范围，以及可选的中止信号。

##### id

`string`

会话 id。

#### Returns

`Promise`\<`Uint8Array`\<`ArrayBufferLike`\>\>

未压缩的 ZIP 压缩包，不含目录项。

#### Throws

OPTIMIZATION_RESOURCE_NOT_FOUND - 调用方名下没有这个 id 的会话。

#### Remarks

REST 对应接口：`GET /v1/projects/{projectId}/optimization/skill-generator/download/{id}`。

### fileInfo()

```ts
fileInfo(
   context, 
   id, 
   path
): Promise<GeneratorFileInfo>;
```

返回单个文件或目录的元数据。

#### Parameters

##### context

`CallContext`

调用上下文；携带调用方身份、项目范围，以及可选的中止信号。

##### id

`string`

会话 id。

##### path

`string`

要查看的文件或目录；`/workspace` 或其下的路径。

#### Returns

`Promise`\<[`GeneratorFileInfo`](GeneratorFileInfo.md)\>

文件或目录的元数据。

#### Throws

OPTIMIZATION_RESOURCE_NOT_FOUND - 会话或路径不存在。

OPTIMIZATION_INVALID_REQUEST - 路径格式不合法。

#### Remarks

REST 对应接口：`GET /v1/projects/{projectId}/optimization/skill-generator/files/info?threadId={id}&path={path}`。

### list()

```ts
list(context): Promise<GeneratorSummary[]>;
```

列出调用方的生成器会话。

#### Parameters

##### context

`CallContext`

调用上下文；携带调用方身份、项目范围，以及可选的中止信号。

#### Returns

`Promise`\<[`GeneratorSummary`](GeneratorSummary.md)[]\>

按最后修改时间降序排列的会话；最多 256 个。

#### Remarks

REST 对应接口：`GET /v1/projects/{projectId}/optimization/skill-sessions?kind=generator`。

### listAttachments()

```ts
listAttachments(context, id): Promise<GeneratorAttachment[]>;
```

列出会话的附件。

#### Parameters

##### context

`CallContext`

调用上下文；携带调用方身份、项目范围，以及可选的中止信号。

##### id

`string`

会话 id。

#### Returns

`Promise`\<[`GeneratorAttachment`](GeneratorAttachment.md)[]\>

每个附件的元数据。

#### Throws

OPTIMIZATION_RESOURCE_NOT_FOUND - 调用方名下没有这个 id 的会话。

#### Remarks

REST 对应接口：`GET /v1/projects/{projectId}/optimization/skill-generator/attachments?threadId={id}`。

### listFiles()

```ts
listFiles(
   context, 
   id, 
   path
): Promise<GeneratorFileEntry[]>;
```

列出工作区目录中的条目。

#### Parameters

##### context

`CallContext`

调用上下文；携带调用方身份、项目范围，以及可选的中止信号。

##### id

`string`

会话 id。

##### path

`string`

要列出的目录；`/workspace` 或其下的路径。

#### Returns

`Promise`\<[`GeneratorFileEntry`](GeneratorFileEntry.md)[]\>

目录的直接子项，按名称排序。

#### Throws

OPTIMIZATION_RESOURCE_NOT_FOUND - 会话或目录不存在。

OPTIMIZATION_INVALID_REQUEST - 该路径是文件而不是目录。

#### Remarks

REST 对应接口：`GET /v1/projects/{projectId}/optimization/skill-generator/files/list?threadId={id}&path={path}`。

### open()

```ts
open(
   context, 
   title, 
   key?
): Promise<GeneratorSession>;
```

打开一个生成器会话。

#### Parameters

##### context

`CallContext`

调用上下文；携带调用方身份、项目范围，以及可选的中止信号。

##### title

`string`

新会话的标题；REST 入口限制最多 120 个字符。

##### key?

`string`

幂等键；同一个键配合相同的标题返回之前打开的会话。

#### Returns

`Promise`\<[`GeneratorSession`](GeneratorSession.md)\>

新会话，或之前用同一个键打开的会话。

#### Throws

OPTIMIZATION_STATE_CONFLICT - 该键已被用于打开另一个标题的会话。

#### Remarks

幂等：不传键时每次调用都会打开一个新会话。
REST 对应接口：`POST /v1/projects/{projectId}/optimization/skill-generator/sessions`。

#### Example

```ts
import type { SkillGeneratorService } from './skill-generator-service';
import type { CallContext } from '../../foundation/common/context/call-context';

declare const service: SkillGeneratorService;
declare const context: CallContext;

const session = await service.open(context, 'Release notes Skill', 'open-1');
console.log(session.id);
```

### publish()

```ts
publish(context, id): Promise<GeneratorPublication>;
```

把会话的草稿发布为 Skill 的新生效版本。

#### Parameters

##### context

`CallContext`

调用上下文；携带调用方身份、项目范围，以及可选的中止信号。

##### id

`string`

会话 id。

#### Returns

`Promise`\<[`GeneratorPublication`](GeneratorPublication.md)\>

Skill 及被创建的版本。

#### Throws

OPTIMIZATION_RESOURCE_NOT_FOUND - 调用方名下没有这个 id 的会话。

OPTIMIZATION_STATE_CONFLICT - 该会话的生成仍在运行。

OPTIMIZATION_INVALID_REQUEST - 草稿不是合法的 Skill，例如缺少 `SKILL.md`。

#### Remarks

幂等：再次发布未变化的草稿会返回之前创建的版本。
REST 对应接口：`POST /v1/projects/{projectId}/optimization/skills/publish`。

### read()

```ts
read(context, id): Promise<GeneratorSession>;
```

返回会话及其消息和文件。

#### Parameters

##### context

`CallContext`

调用上下文；携带调用方身份、项目范围，以及可选的中止信号。

##### id

`string`

会话 id。

#### Returns

`Promise`\<[`GeneratorSession`](GeneratorSession.md)\>

会话；文件路径以 `/workspace/` 开头。

#### Throws

OPTIMIZATION_RESOURCE_NOT_FOUND - 调用方名下没有这个 id 的会话。

#### Remarks

REST 对应接口：`GET /v1/projects/{projectId}/optimization/skill-generator/sessions/{id}`。

### readFile()

```ts
readFile(
   context, 
   id, 
   path
): Promise<GeneratorFileInfo & object>;
```

读取工作区中的一个文本文件。

#### Parameters

##### context

`CallContext`

调用上下文；携带调用方身份、项目范围，以及可选的中止信号。

##### id

`string`

会话 id。

##### path

`string`

要读取的文件；`/workspace` 或其下的路径。

#### Returns

`Promise`\<[`GeneratorFileInfo`](GeneratorFileInfo.md) & `object`\>

文件的元数据及其 UTF-8 内容。

#### Throws

OPTIMIZATION_RESOURCE_NOT_FOUND - 会话或文件不存在。

OPTIMIZATION_INVALID_REQUEST - 该路径是一个目录。

#### Remarks

REST 对应接口：`GET /v1/projects/{projectId}/optimization/skill-generator/files/content?threadId={id}&path={path}`。

### remove()

```ts
remove(context, id): Promise<void>;
```

删除会话。

#### Parameters

##### context

`CallContext`

调用上下文；携带调用方身份、项目范围，以及可选的中止信号。

##### id

`string`

会话 id。

#### Returns

`Promise`\<`void`\>

会话删除后兑现的 Promise。

#### Throws

OPTIMIZATION_RESOURCE_NOT_FOUND - 调用方名下没有这个 id 的会话。

#### Remarks

删除：该会话在本进程中运行的生成会被停止。
REST 对应接口：`DELETE /v1/projects/{projectId}/optimization/skill-generator/sessions/{id}`。

### removeAttachment()

```ts
removeAttachment(
   context, 
   id, 
   name
): Promise<GeneratorAttachment[]>;
```

移除会话中的一个附件。

#### Parameters

##### context

`CallContext`

调用上下文；携带调用方身份、项目范围，以及可选的中止信号。

##### id

`string`

会话 id。

##### name

`string`

附件的名称。

#### Returns

`Promise`\<[`GeneratorAttachment`](GeneratorAttachment.md)[]\>

剩余附件的元数据。

#### Throws

OPTIMIZATION_RESOURCE_NOT_FOUND - 会话或附件不属于调用方。

OPTIMIZATION_STATE_CONFLICT - 该会话的生成仍在运行。

#### Remarks

REST 对应接口：`DELETE /v1/projects/{projectId}/optimization/skill-generator/attachments?threadId={id}&name={name}`。

### rename()

```ts
rename(
   context, 
   id, 
   title
): Promise<GeneratorSession>;
```

重命名会话。

#### Parameters

##### context

`CallContext`

调用上下文；携带调用方身份、项目范围，以及可选的中止信号。

##### id

`string`

会话 id。

##### title

`string`

新标题；REST 入口限制最多 120 个字符。

#### Returns

`Promise`\<[`GeneratorSession`](GeneratorSession.md)\>

重命名后的会话。

#### Throws

OPTIMIZATION_RESOURCE_NOT_FOUND - 调用方名下没有这个 id 的会话。

#### Remarks

REST 对应接口：`PATCH /v1/projects/{projectId}/optimization/skill-generator/sessions/{id}`。

### reply()

```ts
reply(
   context, 
   input, 
   key
): Promise<{
  success: true;
}>;
```

记录对生成过程中的问题或权限请求的回复。

#### Parameters

##### context

`CallContext`

调用上下文；携带调用方身份、项目与工作空间范围，以及可选的中止信号。

##### input

`InteractionReply`

回复；`input.requestId` 指明被回复的事件，`input.scope.kind` 必须为 `generator`。

##### key

`string`

回复的幂等键；同一个键配合相同的回复会被再次接受。

#### Returns

`Promise`\<\{
  `success`: `true`;
\}\>

回复被记录后返回的确认。

#### Throws

OPTIMIZATION_GENERATION_INTERACTION_UNAVAILABLE - 没有配置交互式 Agent 运行时。

OPTIMIZATION_INVALID_REQUEST - 回复没有限定到生成器会话。

#### Remarks

错误：Agent 运行时的错误码原样透传，例如没有待处理的请求与 `input.requestId` 匹配时。
REST 对应接口：`POST /v1/platform/agent/respond`。

### saveFile()

```ts
saveFile(
   context, 
   id, 
   path, 
   content, 
   previousModifiedAt
): Promise<{
  modified_at: string;
  path: string;
  saved: true;
  size: number;
}>;
```

覆盖工作区中的一个文本文件。

#### Parameters

##### context

`CallContext`

调用上下文；携带调用方身份、项目范围，以及可选的中止信号。

##### id

`string`

会话 id。

##### path

`string`

要覆盖的文件；`/workspace` 或其下的路径。

##### content

`string`

文件的新内容；最多 256 KiB。

##### previousModifiedAt

`string`

调用方上次读取到的 `modified_at` 值；文件在此之后发生过变化时保存失败。

#### Returns

`Promise`\<\{
  `modified_at`: `string`;
  `path`: `string`;
  `saved`: `true`;
  `size`: `number`;
\}\>

路径、以字节计的新大小，以及新的修改时间。

#### Throws

OPTIMIZATION_RESOURCE_NOT_FOUND - 文件不存在；该调用不会创建文件。

OPTIMIZATION_STATE_CONFLICT - 该会话的生成仍在运行，或文件在读取之后发生了变化。

OPTIMIZATION_INVALID_REQUEST - 内容含有 NUL 字符、过大，或会使草稿超过 1 MiB。

#### Remarks

REST 对应接口：`PUT /v1/projects/{projectId}/optimization/skill-generator/files/content`。

### snapshot()

```ts
snapshot(context, id): Promise<{
  files: SkillFiles;
  name: string;
}>;
```

以 Skill 文件的形式返回会话的草稿。

#### Parameters

##### context

`CallContext`

调用上下文；携带调用方身份、项目范围，以及可选的中止信号。

##### id

`string`

会话 id。

#### Returns

`Promise`\<\{
  `files`: [`SkillFiles`](../../skill-optimization-service/type-aliases/SkillFiles.md);
  `name`: `string`;
\}\>

由会话标题派生的 Skill 名称，以及按相对路径索引的文件。

#### Throws

OPTIMIZATION_RESOURCE_NOT_FOUND - 调用方名下没有这个 id 的会话。

OPTIMIZATION_INVALID_REQUEST - 草稿不是合法的 Skill，例如缺少 `SKILL.md`。

#### Remarks

调用方：目前没有生产代码调用该方法。

### start()

```ts
start(
   context, 
   id, 
   message, 
   key?, 
   settings?
): Promise<GeneratorChat>;
```

为会话启动一次生成。

#### Parameters

##### context

`CallContext`

调用上下文；携带调用方身份、项目范围，以及可选的中止信号。

##### id

`string`

会话 id。

##### message

`string`

用户的请求；REST 入口限制最多 32768 个字符。

##### key?

`string`

幂等键；同一个键配合相同的消息和设置会回放先前的结果。

##### settings?

[`GeneratorSettings`](GeneratorSettings.md)

生成所用的模型和场景；缺省时使用会话的设置。

#### Returns

`Promise`\<[`GeneratorChat`](../type-aliases/GeneratorChat.md)\>

本次生成的对话句柄；`completion` 成功时兑现为结果，失败时以生成的错误被拒绝。

#### Throws

OPTIMIZATION_RESOURCE_NOT_FOUND - 调用方名下没有这个 id 的会话。

OPTIMIZATION_STATE_CONFLICT - 该会话的生成仍在运行，或该键被用于另一条消息或另一组设置。

#### Remarks

受理：只会抛出上面列出的错误；其余失败都会让 `completion` 被拒绝。
幂等：每个会话只能回放最近 64 次生成。
取消：调用返回之后，生成由 `cancel()` 和 `stop` 控制，而不是由 `context.signal` 控制。
REST 对应接口：`POST /v1/projects/{projectId}/optimization/skill-generator/chat`。

### stop()

```ts
stop(context, id): Promise<{
  cancelled: boolean;
  runId?: string;
  success: true;
}>;
```

停止会话正在运行的生成。

#### Parameters

##### context

`CallContext`

调用上下文；携带调用方身份、项目范围，以及可选的中止信号。

##### id

`string`

会话 id。

#### Returns

`Promise`\<\{
  `cancelled`: `boolean`;
  `runId?`: `string`;
  `success`: `true`;
\}\>

是否有生成被取消，以及被取消的生成的 id。

#### Throws

OPTIMIZATION_RESOURCE_NOT_FOUND - 调用方名下没有这个 id 的会话。

#### Remarks

REST 对应接口：`POST /v1/projects/{projectId}/optimization/skill-generator/chat/stop`。

### uploadAttachments()

```ts
uploadAttachments(
   context, 
   id, 
   input
): Promise<GeneratorAttachment[]>;
```

向会话上传文本附件。

#### Parameters

##### context

`CallContext`

调用上下文；携带调用方身份、项目范围，以及可选的中止信号。

##### id

`string`

会话 id。

##### input

readonly [`GeneratorAttachmentInput`](GeneratorAttachmentInput.md)[]

要上传的附件；1 到 32 个文件，每个不超过 256 KiB。

#### Returns

`Promise`\<[`GeneratorAttachment`](GeneratorAttachment.md)[]\>

已上传附件的元数据。

#### Throws

OPTIMIZATION_RESOURCE_NOT_FOUND - 调用方名下没有这个 id 的会话。

OPTIMIZATION_INVALID_REQUEST - 附件数量超出范围、名称不合法，或某个附件过大。

OPTIMIZATION_GENERATION_ATTACHMENT_FORMAT - 附件不是 UTF-8 文本，或含有 NUL 字符。

OPTIMIZATION_STATE_CONFLICT - 生成仍在运行、已存在同名附件，或会话的附件将超过 32 个。

#### Remarks

REST 对应接口：`POST /v1/projects/{projectId}/optimization/skill-generator/attachments`。
