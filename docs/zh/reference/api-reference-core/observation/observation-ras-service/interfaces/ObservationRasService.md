# Interface: ObservationRasService

记录 RAS 事件并按任务汇总。

## Remarks

权限范围：事件按项目和工作空间隔离；项目管理员之外的调用方只能读取自己上报的事件。
调用方：`apps/server/src/controllers/observation/observation-ingest.ts`、`apps/server/src/controllers/foundation/device-management/device-control.ts`。

## Methods

### countAnomalies()

```ts
countAnomalies(context, taskIds): Promise<Readonly<Record<string, RasTaskFaultSummary>>>;
```

统计给定任务的异常。

#### Parameters

##### context

`WorkspaceContext`

调用上下文；携带调用方身份、项目与工作空间范围，以及可选的中止信号。

##### taskIds

readonly `string`[]

要统计的任务。

#### Returns

`Promise`\<`Readonly`\<`Record`\<`string`, [`RasTaskFaultSummary`](RasTaskFaultSummary.md)\>\>\>

每个被请求任务的异常数和故障标记；没有请求任何任务时为空记录。

#### Remarks

调用方：`packages/core/observation/application/indexed-execution-archive.ts`。

### deleteTasks()

```ts
deleteTasks(context, taskIds): Promise<{
  deleted: {
     executions: number;
     ras: number;
     sessions: number;
  };
  taskIds: readonly string[];
}>;
```

删除给定任务的 RAS 事件。

#### Parameters

##### context

`WorkspaceContext`

调用上下文；携带调用方身份、项目与工作空间范围，以及可选的中止信号。

##### taskIds

readonly `string`[]

要删除事件的任务。

#### Returns

`Promise`\<\{
  `deleted`: \{
     `executions`: `number`;
     `ras`: `number`;
     `sessions`: `number`;
  \};
  `taskIds`: readonly `string`[];
\}\>

传入的任务 id 和被删除的 RAS 事件数；`executions` 和 `sessions` 恒为零。

#### Remarks

删除：只移除 RAS 事件；任务的执行和会话会保留。
权限范围：工作空间内所有调用方的事件都会被删除。
REST 对应接口：`DELETE /v1/projects/{projectId}/observation/ingest/ras-events`。

### listEvents()

```ts
listEvents(context, input): Promise<{
  events: readonly RasEvent[];
  executionId: string | null;
}>;
```

列出给定任务的最新 RAS 事件。

#### Parameters

##### context

`WorkspaceContext`

调用上下文；携带调用方身份、项目与工作空间范围，以及可选的中止信号。

##### input

要读取的任务 id 和事件的最大数量；没有给出 id 时读取全部任务。

###### limit

`number`

###### taskIds

readonly `string`[]

#### Returns

`Promise`\<\{
  `events`: readonly [`RasEvent`](RasEvent.md)[];
  `executionId`: `string` \| `null`;
\}\>

事件列表，最新的在前；只有恰好请求一个任务且有执行匹配时才设置 `executionId`。

#### Remarks

REST 对应接口：`GET /v1/projects/{projectId}/observation/ingest/ras-events?taskIds={taskIds}&limit={limit}`。

### listRecentTraces()

```ts
listRecentTraces(context, limit): Promise<readonly RasTaskTrace[]>;
```

列出最近有 RAS 事件的任务。

#### Parameters

##### context

`WorkspaceContext`

调用上下文；携带调用方身份、项目与工作空间范围，以及可选的中止信号。

##### limit

`number`

任务的最大数量；最多 200。

#### Returns

`Promise`\<readonly [`RasTaskTrace`](RasTaskTrace.md)[]\>

每个有匹配执行的任务一项，最新的在前。

#### Throws

OBSERVATION_RAS_SCAN_LIMIT - 最新任务的事件超过 20000 条；可重试。

#### Remarks

REST 对应接口：`GET /v1/projects/{projectId}/observation/ingest/ras-events?summary=1`。

### recordEvents()

```ts
recordEvents(context, events): Promise<{
  ids: readonly string[];
  written: number;
}>;
```

记录一批 RAS 事件。

#### Parameters

##### context

`WorkspaceContext`

调用上下文；携带调用方身份、项目与工作空间范围，以及可选的中止信号。

##### events

readonly [`RasEventInput`](RasEventInput.md)[]

要记录的事件；调用方负责校验必填字段和时间戳。

#### Returns

`Promise`\<\{
  `ids`: readonly `string`[];
  `written`: `number`;
\}\>

新存储的事件数，以及按输入顺序对应的每个事件的存储记录 id。

#### Throws

OBSERVATION_RAS_INPUT_INVALID - `taskId` 或 `deliveryId` 超过 512 个字符。

OBSERVATION_RAS_DELIVERY_CONFLICT - 同一任务下的同一投递 id 已用不同的内容记录过。

#### Remarks

幂等：内容相同的事件重复投递时只存储一次，并返回先前的 id。
REST 对应接口：`POST /v1/projects/{projectId}/observation/ingest/ras-events`。

#### Example

```ts
import type { ObservationRasService } from './observation-ras-service';
import type { WorkspaceContext } from '../../foundation/common/context/call-context';

declare const service: ObservationRasService;
declare const context: WorkspaceContext;

const result = await service.recordEvents(context, [
  { taskId: 'task-1', deliveryId: 'delivery-1', type: 'anomaly', anomalyKind: 'tool_error', severity: 'high' },
]);
console.log(result.written);
```

### summarizeTasks()

```ts
summarizeTasks(context, taskIds): Promise<Readonly<Record<string, RasTaskSummary>>>;
```

汇总给定任务的 RAS 事件。

#### Parameters

##### context

`WorkspaceContext`

调用上下文；携带调用方身份、项目与工作空间范围，以及可选的中止信号。

##### taskIds

readonly `string`[]

要汇总的任务。

#### Returns

`Promise`\<`Readonly`\<`Record`\<`string`, [`RasTaskSummary`](RasTaskSummary.md)\>\>\>

每个请求的任务 id 对应一份摘要；没有事件的任务计数为零。

#### Throws

OBSERVATION_RAS_SCAN_LIMIT - 请求的任务包含超过 20000 条事件；可重试。

#### Remarks

REST 对应接口：`GET /v1/projects/{projectId}/observation/ingest/ras-events?summary=1&taskIds={taskIds}`。
