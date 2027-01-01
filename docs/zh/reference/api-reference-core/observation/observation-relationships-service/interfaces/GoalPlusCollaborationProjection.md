# Interface: GoalPlusCollaborationProjection

把 GoalPlus 快照投影为协作。

## Remarks

调用方：`packages/core/observation/adapters/reported-collaboration-records.ts`。

## Methods

### detail()

```ts
detail(
   context, 
   collaborationId, 
   page
): Promise<CollaborationPage | undefined>;
```

返回 GoalPlus 协作的一页。

#### Parameters

##### context

`WorkspaceContext`

调用上下文；携带调用方身份、项目与工作空间范围，以及可选的中止信号。

##### collaborationId

`string`

id，形式为 `goal-plus-` 后接 64 位十六进制字符。

##### page

首个 Agent 会话从 0 开始的偏移量和页大小。

###### limit

`number`

###### offset

`number`

#### Returns

`Promise`\<[`CollaborationPage`](CollaborationPage.md) \| `undefined`\>

该协作；没有目标能产生这个 id 时为 `undefined`。

#### Throws

GOAL_PLUS_TRACE_LOOKUP_LIMIT - 翻阅已索引的 Trace 时游标不再前进，或超过 2000 条 Trace。

#### Remarks

取消：每读取一页已索引的 Trace 之前检查 `context.signal`。

### list()

```ts
list(context): Promise<CollaborationSummary[]>;
```

为每个数据源的每个目标列出一个协作。

#### Parameters

##### context

`WorkspaceContext`

调用上下文；携带调用方身份、项目与工作空间范围，以及可选的中止信号。

#### Returns

`Promise`\<[`CollaborationSummary`](CollaborationSummary.md)[]\>

协作列表；其 `sourceType` 为 `goal-plus-semantic`。
