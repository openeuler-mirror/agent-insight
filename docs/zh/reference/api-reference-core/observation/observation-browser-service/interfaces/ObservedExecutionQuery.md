# Interface: ObservedExecutionQuery

执行列表的筛选、排序和分页。

## Properties

### agentHarnesses?

```ts
readonly agentHarnesses?: readonly string[];
```

匹配的 harness 名称；即框架名称，没有框架名称时为平台名称。

### agentName?

```ts
readonly agentName?: string;
```

精确匹配 Agent 名称。

### agentNames?

```ts
readonly agentNames?: readonly string[];
```

匹配的 Agent 名称列表。

### anomaly?

```ts
readonly anomaly?: "normal" | "detecting" | "abnormal";
```

精确匹配异常状态。

### cursor?

```ts
readonly cursor?: string;
```

上一页的游标；不能与 `page` 同时使用。

### dir?

```ts
readonly dir?: "desc" | "asc";
```

`asc` 表示升序；其余为降序。

### excludeExecutionIds?

```ts
readonly excludeExecutionIds?: readonly string[];
```

服务端可信的选择；在 LIMIT 和聚合计数之前生效。不是公开的 REST 参数。

### excludeExecutionSets?

```ts
readonly excludeExecutionSets?: ObservationExecutionSetSelection;
```

服务端可信的排除执行集合；在 LIMIT 和聚合计数之前生效。

### executionId?

```ts
readonly executionId?: string;
```

精确匹配执行 id。

### fields?

```ts
readonly fields?: "light";
```

`light` 会去掉 `output` 和 `userFeedback`。

### filters?

```ts
readonly filters?: readonly TraceSearchClause[];
```

每个执行都必须满足的筛选条件。

### framework?

```ts
readonly framework?: string;
```

精确匹配框架或平台名称。

### limit

```ts
readonly limit: number;
```

执行的最大数量；REST 入口接受 1 到 200 的整数，缺省为 50。

### model?

```ts
readonly model?: string;
```

精确匹配模型名称。

### ok?

```ts
readonly ok?: boolean;
```

Trace 成功的执行为 `true`；其余为 `false`。

### ownership?

```ts
readonly ownership?: "user" | "system";
```

精确匹配归属。

### page?

```ts
readonly page?: number;
```

页码，从 1 开始；不能与 `cursor` 同时使用。

### query?

```ts
readonly query?: string;
```

不区分大小写的子串匹配，范围为输入、输出、任务 id、执行 id 和 Trace id。

### scope?

```ts
readonly scope?: "all" | "main" | "subagent";
```

`main` 只取主执行，`subagent` 只取子 Agent 执行，`all` 取全部。

### skill?

```ts
readonly skill?: string;
```

执行必须加载过的 Skill。

### sort?

```ts
readonly sort?: "timestamp" | "status" | "agent" | "tokens";
```

排序键；缺省时按开始时间排序。

### sourceKind?

```ts
readonly sourceKind?: string;
```

精确匹配接入来源类型。

### status?

```ts
readonly status?: 
  | "evaluating"
  | "passed"
  | "unscored"
  | TraceStatus;
```

匹配执行的 Trace 状态或评分状态。

### tagIds?

```ts
readonly tagIds?: readonly string[];
```

执行必须绑定的标签。

### taskId?

```ts
readonly taskId?: string;
```

精确匹配任务 id。

### timeFrom?

```ts
readonly timeFrom?: number;
```

时间范围的开始时间，Unix 毫秒；包含。

### timeTo?

```ts
readonly timeTo?: number;
```

时间范围的结束时间，Unix 毫秒；不包含。

### traceHost?

```ts
readonly traceHost?: string;
```

精确匹配 Trace 主机。

### traceId?

```ts
readonly traceId?: string;
```

精确匹配 Trace id。

### traceUser?

```ts
readonly traceUser?: string;
```

精确匹配 Trace 用户。

### view?

```ts
readonly view?: "experiment";
```

`experiment` 会排除子 Agent 执行和评测器运行。
