# Type Alias: AgentBackgroundTaskReader

```ts
type AgentBackgroundTaskReader = (context, query) => Promise<AgentBackgroundTasks>;
```

读取为调用账号记录的 Agent 后台任务。

## Parameters

### context

`CallContext`

调用上下文；调用方身份决定可见的任务。

### query

[`BackgroundTaskQuery`](../interfaces/BackgroundTaskQuery.md)

筛选条件；省略的字段匹配所有任务。

## Returns

`Promise`\<[`AgentBackgroundTasks`](../interfaces/AgentBackgroundTasks.md)\>

符合条件的任务、各状态的数量和容量快照；租约已过期的 `running` 任务会按 `failed` 返回。

## Remarks

调用方：`apps/server/src/controllers/foundation/agent-runtime/platform-operations.ts`。
REST 对应接口：`GET /v1/platform/background-tasks`。

## Example

```ts
import type { AgentBackgroundTaskReader } from './background-task-service';
import type { WorkspaceContext } from '../../common/context/call-context';

declare const reader: AgentBackgroundTaskReader;
declare const context: WorkspaceContext;

const { tasks, counts } = await reader(context, { skill: 'patchCodingAgent' });
```
