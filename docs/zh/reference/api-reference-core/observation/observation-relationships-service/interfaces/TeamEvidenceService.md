# Interface: TeamEvidenceService

读取团队运行的执行和交接。

## Remarks

调用方：`apps/server/src/controllers/observation/observation.ts`。

## Methods

### read()

```ts
read(
   context, 
   traceId, 
   query
): Promise<TeamRunEvidence>;
```

读取一页执行或交接。

#### Parameters

##### context

`WorkspaceContext`

调用上下文；携带调用方身份、项目与工作空间范围，以及可选的中止信号。

##### traceId

`string`

团队负责人的 Trace ID。

##### query

分页大小、游标、主体筛选条件、视图和期望的版本；默认 limit 为 100、cursor 为 0。

###### cursor?

`number`

###### limit?

`number`

###### revision?

`string`

###### subject?

`string`

###### view?

`"executions"` \| `"handoffs"`

#### Returns

`Promise`\<[`TeamRunEvidence`](TeamRunEvidence.md)\>

该运行的证据；还有更多行时设置 `nextCursor`。

#### Throws

OBSERVATION_FILTER_INVALID - `limit` 不在 1 到 100 之间、`cursor` 为负数或在没有 `revision` 时使用，或者 `subject` 为空白或超过 256 个字符。

TRACE_SNAPSHOT_CONFLICT - `revision` 与该运行的当前版本不匹配。

#### Remarks

取消：加载成员执行期间遵循 `context.signal`。
REST 对应接口：`GET /v1/projects/{projectId}/observation/team-runs/{traceId}`，可带 `/executions` 或 `/handoffs` 后缀。
