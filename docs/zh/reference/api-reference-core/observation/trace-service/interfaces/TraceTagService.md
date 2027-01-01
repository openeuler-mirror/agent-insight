# Interface: TraceTagService

管理标签及其在执行上的绑定。

## Remarks

权限范围：标签按项目、工作空间和主体隔离；调用方只能看到自己的标签。
调用方：`apps/server/src/controllers/observation/trace-tags.ts`、`packages/core/coding-demo/application/coding-demo.ts`。

## Methods

### addExecutionTags()

```ts
addExecutionTags(
   context, 
   executionId, 
   tagIds
): Promise<readonly ExecutionTag[]>;
```

为执行绑定标签，不改动它的其他绑定。

#### Parameters

##### context

`WorkspaceContext`

调用上下文；携带调用方身份、项目与工作空间范围，以及可选的中止信号。

##### executionId

`string`

执行 id；即 Trace id 或 `traceId:spanId`。

##### tagIds

readonly `string`[]

要绑定的标签；已绑定的 id 会被跳过。

#### Returns

`Promise`\<readonly [`ExecutionTag`](../type-aliases/ExecutionTag.md)[]\>

调用之后与该执行绑定的全部标签。

#### Throws

TRACE_TAG_EXECUTION_NOT_FOUND - 调用方名下没有这个 id 的执行。

TRACE_TAG_NOT_FOUND - 其中一个标签不属于调用方。

#### Remarks

REST 对应接口：`POST /v1/projects/{projectId}/observation/executions/{executionId}/tags`。

### createTag()

```ts
createTag(context, draft): Promise<TraceTag>;
```

创建标签。

#### Parameters

##### context

`WorkspaceContext`

调用上下文；携带调用方身份、项目与工作空间范围，以及可选的中止信号。

##### draft

[`TraceTagDraft`](TraceTagDraft.md)

新标签的名称、描述、类型和颜色；调用方在调用前校验其结构。

#### Returns

`Promise`\<[`TraceTag`](TraceTag.md)\>

已存储的标签，使用计数为零。

#### Throws

TRACE_TAG_NAME_CONFLICT - 同类的另一个标签已经使用了这个名称。

#### Remarks

REST 对应接口：`POST /v1/projects/{projectId}/observation/tags`。

#### Example

```ts
import type { TraceTagService } from './trace-service';
import type { WorkspaceContext } from '../../foundation/common/context/call-context';

declare const service: TraceTagService;
declare const context: WorkspaceContext;

const tag = await service.createTag(context, { name: 'v1.2', description: null, kind: 'version', color: '#7c3aed' });
console.log(tag.id);
```

### deleteTag()

```ts
deleteTag(context, tagId): Promise<void>;
```

删除标签及其在执行上的绑定。

#### Parameters

##### context

`WorkspaceContext`

调用上下文；携带调用方身份、项目与工作空间范围，以及可选的中止信号。

##### tagId

`string`

要删除的标签 id。

#### Returns

`Promise`\<`void`\>

标签删除后兑现的 Promise。

#### Throws

TRACE_TAG_NOT_FOUND - 调用方名下没有这个 id 的标签。

#### Remarks

删除：原本绑定该标签的执行会保留。
REST 对应接口：`DELETE /v1/projects/{projectId}/observation/tags/{id}`。

### findExecutionForTrace()

```ts
findExecutionForTrace(context, traceId): Promise<TaggedTraceExecution | undefined>;
```

查找 Trace 的执行归档条目。

#### Parameters

##### context

`WorkspaceContext`

调用上下文；携带调用方身份、项目与工作空间范围，以及可选的中止信号。

##### traceId

`string`

Trace id，或用 `traceId:spanId` 指定单个子 Agent 执行。

#### Returns

`Promise`\<[`TaggedTraceExecution`](TaggedTraceExecution.md) \| `undefined`\>

该条目及其绑定的标签；id 格式不合法、Trace 未知，或 Span 未选中子 Agent 执行时为 `undefined`。

#### Throws

TRACE_INDEXING - Trace 已受理但尚未完成索引；可重试。

TRACE_INDEX_FAILED - 该 Trace 的所有批次都索引失败。

#### Remarks

REST 对应接口：`GET /v1/projects/{projectId}/observation/observation-data?traceId={traceId}&fields=light`。

### listExecutionTags()

```ts
listExecutionTags(context, executionId): Promise<readonly ExecutionTag[]>;
```

列出与执行绑定的标签。

#### Parameters

##### context

`WorkspaceContext`

调用上下文；携带调用方身份、项目与工作空间范围，以及可选的中止信号。

##### executionId

`string`

执行 id；即 Trace id 或 `traceId:spanId`。

#### Returns

`Promise`\<readonly [`ExecutionTag`](../type-aliases/ExecutionTag.md)[]\>

按类型、名称和 id 排序的已绑定标签；没有绑定时为空。

#### Throws

TRACE_TAG_EXECUTION_NOT_FOUND - 调用方名下没有这个 id 的执行。

#### Remarks

REST 对应接口：`GET /v1/projects/{projectId}/observation/executions/{executionId}/tags`。

### listTags()

```ts
listTags(context): Promise<readonly TraceTag[]>;
```

列出调用方的全部标签。

#### Parameters

##### context

`WorkspaceContext`

调用上下文；携带调用方身份、项目与工作空间范围，以及可选的中止信号。

#### Returns

`Promise`\<readonly [`TraceTag`](TraceTag.md)[]\>

按类型、名称和 id 排序的标签。

#### Remarks

REST 对应接口：`GET /v1/projects/{projectId}/observation/tags`。

### removeExecutionTag()

```ts
removeExecutionTag(
   context, 
   executionId, 
   tagId
): Promise<readonly ExecutionTag[]>;
```

移除执行的一个绑定。

#### Parameters

##### context

`WorkspaceContext`

调用上下文；携带调用方身份、项目与工作空间范围，以及可选的中止信号。

##### executionId

`string`

执行 id；即 Trace id 或 `traceId:spanId`。

##### tagId

`string`

要解绑的标签；未绑定的标签会被忽略。

#### Returns

`Promise`\<readonly [`ExecutionTag`](../type-aliases/ExecutionTag.md)[]\>

仍与该执行绑定的全部标签。

#### Throws

TRACE_TAG_EXECUTION_NOT_FOUND - 调用方名下没有这个 id 的执行。

#### Remarks

REST 对应接口：`DELETE /v1/projects/{projectId}/observation/executions/{executionId}/tags?tagId={tagId}`。

### replaceExecutionTags()

```ts
replaceExecutionTags(
   context, 
   executionId, 
   tagIds
): Promise<readonly ExecutionTag[]>;
```

用给定的标签替换执行的全部绑定。

#### Parameters

##### context

`WorkspaceContext`

调用上下文；携带调用方身份、项目与工作空间范围，以及可选的中止信号。

##### executionId

`string`

执行 id；即 Trace id 或 `traceId:spanId`。

##### tagIds

readonly `string`[]

调用之后仅剩的绑定标签；传空列表会移除全部绑定。

#### Returns

`Promise`\<readonly [`ExecutionTag`](../type-aliases/ExecutionTag.md)[]\>

调用之后与该执行绑定的全部标签。

#### Throws

TRACE_TAG_EXECUTION_NOT_FOUND - 调用方名下没有这个 id 的执行。

TRACE_TAG_NOT_FOUND - 其中一个标签不属于调用方。

#### Remarks

REST 对应接口：`PUT /v1/projects/{projectId}/observation/executions/{executionId}/tags`。

### updateTag()

```ts
updateTag(
   context, 
   tagId, 
   draft
): Promise<TraceTag>;
```

替换标签的名称、描述、类型和颜色。

#### Parameters

##### context

`WorkspaceContext`

调用上下文；携带调用方身份、项目与工作空间范围，以及可选的中止信号。

##### tagId

`string`

要更新的标签 id。

##### draft

[`TraceTagDraft`](TraceTagDraft.md)

新的名称、描述、类型和颜色；调用方在调用前校验其结构。

#### Returns

`Promise`\<[`TraceTag`](TraceTag.md)\>

更新后的标签。

#### Throws

TRACE_TAG_NOT_FOUND - 调用方名下没有这个 id 的标签。

TRACE_TAG_NAME_CONFLICT - 同类的另一个标签已经使用了新名称。

#### Remarks

REST 对应接口：`PUT /v1/projects/{projectId}/observation/tags/{id}`。
