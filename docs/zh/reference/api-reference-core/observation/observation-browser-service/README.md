# observation-browser-service

定义观测浏览器的契约：执行列表、Agent、看板、集群分析和执行编辑。

## Interfaces

| Interface | Description |
| ------ | ------ |
| [AgentQuery](interfaces/AgentQuery.md) | Agent 列表的筛选、排序和分页。 |
| [AgentSummary](interfaces/AgentSummary.md) | 观测浏览器列表中的一个 Agent。 |
| [FleetAgent](interfaces/FleetAgent.md) | 一个 Agent 在一个时间窗口内的数据。 |
| [FleetBreakdowns](interfaces/FleetBreakdowns.md) | 集群在一个时间窗口内的详细分布。 |
| [FleetMetrics](interfaces/FleetMetrics.md) | 一组执行的关键指标。 |
| [FleetReliability](interfaces/FleetReliability.md) | 集群在一个时间窗口内的故障与恢复数据。 |
| [FleetTrends](interfaces/FleetTrends.md) | 集群在一个时间窗口内的趋势。 |
| [ObservationBrowserService](interfaces/ObservationBrowserService.md) | 浏览已记录的执行，并计算看板和集群分析数据。 |
| [ObservationDashboard](interfaces/ObservationDashboard.md) | 观测范围内执行的总览数据。 |
| [ObservationExecutionProjection](interfaces/ObservationExecutionProjection.md) | 按 Trace 拆分并汇总执行。 |
| [ObservationExecutionSetIndex](interfaces/ObservationExecutionSetIndex.md) | 由调用方维护的执行集合的索引。 |
| [ObservationExecutionSetSelection](interfaces/ObservationExecutionSetSelection.md) | 服务端可信的集合；没有 HTTP 参数能选择或修改它们。 |
| [ObservationTaskStatistics](interfaces/ObservationTaskStatistics.md) | 一个任务的统计数字。 |
| [ObservedExecution](interfaces/ObservedExecution.md) | 观测浏览器中展示的一个已记录执行。 |
| [ObservedExecutionQuery](interfaces/ObservedExecutionQuery.md) | 执行列表的筛选、排序和分页。 |
| [TraceFacetValue](interfaces/TraceFacetValue.md) | 分面列的一个去重取值。 |
| [TraceFilterOptions](interfaces/TraceFilterOptions.md) | 执行列表的筛选项可以提供的去重取值。 |
| [TraceListStatistics](interfaces/TraceListStatistics.md) | 与查询匹配的执行的统计数字。 |
| [TraceSearchClause](interfaces/TraceSearchClause.md) | 执行搜索中的一个筛选条件。 |

## Type Aliases

| Type Alias | Description |
| ------ | ------ |
| [ExecutionPatch](type-aliases/ExecutionPatch.md) | 执行中可以修改的字段。 |
| [ExecutionRejudgeState](type-aliases/ExecutionRejudgeState.md) | 为执行重新评分的重判任务的状态。 |
| [ExecutionSelector](type-aliases/ExecutionSelector.md) | 选择更新或删除所作用的执行。 |
| [FleetWindow](type-aliases/FleetWindow.md) | 集群分析的时间窗口。 |
| [ReadTraceExecutionIdentity](type-aliases/ReadTraceExecutionIdentity.md) | 读取评测实验为其 Trace 指定的 Agent 身份。 |
| [TraceFacetColumn](type-aliases/TraceFacetColumn.md) | 分面取值列表中的列。 |

## Variables

| Variable | Description |
| ------ | ------ |
| [traceFacetColumns](variables/traceFacetColumns.md) | `listTraceFacetValues` 接受的列。 |

## Functions

| Function | Description |
| ------ | ------ |
| [overviewPlatform](functions/overviewPlatform.md) | 归一化平台名称以便分组。 |
