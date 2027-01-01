# Interface: VersionTraces

一个版本标签下的执行。

## Properties

### tag

```ts
tag: VersionTag;
```

执行按其分组的标签。

### total

```ts
total: number;
```

该版本在应用 `limit` 之前的执行数。

### traces

```ts
traces: object[];
```

该版本的执行，最新的在前。

#### cost

```ts
cost: number | null;
```

成本；未上报时为 `null`。

#### finalResult

```ts
finalResult: string | null;
```

最终输出；没有记录时为 `null`。

#### id

```ts
id: string;
```

执行 id。

#### latencySec

```ts
latencySec: number | null;
```

时长，单位为秒；未上报时为 `null`。

#### query

```ts
query: string | null;
```

执行的输入；没有记录时为 `null`。

#### taskCompletionScore

```ts
taskCompletionScore: number | null;
```

答案分数，取值 0 到 1；未评分时为 `null`。

#### timestamp

```ts
timestamp: string;
```

开始时间，ISO 8601 字符串。

#### tokens

```ts
tokens: number | null;
```

token 数；未上报时为 `null`。

#### traceId?

```ts
traceId?: string;
```

包含该执行的 Trace。

#### traceStatus

```ts
traceStatus: TraceStatus;
```

Trace 的生命周期状态。
