# Interface: TraceTransferService

文件导入与采集器上报分别受理。输入为导出文件的原始 JSON 字节。

## Remarks

调用方：`apps/server/src/controllers/observation/observation.ts`。

## Extended by

- [`ObservationService`](ObservationService.md)

## Methods

### exportTrace()

```ts
exportTrace(context, traceId): Promise<Uint8Array<ArrayBufferLike>>;
```

把 Trace 导出为 Trace 包文件。

#### Parameters

##### context

`WorkspaceContext`

调用上下文；携带调用方身份、项目与工作空间范围，以及可选的中止信号。

##### traceId

`string`

目标 Trace id；32 位小写十六进制字符。

#### Returns

`Promise`\<`Uint8Array`\<`ArrayBufferLike`\>\>

`version: 2` Trace 包的 UTF-8 JSON 字节，可再次被 `importTrace` 导入。

#### Throws

TRACE_NOT_FOUND - Trace 不存在，或已被整条删除。

TRACE_INDEXING - Trace 已受理但尚未完成索引；可重试。

TRACE_INDEX_FAILED - 该 Trace 的所有批次都索引失败。

TRACE_EXPORT_UNAVAILABLE - Trace 没有可导出的 Span；可重试。

TRACE_ANALYTICAL_UNAVAILABLE - 无法读取分析索引；可重试。

TRACE_STORAGE_UNAVAILABLE - 事务存储未提交；可重试。

#### Remarks

REST 对应接口：`GET /v1/projects/{projectId}/observation/traces/{traceId}/export`。

### importTrace()

```ts
importTrace(context, content): Promise<TraceImportResult>;
```

导入 Trace 包文件，并等待它完成索引。

#### Parameters

##### context

`WorkspaceContext`

调用上下文；携带调用方身份、项目与工作空间范围，以及可选的中止信号。

##### content

`Uint8Array`

Trace 包的原始 JSON 字节，`version: 1` 或 `version: 2`。

#### Returns

`Promise`\<[`TraceImportResult`](../type-aliases/TraceImportResult.md)\>

导入结果；批次完成索引后 Promise 才兑现。

#### Throws

TRACE_INVALID_FORMAT - 内容不是受支持的 Trace 包，或含有不合法的 Span。

OBSERVATION_TRACE_DELETED - 文件中的某个 Trace 已被删除，不能再次导入。

TRACE_INDEX_FAILED - 导入批次的索引以失败结束。

TRACE_IMPORT_PENDING - 6 秒后批次仍未完成索引；可重试。

TRACE_ARTIFACT_UNAVAILABLE - 文件无法存储。

TRACE_STORAGE_UNAVAILABLE - 事务存储未提交；可重试。

#### Remarks

幂等：不需要键；回执键就是内容摘要，因此再次导入同一文件会继续轮询已有的回执。
取消：等待索引期间检查 `context.signal`。
REST 对应接口：`POST /v1/projects/{projectId}/observation/traces/imports`。

#### Example

```ts
import type { TraceTransferService } from './trace-service';
import type { WorkspaceContext } from '../../foundation/common/context/call-context';

declare const service: TraceTransferService;
declare const context: WorkspaceContext;
declare const file: Uint8Array;

const result = await service.importTrace(context, file);
console.log(result.rootExecutionId);
```
