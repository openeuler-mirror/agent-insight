# Interface: NativeTraceCollaborationService

读取 Trace 中各 Agent 会话之间体现出的协作。

## Remarks

调用方：`apps/server/src/controllers/observation/observation.ts`。

## Extended by

- [`ObservationService`](../../trace-service/interfaces/ObservationService.md)

## Methods

### getNativeCollaboration()

```ts
getNativeCollaboration(
   context, 
   traceId, 
   page
): Promise<CollaborationPage>;
```

返回从 Trace 派生的协作事件。

#### Parameters

##### context

`WorkspaceContext`

调用上下文；携带调用方身份、项目与工作空间范围，以及可选的中止信号。

##### traceId

`string`

Trace id；32 位小写十六进制字符。

##### page

首个事件从 0 开始的偏移量和页大小。

###### limit

`number`

###### offset

`number`

#### Returns

`Promise`\<[`CollaborationPage`](CollaborationPage.md)\>

一页数据；事件通过 `automaticEvents` 返回，`events` 恒为空。

#### Throws

TRACE_NOT_FOUND - Trace 不存在，或已被整条删除。

TRACE_INDEXING - Trace 已受理但尚未完成索引；可重试。

TRACE_INDEX_FAILED - 该 Trace 的所有批次都索引失败。

TRACE_ANALYTICAL_UNAVAILABLE - 无法读取分析索引；可重试。

TRACE_STORAGE_UNAVAILABLE - 事务存储未提交；可重试。

#### Remarks

REST 对应接口：`GET /v1/projects/{projectId}/observation/traces/{traceId}/collaboration`。

#### Example

```ts
import type { NativeTraceCollaborationService } from './observation-relationships-service';
import type { WorkspaceContext } from '../../foundation/common/context/call-context';

declare const service: NativeTraceCollaborationService;
declare const context: WorkspaceContext;
declare const traceId: string;

const page = await service.getNativeCollaboration(context, traceId, { offset: 0, limit: 100 });
console.log(page.total);
```
