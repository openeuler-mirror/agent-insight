# Interface: ReportedCollaborationsService

记录并读取框架以事件和会话绑定形式上报的协作。

## Remarks

权限范围：协作按项目、工作空间和主体隔离。
调用方：`apps/server/src/controllers/observation/observation-relationships.ts`、`packages/core/observation/application/telemetry-ingestion.ts`。

## Methods

### bindCollaboration()

```ts
bindCollaboration(context, input): Promise<CollaborationBindingInput & object>;
```

把协作中的一个会话绑定到包含它的 Trace 会话。

#### Parameters

##### context

`WorkspaceContext`

调用上下文；携带调用方身份、项目与工作空间范围，以及可选的中止信号。

##### input

[`CollaborationBindingInput`](CollaborationBindingInput.md)

协作、被上报的会话，以及它绑定到的 Trace 会话。

#### Returns

`Promise`\<[`CollaborationBindingInput`](CollaborationBindingInput.md) & `object`\>

绑定信息，附带 `result` 及其创建时间。

#### Throws

OBSERVATION_RELATIONSHIP_CONFLICT - 该会话已绑定到另一个 Trace 会话。

#### Remarks

幂等：内容相同的绑定重复投递时返回 `duplicate`，并带上首次接收的时间。
REST 对应接口：`POST /v1/projects/{projectId}/observation/ingest/collaborations/sessions`。

### getCollaboration()

```ts
getCollaboration(
   context, 
   collaborationId, 
   page
): Promise<CollaborationPage>;
```

返回协作的一页。

#### Parameters

##### context

`WorkspaceContext`

调用上下文；携带调用方身份、项目与工作空间范围，以及可选的中止信号。

##### collaborationId

`string`

协作的 id。

##### page

首个事件从 0 开始的偏移量和页大小。

###### limit

`number`

###### offset

`number`

#### Returns

`Promise`\<[`CollaborationPage`](CollaborationPage.md)\>

该协作的一页。

#### Throws

OBSERVATION_RELATIONSHIP_NOT_FOUND - 调用方名下没有这个 id 的协作。

GOAL_PLUS_TRACE_LOOKUP_LIMIT - 翻阅 GoalPlus 协作的已索引 Trace 时游标不再前进，或超过 2000 条 Trace。

#### Remarks

REST 对应接口：`GET /v1/projects/{projectId}/observation/collaborations/{collaborationId}`。

### listCollaborations()

```ts
listCollaborations(context, page): Promise<{
  items: readonly CollaborationSummary[];
  nextCursor: string | null;
}>;
```

列出调用方上报的协作和 GoalPlus 协作。

#### Parameters

##### context

`WorkspaceContext`

调用上下文；携带调用方身份、项目与工作空间范围，以及可选的中止信号。

##### page

协作的最大数量和上一页的游标。

###### cursor?

`string`

###### limit

`number`

#### Returns

`Promise`\<\{
  `items`: readonly [`CollaborationSummary`](CollaborationSummary.md)[];
  `nextCursor`: `string` \| `null`;
\}\>

一页数据，按最后修改时间降序排列。

#### Throws

OBSERVATION_RELATIONSHIP_SCAN_LIMIT - 上报的协作超过 2000 个。

OBSERVATION_CURSOR_INVALID - `cursor` 不是为本次查询签发的，或指向已不存在的协作。

#### Remarks

REST 对应接口：`GET /v1/projects/{projectId}/observation/collaborations`。

### recordCollaboration()

```ts
recordCollaboration(context, input): Promise<{
  collaborationId: string;
  detailApiPath: string;
  eventId: string;
  fromAnchor: {
     candidates?: unknown[];
     message?: string;
     orderIndex?: number;
     position?: {
        interactionIndex: number;
     };
     spanId?: string;
     status: string;
  };
  receivedAt: string;
  result: "created" | "duplicate";
  traceResolution: {
     from: string;
     to: string;
  };
}>;
```

记录一个上报的协作事件。

#### Parameters

##### context

`WorkspaceContext`

调用上下文；携带调用方身份、项目与工作空间范围，以及可选的中止信号。

##### input

[`CollaborationEventInput`](CollaborationEventInput.md)

事件，包含协作、会话 id、描述和可选的锚点。

#### Returns

`Promise`\<\{
  `collaborationId`: `string`;
  `detailApiPath`: `string`;
  `eventId`: `string`;
  `fromAnchor`: \{
     `candidates?`: `unknown`[];
     `message?`: `string`;
     `orderIndex?`: `number`;
     `position?`: \{
        `interactionIndex`: `number`;
     \};
     `spanId?`: `string`;
     `status`: `string`;
  \};
  `receivedAt`: `string`;
  `result`: `"created"` \| `"duplicate"`;
  `traceResolution`: \{
     `from`: `string`;
     `to`: `string`;
  \};
\}\>

回执；`result` 为 `created` 或 `duplicate`，`traceResolution` 给出两个会话的绑定状态，`detailApiPath` 是读取该协作的路径。

#### Throws

OBSERVATION_RELATIONSHIP_CONFLICT - 同一协作下的同一事件 id 已用不同的内容记录过。

#### Remarks

幂等：内容相同的事件重复投递时返回 `duplicate`，并带上首次接收的时间。
REST 对应接口：`POST /v1/projects/{projectId}/observation/ingest/collaborations/events`。

#### Example

```ts
import type { ReportedCollaborationsService } from './observation-relationships-service';
import type { WorkspaceContext } from '../../foundation/common/context/call-context';

declare const service: ReportedCollaborationsService;
declare const context: WorkspaceContext;

const receipt = await service.recordCollaboration(context, {
  collaborationId: 'release-1',
  eventId: 'event-1',
  fromSessionId: 'leader',
  toSessionId: 'worker',
  description: 'delegate the build',
});
console.log(receipt.result);
```

### relinkCollaboration()

```ts
relinkCollaboration(context, collaborationId): Promise<{
  collaborationId: string;
  status: "pending" | "resolved";
}>;
```

返回协作当前的解析状态。

#### Parameters

##### context

`WorkspaceContext`

调用上下文；携带调用方身份、项目与工作空间范围，以及可选的中止信号。

##### collaborationId

`string`

协作的 id。

#### Returns

`Promise`\<\{
  `collaborationId`: `string`;
  `status`: `"pending"` \| `"resolved"`;
\}\>

协作中的每个会话都已解析时为 `resolved`，否则为 `pending`。

#### Throws

OBSERVATION_RELATIONSHIP_NOT_FOUND - 调用方名下没有这个 id 的协作。

GOAL_PLUS_TRACE_LOOKUP_LIMIT - 翻阅 GoalPlus 协作的已索引 Trace 时游标不再前进，或超过 2000 条 Trace。

#### Remarks

REST 对应接口：`POST /v1/projects/{projectId}/observation/collaborations/relink`。
