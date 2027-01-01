# Interface: AgentSummary

观测浏览器列表中的一个 Agent。

## Properties

### agentOwnership

```ts
agentOwnership: "user" | "system";
```

`user` 或 `system`。

### agentType

```ts
agentType: "main" | "subagent";
```

根 Agent 为 `main`，子 Agent 为 `subagent`。

### description?

```ts
description?: string;
```

目前不产出该字段。

### id

```ts
id: string;
```

不透明的 id，编码了 Agent 名称、平台、归属和类型。

### lastExecutedAt

```ts
lastExecutedAt: string | null;
```

最近一次执行的开始时间，ISO 8601 字符串。

### name

```ts
name: string;
```

Agent 名称。

### platform

```ts
platform: string;
```

最近一次执行的平台；没有上报时为 `unknown`。

### todayCalls

```ts
todayCalls: number;
```

当前 UTC 日零点以来的执行数。

### traceCount?

```ts
traceCount?: number;
```

该 Agent 的 Trace 数。
