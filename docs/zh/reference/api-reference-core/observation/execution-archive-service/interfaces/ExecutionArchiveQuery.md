# Interface: ExecutionArchiveQuery

列出已记录执行的筛选条件。

## Properties

### executionId?

```ts
readonly executionId?: string;
```

精确匹配执行 id。

### limit

```ts
readonly limit: number;
```

条目的最大数量；REST 入口接受 1 到 200 的整数，缺省为 50。

### query?

```ts
readonly query?: string;
```

不区分大小写的子串匹配，范围为输入、输出、任务 id、执行 id 和 Trace id。

### status?

```ts
readonly status?: "failed" | "evaluating" | "passed" | "unscored";
```

匹配执行的 Trace 状态或评分状态。

### taskId?

```ts
readonly taskId?: string;
```

精确匹配任务 id。
