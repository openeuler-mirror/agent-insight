# Interface: ObservationFrameworkService

把框架会话和 `Claude Code` 上下文存储为观测数据。

## Remarks

调用方：`apps/server/src/controllers/observation/observation-ingest.ts`、`packages/core/observation/application/telemetry-ingestion.ts`。

## Methods

### bindClaudeLogTrace()?

```ts
bindClaudeLogTrace?(context, trace): Promise<void>;
```

把 `Claude Code` 会话的上传会话绑定到它的 Trace。

#### Parameters

##### context

`WorkspaceContext`

调用上下文；携带调用方身份、项目与工作空间范围，以及可选的中止信号。

##### trace

[`ClaudeLogTrace`](ClaudeLogTrace.md)

要绑定的会话及其 Trace 位置。

#### Returns

`Promise`\<`void`\>

会话完成绑定或绑定已存在后兑现的 Promise。

#### Remarks

调用方：`packages/core/observation/application/telemetry-ingestion.ts`，调用前会先判断该方法是否存在。

### supplementClaudeContext()

```ts
supplementClaudeContext(
   context, 
   sessionId, 
   items
): Promise<{
  received: number;
  sessionId: string;
  status: "accepted";
  stored: number;
  truncated: number;
}>;
```

存储 `Claude Code` 会话的上下文条目。

#### Parameters

##### context

`WorkspaceContext`

调用上下文；携带调用方身份、项目与工作空间范围，以及可选的中止信号。

##### sessionId

`string`

这些条目所属的 `Claude Code` 会话。

##### items

readonly [`FrameworkContextItem`](FrameworkContextItem.md)[]

要存储的上下文条目；每个会话最多保留 512 条。

#### Returns

`Promise`\<\{
  `received`: `number`;
  `sessionId`: `string`;
  `status`: `"accepted"`;
  `stored`: `number`;
  `truncated`: `number`;
\}\>

受理结果；`stored` 是新写入的条目数，`truncated` 是因超出上限而丢弃的条目数。

#### Remarks

幂等：该会话已存储的条目会被跳过，不计入 `stored`。
REST 对应接口：`POST /v1/projects/{projectId}/observation/otlp/v1/logs`。

### uploadInteractions()

```ts
uploadInteractions(
   context, 
   upload, 
   metadata?
): Promise<{
  auto_evaluation: boolean;
  in_progress: boolean;
  message: string;
  success: true;
  upload_id: string;
}>;
```

把框架会话及其交互存储为 Span。

#### Parameters

##### context

`WorkspaceContext`

调用上下文；携带调用方身份、项目与工作空间范围，以及可选的中止信号。

##### upload

[`FrameworkUpload`](FrameworkUpload.md)

会话，包含任务、框架和交互。

##### metadata?

`Pick`\<[`OtlpIntakeMetadata`](../../trace-service/interfaces/OtlpIntakeMetadata.md), `"captureUsername"`\>

随会话一起存储的采集密钥用户名。

#### Returns

`Promise`\<\{
  `auto_evaluation`: `boolean`;
  `in_progress`: `boolean`;
  `message`: `string`;
  `success`: `true`;
  `upload_id`: `string`;
\}\>

受理结果；`upload_id` 是会话 Trace 的 id，会话完成之前 `in_progress` 为 `true`。

#### Throws

TRACE_INVALID_SPANS - 某个交互产生了不合法的 Span。

TRACE_ARTIFACT_UNAVAILABLE - 会话无法存储。

TRACE_STORAGE_UNAVAILABLE - 事务存储未提交；可重试。

#### Remarks

REST 对应接口：`POST /v1/projects/{projectId}/observation/ingest/upload`。

#### Example

```ts
import type { ObservationFrameworkService } from './observation-framework-service';
import type { WorkspaceContext } from '../../foundation/common/context/call-context';

declare const service: ObservationFrameworkService;
declare const context: WorkspaceContext;

const accepted = await service.uploadInteractions(context, {
  taskId: 'task-1',
  framework: 'claudecode',
  interactions: [{ role: 'user', content: 'hello' }],
  completed: false,
});
console.log(accepted.upload_id);
```
