# Interface: TraceEvidenceService

把 Trace 版本冻结为不可变的证据，供后续分析使用。

## Remarks

权限范围：快照只对创建它的主体可见。
跨请求状态：快照以 `key` 标识；同一个 key 配合相同的 Trace 和版本总是得到相同的证据。
调用方：`apps/server/src/controllers/observation/observation.ts`、`packages/core/evaluation/application/trajectory-native.ts`、`packages/core/diagnosis/application/diagnosis-evidence.ts`。

## Extended by

- [`ObservationService`](ObservationService.md)

## Methods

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
