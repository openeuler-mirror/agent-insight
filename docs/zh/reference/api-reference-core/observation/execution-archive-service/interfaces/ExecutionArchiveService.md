# Interface: ExecutionArchiveService

读取已记录的执行及其会话和可靠性证据。

## Remarks

权限范围：调用限定在 `context` 携带的项目内。
调用方：`apps/server/src/controllers/observation/execution-archive.ts`、`packages/core/diagnosis/application/native-execution-diagnosis.ts`。

## Methods

### list()

```ts
list(context, query): Promise<{
  items: readonly ExecutionArchiveEntry[];
}>;
```

列出与筛选条件匹配的已记录执行。

#### Parameters

##### context

`CallContext`

调用上下文；携带调用方身份、项目范围，以及可选的中止信号。

##### query

[`ExecutionArchiveQuery`](ExecutionArchiveQuery.md)

筛选条件和最大条数。

#### Returns

`Promise`\<\{
  `items`: readonly [`ExecutionArchiveEntry`](ExecutionArchiveEntry.md)[];
\}\>

最多 `query.limit` 个执行及其标签和批注；不含 `modelCalls` 和 `toolCalls`。

#### Throws

TRACE_STORAGE_UNAVAILABLE - 事务存储未提交；可重试。

TRACE_ANALYTICAL_UNAVAILABLE - 无法读取分析索引；可重试。

### reliability()

```ts
reliability(context, executionId): Promise<ExecutionArchiveReliability>;
```

返回一个执行的可靠性证据。

#### Parameters

##### context

`CallContext`

调用上下文；携带调用方身份、项目范围，以及可选的中止信号。

##### executionId

`string`

执行 id；即 Trace id，单个子 Agent 执行为 `traceId:spanId`。

#### Returns

`Promise`\<[`ExecutionArchiveReliability`](ExecutionArchiveReliability.md)\>

可靠性证据；`markers` 列出异常事件及其动作和结果。

#### Throws

EXECUTION_ARCHIVE_NOT_FOUND - 没有可见的执行使用这个 id。

TRACE_NOT_FOUND - Trace 不存在，或已被整条删除。

TRACE_INDEXING - Trace 已受理但尚未完成索引；可重试。

TRACE_INDEX_FAILED - 该 Trace 的所有批次都索引失败。

TRACE_ANALYTICAL_UNAVAILABLE - 无法读取分析索引；可重试。

#### Remarks

REST 对应接口：`GET /v1/projects/{projectId}/observation/executions/{executionId}/reliability`。

### session()

```ts
session(context, executionId): Promise<ExecutionArchiveSession>;
```

返回一个执行的消息和 Trace 节点。

#### Parameters

##### context

`CallContext`

调用上下文；携带调用方身份、项目范围，以及可选的中止信号。

##### executionId

`string`

执行 id；即 Trace id，单个子 Agent 执行为 `traceId:spanId`。

#### Returns

`Promise`\<[`ExecutionArchiveSession`](ExecutionArchiveSession.md)\>

会话；id 含有 Span id 时只覆盖该子 Agent 执行。

#### Throws

EXECUTION_ARCHIVE_NOT_FOUND - id 格式不合法，或不属于任何可见的执行。

TRACE_NOT_FOUND - Trace 不存在，或已被整条删除。

TRACE_INDEXING - Trace 已受理但尚未完成索引；可重试。

TRACE_INDEX_FAILED - 该 Trace 的所有批次都索引失败。

#### Remarks

REST 对应接口：`GET /v1/projects/{projectId}/observation/session?executionId={executionId}`。

#### Example

```ts
import type { ExecutionArchiveService } from './execution-archive-service';
import type { CallContext } from '../../foundation/common/context/call-context';

declare const service: ExecutionArchiveService;
declare const context: CallContext;
declare const executionId: string;

const session = await service.session(context, executionId);
console.log(session.interactions.length);
```
