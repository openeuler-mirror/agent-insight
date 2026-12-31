# observation-relationships-service

定义 Agent 会话之间协作的契约：从 Trace 派生的事件、框架上报的事件，以及 GoalPlus 投影。

## Interfaces

| Interface | Description |
| ------ | ------ |
| [CollaborationBindingInput](interfaces/CollaborationBindingInput.md) | 框架上报的会话绑定。 |
| [CollaborationEvent](interfaces/CollaborationEvent.md) | 两个 Agent 会话之间的一次交接。 |
| [CollaborationEventInput](interfaces/CollaborationEventInput.md) | 框架上报的协作事件。 |
| [CollaborationNode](interfaces/CollaborationNode.md) | 协作中的一个 Agent 会话。 |
| [CollaborationPage](interfaces/CollaborationPage.md) | 协作的一页。 |
| [CollaborationSummary](interfaces/CollaborationSummary.md) | 协作列表中的一项。 |
| [GoalPlusCollaborationProjection](interfaces/GoalPlusCollaborationProjection.md) | 把 GoalPlus 快照投影为协作。 |
| [GoalPlusCompleteness](interfaces/GoalPlusCompleteness.md) | GoalPlus 目标投影所依据的观测数据的完整程度。 |
| [GoalPlusDetail](interfaces/GoalPlusDetail.md) | GoalPlus 目标的投影，包含工作项、运行和 Trace 链接。 |
| [GoalPlusSnapshot](interfaces/GoalPlusSnapshot.md) | GoalPlus 数据源的一个已存储快照。 |
| [GoalPlusTraceLink](interfaces/GoalPlusTraceLink.md) | GoalPlus 意图与为它记录的执行之间的链接。 |
| [NativeTraceCollaborationService](interfaces/NativeTraceCollaborationService.md) | 读取 Trace 中各 Agent 会话之间体现出的协作。 |
| [ReportedCollaborationsService](interfaces/ReportedCollaborationsService.md) | 记录并读取框架以事件和会话绑定形式上报的协作。 |
| [TeamEvidenceService](interfaces/TeamEvidenceService.md) | 读取团队运行的执行和交接。 |
| [TeamExecutionRef](interfaces/TeamExecutionRef.md) | 属于团队运行的一次 Agent 执行。 |
| [TeamHandoffRef](interfaces/TeamHandoffRef.md) | 在团队运行的各执行之间交接的一条消息。 |
| [TeamRunEvidence](interfaces/TeamRunEvidence.md) | 在某一版本读取到的一次团队运行的执行和交接。 |
| [TeamTraceProjection](interfaces/TeamTraceProjection.md) | 团队运行的成员执行，由负责人 Trace 及属于它的执行投影而来。 |

## Functions

| Function | Description |
| ------ | ------ |
| [confirmedTeamDispatch](functions/confirmedTeamDispatch.md) | 测试某个子 Span 是否为任务派发所指定的执行。 |
| [inTeamSession](functions/inTeamSession.md) | 只有 Trace 内的后代才能继承缺失的会话。 |
| [teamCallOutcome](functions/teamCallOutcome.md) | 失败或未完成的派发不能把一个独立执行绑定到团队。 评分时也要重新检查，因为历史投影可能包含未经核实的成员。 |
| [teamDispatches](functions/teamDispatches.md) | 只有唯一且经过核实的负责人派发才能在多个执行中选出一个。 无效和重复的分配要与没有派发的任务区分开。 |
| [teamSessionId](functions/teamSessionId.md) | 投影和评分共用同一个会话标识。缺失的 ID 可以。 在派发路径上继承（undefined），但相互矛盾的 ID 不能继承（null）。 |
