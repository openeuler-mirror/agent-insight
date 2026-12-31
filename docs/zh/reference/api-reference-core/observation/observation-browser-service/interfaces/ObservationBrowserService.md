# Interface: ObservationBrowserService

浏览已记录的执行，并计算看板和集群分析数据。

## Remarks

权限范围：读取只返回调用方自己的执行，项目管理员除外。
调用方：`apps/server/src/controllers/observation/observation-browser.ts`、`packages/core/diagnosis/application/diagnosis-execution-queries.ts`、`packages/core/coding-demo/application/coding-demo.ts`。

## Properties

### executionSets?

```ts
readonly executionSets?: ObservationExecutionSetIndex;
```

由调用方维护的执行集合的索引；浏览器在没有分析索引的情况下运行时缺省。

## Methods

### compareVersions()

```ts
compareVersions(context, query): Promise<VersionCompare>;
```

按版本标签分组对比执行。

#### Parameters

##### context

`WorkspaceContext`

调用上下文；携带调用方身份、项目与工作空间范围，以及可选的中止信号。

##### query

[`VersionAnalysisQuery`](../../observation-version-service/interfaces/VersionAnalysisQuery.md)

与版本 Trace 列表共用的筛选条件。

#### Returns

`Promise`\<[`VersionCompare`](../../observation-version-service/interfaces/VersionCompare.md)\>

每个版本标签的指标，以及执行所提问题的指标。

#### Throws

TRACE_STORAGE_UNAVAILABLE - 事务存储未提交；可重试。

TRACE_ANALYTICAL_UNAVAILABLE - 无法读取分析索引；可重试。

#### Remarks

REST 对应接口：`GET /v1/projects/{projectId}/observation/version-analysis/compare`。

### deleteAgent()

```ts
deleteAgent(context, id): Promise<number>;
```

删除一个 Agent 的全部执行。

#### Parameters

##### context

`WorkspaceContext`

调用上下文；携带调用方身份、项目与工作空间范围，以及可选的中止信号。

##### id

`string`

`listAgents` 返回的 Agent id。

#### Returns

`Promise`\<`number`\>

被删除的执行记录数。

#### Throws

OBSERVATION_INDEXED_TRACE_READ_ONLY - 服务在未接入删除存储的情况下运行。

OBSERVATION_RECORD_NOT_FOUND - 不存在这个 id 的 Agent。

OBSERVATION_AGENT_SYSTEM_PROTECTED - 该 Agent 有归属于系统的执行。

OBSERVATION_DELETE_FORBIDDEN - 该 Agent 的某个执行由其他调用方上报。

OBSERVATION_DELETE_INDEXING - 该 Agent 的某个 Trace 仍在索引中，或在删除期间发生了变化；可重试。

#### Remarks

REST 对应接口：`DELETE /v1/projects/{projectId}/observation/agents/{id}`。

### deleteExecutions()

```ts
deleteExecutions(context, selector): Promise<number>;
```

删除选择器匹配到的执行。

#### Parameters

##### context

`WorkspaceContext`

调用上下文；携带调用方身份、项目与工作空间范围，以及可选的中止信号。

##### selector

[`ExecutionSelector`](../type-aliases/ExecutionSelector.md)

要删除的执行；匹配到的都会被删除。

#### Returns

`Promise`\<`number`\>

被删除的执行记录数。

#### Throws

OBSERVATION_INDEXED_TRACE_READ_ONLY - 服务在未接入删除存储的情况下运行。

OBSERVATION_RECORD_NOT_FOUND - 没有执行匹配该选择器，或匹配到的执行没有 Trace。

OBSERVATION_DELETE_LIMIT - 选择器覆盖的可删除条目超过 2000 个。

OBSERVATION_DELETE_FORBIDDEN - 匹配到的 Trace 由其他调用方上报。

OBSERVATION_DELETE_INDEXING - 匹配到的 Trace 仍在索引中，或在删除期间发生了变化；可重试。

#### Remarks

删除：主执行会删除整条 Trace；子 Agent 执行只删除它自己的 Span。
REST 对应接口：`DELETE /v1/projects/{projectId}/observation/data`。

### getDashboard()

```ts
getDashboard(context, input): Promise<ObservationDashboard>;
```

返回看板数据。

#### Parameters

##### context

`WorkspaceContext`

调用上下文；携带调用方身份、项目与工作空间范围，以及可选的中止信号。

##### input

用来限定统计范围的平台和归属。

###### agentOwnership?

`"all"` \| `"user"` \| `"system"`

###### platform?

`string`

#### Returns

`Promise`\<[`ObservationDashboard`](ObservationDashboard.md)\>

看板数据，只统计主执行。

#### Throws

TRACE_STORAGE_UNAVAILABLE - 事务存储未提交；可重试。

TRACE_ANALYTICAL_UNAVAILABLE - 无法读取分析索引；可重试。

#### Remarks

REST 对应接口：`GET /v1/projects/{projectId}/observation/dashboard/stats`。

### getFleetAgent()

```ts
getFleetAgent(
   context, 
   window, 
   name
): Promise<FleetAgent>;
```

返回一个 Agent 在一个时间窗口内的数据。

#### Parameters

##### context

`WorkspaceContext`

调用上下文；携带调用方身份、项目与工作空间范围，以及可选的中止信号。

##### window

[`FleetWindow`](../type-aliases/FleetWindow.md)

统计数字的时间窗口。

##### name

`string`

Agent 名称。

#### Returns

`Promise`\<[`FleetAgent`](FleetAgent.md)\>

该 Agent 的数据，包含其子 Agent；该 Agent 在时间窗口内没有执行时 `found` 为 `false`。

#### Throws

TRACE_STORAGE_UNAVAILABLE - 事务存储未提交；可重试。

TRACE_ANALYTICAL_UNAVAILABLE - 无法读取分析索引；可重试。

#### Remarks

REST 对应接口：`GET /v1/projects/{projectId}/observation/fleet/agent?window={window}&name={name}`。

### getFleetBreakdowns()

```ts
getFleetBreakdowns(context, window): Promise<FleetBreakdowns>;
```

返回集群在一个时间窗口内的详细分布。

#### Parameters

##### context

`WorkspaceContext`

调用上下文；携带调用方身份、项目与工作空间范围，以及可选的中止信号。

##### window

[`FleetWindow`](../type-aliases/FleetWindow.md)

分布统计的时间窗口。

#### Returns

`Promise`\<[`FleetBreakdowns`](FleetBreakdowns.md)\>

分布数据；协作图最多覆盖时间窗口内的 24 条 Trace。

#### Throws

TRACE_STORAGE_UNAVAILABLE - 事务存储未提交；可重试。

TRACE_ANALYTICAL_UNAVAILABLE - 无法读取分析索引；可重试。

#### Remarks

取消：`context.signal` 中止时停止读取协作图，并返回已收集的结果。
REST 对应接口：`GET /v1/projects/{projectId}/observation/fleet/breakdowns?window={window}`。

### getFleetReliability()

```ts
getFleetReliability(
   context, 
   window, 
   filter
): Promise<FleetReliability>;
```

返回集群在一个时间窗口内的故障与恢复数据。

#### Parameters

##### context

`WorkspaceContext`

调用上下文；携带调用方身份、项目与工作空间范围，以及可选的中止信号。

##### window

[`FleetWindow`](../type-aliases/FleetWindow.md)

统计数字的时间窗口。

##### filter

用来限定统计范围的平台和 Agent 名称。

###### agent?

`string`

###### platform?

`string`

#### Returns

`Promise`\<[`FleetReliability`](FleetReliability.md)\>

统计数字；`filters` 列出筛选之前时间窗口内的平台和 Agent。

#### Throws

OBSERVATION_RAS_SCAN_LIMIT - 时间窗口内的执行包含超过 20000 条故障事件；可重试。

TRACE_STORAGE_UNAVAILABLE - 事务存储未提交；可重试。

TRACE_ANALYTICAL_UNAVAILABLE - 无法读取分析索引；可重试。

#### Remarks

REST 对应接口：`GET /v1/projects/{projectId}/observation/fleet/reliability?window={window}`。

### getFleetTrends()

```ts
getFleetTrends(context, window): Promise<FleetTrends>;
```

返回集群在一个时间窗口内的趋势。

#### Parameters

##### context

`WorkspaceContext`

调用上下文；携带调用方身份、项目与工作空间范围，以及可选的中止信号。

##### window

[`FleetWindow`](../type-aliases/FleetWindow.md)

趋势统计的时间窗口。

#### Returns

`Promise`\<[`FleetTrends`](FleetTrends.md)\>

趋势数据，附带本时间窗口和前一个时间窗口的关键指标，只统计主执行。

#### Throws

TRACE_STORAGE_UNAVAILABLE - 事务存储未提交；可重试。

TRACE_ANALYTICAL_UNAVAILABLE - 无法读取分析索引；可重试。

#### Remarks

REST 对应接口：`GET /v1/projects/{projectId}/observation/fleet/trends?window={window}`。

### getTaskStats()

```ts
getTaskStats(
   context, 
   taskId, 
   framework?
): Promise<ObservationTaskStatistics>;
```

返回一个任务的统计数字。

#### Parameters

##### context

`WorkspaceContext`

调用上下文；携带调用方身份、项目与工作空间范围，以及可选的中止信号。

##### taskId

`string`

要读取统计数字的任务。

##### framework?

`string`

要求上报该执行的框架。

#### Returns

`Promise`\<[`ObservationTaskStatistics`](ObservationTaskStatistics.md)\>

统计数字；没有执行使用这个任务 id，或给出了 `framework` 但不一致时，`found` 为 `false`。

#### Throws

TRACE_STORAGE_UNAVAILABLE - 事务存储未提交；可重试。

TRACE_ANALYTICAL_UNAVAILABLE - 无法读取分析索引；可重试。

#### Remarks

REST 对应接口：`GET /v1/projects/{projectId}/observation/task-stats?taskId={taskId}&framework={framework}`。

### getTraceListStatistics()

```ts
getTraceListStatistics(
   context, 
   query, 
   includeFilterOptions?
): Promise<TraceListStatistics>;
```

返回与查询匹配的执行的统计数字。

#### Parameters

##### context

`WorkspaceContext`

调用上下文；携带调用方身份、项目与工作空间范围，以及可选的中止信号。

##### query

[`ObservedExecutionQuery`](ObservedExecutionQuery.md)

执行列表的筛选条件。

##### includeFilterOptions?

`boolean`

为 `true` 时返回筛选字段的可选值。

#### Returns

`Promise`\<[`TraceListStatistics`](TraceListStatistics.md)\>

全部匹配执行的统计数字，不受分页影响。

#### Throws

OBSERVATION_FILTER_INVALID - `query.filters` 中的筛选条件使用了未知的列或操作符。

TRACE_STORAGE_UNAVAILABLE - 事务存储未提交；可重试。

TRACE_ANALYTICAL_UNAVAILABLE - 无法读取分析索引；可重试。

#### Remarks

REST 对应接口：`GET /v1/projects/{projectId}/observation/observation-data?summary=statistics`。

### listAgents()

```ts
listAgents(context, query): Promise<Page<AgentSummary>>;
```

列出有执行的 Agent。

#### Parameters

##### context

`WorkspaceContext`

调用上下文；携带调用方身份、项目与工作空间范围，以及可选的中止信号。

##### query

[`AgentQuery`](AgentQuery.md)

Agent 列表的筛选、排序和游标。

#### Returns

`Promise`\<`Page`\<[`AgentSummary`](AgentSummary.md)\>\>

一页 Agent，最多 50 个。

#### Throws

OBSERVATION_CURSOR_INVALID - `query.cursor` 不是为本次查询签发的，或指向已不存在的 Agent。

TRACE_STORAGE_UNAVAILABLE - 事务存储未提交；可重试。

TRACE_ANALYTICAL_UNAVAILABLE - 无法读取分析索引；可重试。

#### Remarks

REST 对应接口：`GET /v1/projects/{projectId}/observation/agents`。

### listExecutions()

```ts
listExecutions(context, query): Promise<Page<ObservedExecution>>;
```

列出与查询匹配的执行。

#### Parameters

##### context

`WorkspaceContext`

调用上下文；携带调用方身份、项目与工作空间范围，以及可选的中止信号。

##### query

[`ObservedExecutionQuery`](ObservedExecutionQuery.md)

列表的筛选、排序和分页。

#### Returns

`Promise`\<`Page`\<[`ObservedExecution`](ObservedExecution.md)\>\>

一页执行及其标签和批注；后面还有执行时带有 `nextCursor`。

#### Throws

OBSERVATION_CURSOR_INVALID - `query.cursor` 不是为本次查询签发的，或指向已不存在的执行。

OBSERVATION_FILTER_INVALID - `query.filters` 中的筛选条件使用了未知的列或操作符，或 `query.excludeExecutionSets.revision` 不是数字。

TRACE_STORAGE_UNAVAILABLE - 事务存储未提交；可重试。

TRACE_ANALYTICAL_UNAVAILABLE - 无法读取分析索引；可重试。

#### Remarks

REST 对应接口：`GET /v1/projects/{projectId}/observation/observation-data`。

#### Example

```ts
import type { ObservationBrowserService } from './observation-browser-service';
import type { WorkspaceContext } from '../../foundation/common/context/call-context';

declare const service: ObservationBrowserService;
declare const context: WorkspaceContext;

const page = await service.listExecutions(context, { limit: 50, sort: 'timestamp', dir: 'desc' });
console.log(page.items.length, page.nextCursor);
```

### listTraceFacetValues()

```ts
listTraceFacetValues(
   context, 
   query, 
   column
): Promise<readonly TraceFacetValue[]>;
```

统计与查询匹配的执行中某一列的去重取值。

#### Parameters

##### context

`WorkspaceContext`

调用上下文；携带调用方身份、项目与工作空间范围，以及可选的中止信号。

##### query

[`ObservedExecutionQuery`](ObservedExecutionQuery.md)

执行列表的筛选条件。

##### column

  \| `"skill"`
  \| `"subagentType"`
  \| `"framework"`
  \| `"sourceKind"`
  \| `"agentName"`
  \| `"model"`

要统计取值的列；取值为 `traceFacetColumns` 之一。

#### Returns

`Promise`\<readonly [`TraceFacetValue`](TraceFacetValue.md)[]\>

按数量降序排列的取值；最多 200 个。

#### Throws

OBSERVATION_FILTER_INVALID - `query.filters` 中的筛选条件使用了未知的列或操作符。

TRACE_STORAGE_UNAVAILABLE - 事务存储未提交；可重试。

TRACE_ANALYTICAL_UNAVAILABLE - 无法读取分析索引；可重试。

#### Remarks

REST 对应接口：`GET /v1/projects/{projectId}/observation/observation-data?facet=values&column={column}`。

### listVersionTraces()

```ts
listVersionTraces(
   context, 
   tagId, 
   query, 
   limit
): Promise<VersionTraces>;
```

列出一个版本标签下的执行。

#### Parameters

##### context

`WorkspaceContext`

调用上下文；携带调用方身份、项目与工作空间范围，以及可选的中止信号。

##### tagId

`string`

`version` 标签的 id。

##### query

[`VersionAnalysisQuery`](../../observation-version-service/interfaces/VersionAnalysisQuery.md)

与版本对比共用的筛选条件。

##### limit

`number`

返回执行的最大数量。

#### Returns

`Promise`\<[`VersionTraces`](../../observation-version-service/interfaces/VersionTraces.md)\>

该版本的执行，最新的在前，并附带应用限制前的总数。

#### Throws

OBSERVATION_VERSION_NOT_FOUND - 调用方名下没有这个 id 的版本标签。

TRACE_STORAGE_UNAVAILABLE - 事务存储未提交；可重试。

TRACE_ANALYTICAL_UNAVAILABLE - 无法读取分析索引；可重试。

#### Remarks

REST 对应接口：`GET /v1/projects/{projectId}/observation/version-analysis/tags/{versionTag}/traces`。

### updateExecution()

```ts
updateExecution(
   context, 
   selector, 
   patch
): Promise<ObservedExecution>;
```

修改执行的输入、标签文本、反馈或最终结果。

#### Parameters

##### context

`WorkspaceContext`

调用上下文；携带调用方身份、项目与工作空间范围，以及可选的中止信号。

##### selector

[`ExecutionSelector`](../type-aliases/ExecutionSelector.md)

要修改的执行；必须恰好匹配一个。

##### patch

[`ExecutionPatch`](../type-aliases/ExecutionPatch.md)

要修改的单个字段。

#### Returns

`Promise`\<[`ObservedExecution`](ObservedExecution.md)\>

应用了修改的执行。

#### Throws

OBSERVATION_INDEXED_TRACE_READ_ONLY - 服务在未接入批注存储的情况下运行。

OBSERVATION_RECORD_NOT_FOUND - 没有执行匹配该选择器。

OBSERVATION_RECORD_AMBIGUOUS - 选择器匹配到多个执行。

OBSERVATION_REJUDGE_UNAVAILABLE - 修改设置了 `finalResult`，但服务在未接入重判队列的情况下运行。

OBSERVATION_REJUDGE_TRACE_REQUIRED - 修改设置了 `finalResult`，但该执行没有可读取的 Trace。

#### Remarks

REST 对应接口：`PATCH /v1/projects/{projectId}/observation/data`。
