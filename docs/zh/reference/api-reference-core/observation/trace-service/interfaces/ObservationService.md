# Interface: ObservationService

受理 Trace 批次并读取已索引的 Trace。

## Remarks

权限范围：调用限定在 `context` 携带的项目和工作空间内；读取只返回调用方自己上报的批次，项目管理员除外。
跨请求状态：批次以回执 id 标识，Trace 以 Trace id 标识；受理之后开始索引。
调用方：`apps/server/src/controllers/observation/observation.ts`、`packages/core/evaluation/adapters/device-execution.ts`、`packages/core/coding-demo/application/device-runs.ts`。

## Extends

- [`TraceTransferService`](TraceTransferService.md)
- [`TraceEvidenceService`](TraceEvidenceService.md)
- [`NativeTraceCollaborationService`](../../observation-relationships-service/interfaces/NativeTraceCollaborationService.md)

## Methods

### acceptOtlp()

```ts
acceptOtlp(
   context, 
   content, 
   key?, 
   wire?, 
   metadata?
): Promise<TraceBatchReceipt>;
```

受理一次 OTLP Trace 导出，导出中必须至少包含一个 Span。

#### Parameters

##### context

`WorkspaceContext`

调用上下文；携带调用方身份、项目与工作空间范围，以及可选的中止信号。

##### content

`Uint8Array`

原始 OTLP 请求体；JSON 或 protobuf，可选 gzip 压缩。

##### key?

`string`

幂等键；缺省时为内容摘要。

##### wire?

[`OtlpWireFormat`](OtlpWireFormat.md)

请求体的媒体类型、压缩方式和大小上限；缺省时按未压缩的 JSON 读取。

##### metadata?

[`OtlpIntakeMetadata`](OtlpIntakeMetadata.md)

随批次存储的观测信息。

#### Returns

`Promise`\<[`TraceBatchReceipt`](TraceBatchReceipt.md)\>

已存储批次的回执；新批次的状态为 `accepted`。

#### Throws

TRACE_INVALID_OTLP - 请求体无法解码、某个 Span 不合法，或导出数据中没有 Span。

TRACE_PAYLOAD_TOO_LARGE - 解码后的请求体超过 `wire.maxBytes`。

TRACE_RECEIPT_CONFLICT - 该 key 已用于内容不同的批次。

OBSERVATION_TRACE_DELETED - 导出数据包含已删除的 Trace。

TRACE_ARTIFACT_UNAVAILABLE - 批次无法存储。

TRACE_STORAGE_UNAVAILABLE - 事务存储未提交；可重试。

#### Remarks

幂等：同一个 `key` 配合相同的字节会返回已有回执，不论其状态。
REST 对应接口：`POST /v1/projects/{projectId}/observation/traces`。

#### Example

```ts
import type { ObservationService } from './trace-service';
import type { WorkspaceContext } from '../../foundation/common/context/call-context';

declare const service: ObservationService;
declare const context: WorkspaceContext;
declare const body: Uint8Array;

const receipt = await service.acceptOtlp(context, body, 'client-retry-1');
console.log(receipt.state);
```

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

#### Inherited from

[`TraceTransferService`](TraceTransferService.md).[`exportTrace`](TraceTransferService.md#exporttrace)

### freeze()

```ts
freeze(
   context, 
   traceId, 
   input, 
   key
): Promise<TraceEvidence>;
```

把 Trace 的当前版本，或其中单个子 Agent 执行的当前版本，冻结为证据。

#### Parameters

##### context

`WorkspaceContext`

调用上下文；携带调用方身份、项目与工作空间范围，以及可选的中止信号。

##### traceId

`string`

目标 Trace id；32 位小写十六进制字符。

##### input

调用方已读取的版本；`executionSpanId` 把证据收窄到一个子 Agent 执行，`includeTeam` 加入团队负责人执行的团队投影。

###### executionSpanId?

`string`

###### includeTeam?

`boolean`

###### revision

`string`

##### key

`string`

幂等键；1 到 512 个可见 ASCII 字符。

#### Returns

`Promise`\<[`TraceEvidence`](TraceEvidence.md)\>

冻结的证据；`artifact` 保存 JSON 格式的 Trace 包。

#### Throws

TRACE_INVALID_SNAPSHOT - `traceId`、`revision` 或 `key` 格式错误，或者 `includeTeam` 与 `executionSpanId` 同时使用。

TRACE_SNAPSHOT_CONFLICT - 该 key 已经保存了另一个 Trace 或版本的快照。

TRACE_REVISION_CHANGED - Trace 已不处于请求的版本。

TRACE_NOT_FOUND - Trace 不存在、已被整条删除，或 `executionSpanId` 未选中任何子 Agent 执行。

TRACE_INDEXING - Trace 已受理但尚未完成索引；可重试。

TRACE_INDEX_FAILED - 该 Trace 的所有批次都索引失败。

TRACE_ANALYTICAL_UNAVAILABLE - 无法读取分析索引，或 Trace 没有可见 Span；可重试。

TRACE_ARTIFACT_UNAVAILABLE - 证据制品无法写入。

#### Remarks

幂等：重试时沿用同一个 `key`；Trace 和版本都相同的重试会直接返回已存储的证据，不再读取 Trace。
取消：每次访问存储之前检查 `context.signal`。
REST 对应接口：`POST /v1/projects/{projectId}/observation/traces/{traceId}/snapshots`。

#### Example

```ts
import type { TraceEvidenceService } from './trace-service';
import type { WorkspaceContext } from '../../foundation/common/context/call-context';

declare const service: TraceEvidenceService;
declare const context: WorkspaceContext;
declare const traceId: string;
declare const revision: string;

const evidence = await service.freeze(context, traceId, { revision }, 'evaluation-run-1');
console.log(evidence.artifact.id);
```

#### Inherited from

[`TraceEvidenceService`](TraceEvidenceService.md).[`freeze`](TraceEvidenceService.md#freeze)

### getFrozenSnapshot()

```ts
getFrozenSnapshot(
   context, 
   traceId, 
   artifact
): Promise<TraceEvidence>;
```

返回与某个制品匹配的冻结快照。

#### Parameters

##### context

`WorkspaceContext`

调用上下文；携带调用方身份、项目与工作空间范围，以及可选的中止信号。

##### traceId

`string` \| `undefined`

要匹配的 Trace id；缺省时匹配任意 Trace。

##### artifact

`Pick`\<`ArtifactRef`, `"id"` \| `"revision"` \| `"digest"`\>

快照必须匹配的制品 id、版本和摘要。

#### Returns

`Promise`\<[`TraceEvidence`](TraceEvidence.md)\>

已存储的证据，附带完整的制品引用。

#### Throws

TRACE_SNAPSHOT_NOT_FOUND - 调用方的快照中没有匹配该制品 id 的，或其版本或摘要不一致。

#### Remarks

权限范围：只返回调用方自己创建的快照。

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

`Promise`\<[`CollaborationPage`](../../observation-relationships-service/interfaces/CollaborationPage.md)\>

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

#### Inherited from

[`NativeTraceCollaborationService`](../../observation-relationships-service/interfaces/NativeTraceCollaborationService.md).[`getNativeCollaboration`](../../observation-relationships-service/interfaces/NativeTraceCollaborationService.md#getnativecollaboration)

### getRaw()

```ts
getRaw(context, id): Promise<Uint8Array<ArrayBufferLike>>;
```

按受理时的原样返回一个批次的字节。

#### Parameters

##### context

`WorkspaceContext`

调用上下文；携带调用方身份、项目与工作空间范围，以及可选的中止信号。

##### id

`string`

回执 id；UUID。

#### Returns

`Promise`\<`Uint8Array`\<`ArrayBufferLike`\>\>

已存储的字节；即原始 OTLP 请求体、标准化后的 OTLP JSON 或导入的文件。

#### Throws

TRACE_RECEIPT_NOT_FOUND - 调用方看不到这个回执 id 的批次。

OBSERVATION_TRACE_DELETED - 批次中的某个 Trace 已被删除。

TRACE_ARTIFACT_UNAVAILABLE - 无法读取批次制品。

TRACE_ARTIFACT_DAMAGED - 已存储的字节与摘要不再一致。

#### Remarks

REST 对应接口：`GET /v1/projects/{projectId}/observation/trace-batches/{receiptId}/raw`。

### getReceipt()

```ts
getReceipt(context, id): Promise<TraceBatchReceipt>;
```

返回一个批次的回执。

#### Parameters

##### context

`WorkspaceContext`

调用上下文；携带调用方身份、项目与工作空间范围，以及可选的中止信号。

##### id

`string`

回执 id；UUID。

#### Returns

`Promise`\<[`TraceBatchReceipt`](TraceBatchReceipt.md)\>

回执及其当前的索引状态。

#### Throws

TRACE_RECEIPT_NOT_FOUND - 调用方看不到这个回执 id 的批次。

#### Remarks

REST 对应接口：`GET /v1/projects/{projectId}/observation/trace-batches/{receiptId}`。

### getTeamTraceView()

```ts
getTeamTraceView(context, id): Promise<TeamTraceView>;
```

读取团队负责人 Trace 所属的团队运行，不冻结证据。

#### Parameters

##### context

`WorkspaceContext`

调用上下文；携带调用方身份、项目与工作空间范围，以及可选的中止信号。

##### id

`string`

团队负责人的 Trace ID。

#### Returns

`Promise`\<[`TeamTraceView`](../type-aliases/TeamTraceView.md)\>

能构建时返回合并视图，否则返回改为展示记录历史的原因。

#### Remarks

该调用最多等待原生成员执行 10 秒；超时时状态为 `unavailable`。
取消：honors `context.signal`。
调用方：`apps/server/src/controllers/observation/observation.ts`。
REST 对应接口：`GET /v1/projects/{projectId}/observation/traces/{traceId}/team-view`。

### getTraceDetail()

```ts
getTraceDetail(
   context, 
   id, 
   executionSpanId?
): Promise<ObservationTraceDetail>;
```

返回 Trace 及其全部可见 Span。

#### Parameters

##### context

`WorkspaceContext`

调用上下文；携带调用方身份、项目与工作空间范围，以及可选的中止信号。

##### id

`string`

Trace id；32 位小写十六进制字符。

##### executionSpanId?

`string`

单个子 Agent 执行的 Span id；此时详情只覆盖该执行。

#### Returns

`Promise`\<[`ObservationTraceDetail`](ObservationTraceDetail.md)\>

Trace 详情；索引仍在进行时 `indexing` 为 `true`。

#### Throws

TRACE_NOT_FOUND - Trace 不存在、已被整条删除，或 `executionSpanId` 未选中任何子 Agent 执行。

TRACE_INDEXING - Trace 已受理但尚未完成索引；可重试。

TRACE_INDEX_FAILED - 该 Trace 的所有批次都索引失败。

TRACE_ANALYTICAL_UNAVAILABLE - 无法读取分析索引；可重试。

TRACE_STORAGE_UNAVAILABLE - 事务存储未提交；可重试。

#### Remarks

REST 对应接口：`GET /v1/projects/{projectId}/observation/traces/{traceId}`。

#### Example

```ts
import type { ObservationService } from './trace-service';
import type { WorkspaceContext } from '../../foundation/common/context/call-context';

declare const service: ObservationService;
declare const context: WorkspaceContext;
declare const traceId: string;

const detail = await service.getTraceDetail(context, traceId);
console.log(detail.trace.status, detail.spans.length);
```

### getTraceSpanPage()

```ts
getTraceSpanPage(
   context, 
   id, 
   page
): Promise<ObservationTraceSpanPage>;
```

读取 Trace 的一页 Span。

#### Parameters

##### context

`WorkspaceContext`

调用上下文；携带调用方身份、项目与工作空间范围，以及可选的中止信号。

##### id

`string`

Trace id；32 位小写十六进制字符。

##### page

[`TraceSpanPageQuery`](TraceSpanPageQuery.md)

页大小、上一页的游标，以及可选的聚焦 Span。

#### Returns

`Promise`\<[`ObservationTraceSpanPage`](ObservationTraceSpanPage.md)\>

该页数据；`spans` 最多包含 `page.limit` 个 Span，外加 `page.focus` 的祖先 Span。

#### Throws

TRACE_NOT_FOUND - Trace 不存在，或已被整条删除。

TRACE_INDEXING - Trace 已受理但尚未完成索引；可重试。

TRACE_INDEX_FAILED - 该 Trace 的所有批次都索引失败。

TRACE_INVALID_PAGE - `page.cursor` 格式不合法，或属于另一条 Trace。

TRACE_SPAN_PAGE_STALE - 签发游标之后 Trace 的版本发生了变化；可重试。

TRACE_PROJECTION_INPUT_INVALID - `page.limit` 不是 1 到 100 的整数，或 `page.focus` 不是 16 位十六进制的 Span id。

TRACE_ANALYTICAL_UNAVAILABLE - 无法读取分析索引；可重试。

#### Remarks

REST 对应接口：`GET /v1/projects/{projectId}/observation/traces/{traceId}?spanLimit=&spanCursor=&spanId=`。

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

#### Inherited from

[`TraceTransferService`](TraceTransferService.md).[`importTrace`](TraceTransferService.md#importtrace)

### listTraces()

```ts
listTraces(context, page): Promise<Page<ObservationTraceSummary>>;
```

按 Trace id 升序列出已索引的 Trace。

#### Parameters

##### context

`WorkspaceContext`

调用上下文；携带调用方身份、项目与工作空间范围，以及可选的中止信号。

##### page

`Required`\<`PageRequest`\>

页大小和上一页最后一项的 Trace id。

#### Returns

`Promise`\<`Page`\<[`ObservationTraceSummary`](ObservationTraceSummary.md)\>\>

一页摘要；尚未索引的 Trace 不在其中。

#### Throws

TRACE_STORAGE_UNAVAILABLE - 事务存储未提交；可重试。

TRACE_ANALYTICAL_UNAVAILABLE - 无法读取分析索引；可重试。

#### Remarks

REST 对应接口：`GET /v1/projects/{projectId}/observation/traces`。
