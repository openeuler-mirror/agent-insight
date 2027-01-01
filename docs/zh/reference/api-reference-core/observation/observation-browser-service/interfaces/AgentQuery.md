# Interface: AgentQuery

Agent 列表的筛选、排序和分页。

## Properties

### agentOwnership?

```ts
agentOwnership?: "user" | "system";
```

要列出的归属。

### agentType?

```ts
agentType?: "main" | "subagent";
```

要列出的 Agent 类型。

### cursor?

```ts
cursor?: string;
```

上一页的游标。

### from?

```ts
from?: string;
```

时间范围的开始时间，可解析的日期字符串；包含。

### platform?

```ts
platform?: string;
```

平台名称；经 `overviewPlatform` 归一化后比较。

### sort?

```ts
sort?: "lastExecutedDesc" | "lastExecutedAsc" | "platformAsc" | "nameAsc";
```

缺省时使用 `lastExecutedDesc`；其余取值分别表示按名称、按平台或按最近执行时间升序排序。

### to?

```ts
to?: string;
```

时间范围的结束时间，可解析的日期字符串；不包含。
