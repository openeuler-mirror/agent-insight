# Interface: ObservationExecutionSetIndex

由调用方维护的执行集合的索引。

## Methods

### append()

```ts
append(context, entries): Promise<void>;
```

向已索引的执行集合追加条目。

#### Parameters

##### context

`WorkspaceContext`

调用上下文；携带调用方身份、项目与工作空间范围，以及可选的中止信号。

##### entries

readonly `object`[]

集合键、执行 id、版本，以及该执行是否仍然存在；最多 256 条。

#### Returns

`Promise`\<`void`\>

条目完成索引后兑现的 Promise。

#### Throws

OBSERVATION_FILTER_INVALID - 给出的条目超过 256 个，或某个 revision 不是数字。

TRACE_ANALYTICAL_UNAVAILABLE - 条目无法写入；可重试。
