# Interface: VersionAnalysisQuery

版本对比和版本 Trace 列表共用的筛选条件。

## Properties

### agent?

```ts
readonly agent?: string;
```

精确匹配 Agent 名称。

### framework?

```ts
readonly framework?: string;
```

精确匹配框架或平台名称。

### from?

```ts
readonly from?: number;
```

时间范围的开始时间，Unix 毫秒；包含。

### questionKey?

```ts
readonly questionKey?: string;
```

要分析的一个问题的规范化文本。

### scope?

```ts
readonly scope?: "main" | "subagent";
```

`subagent` 只选取子 Agent 执行；其余取值只选取主执行。

### to?

```ts
readonly to?: number;
```

时间范围的结束时间，Unix 毫秒；不包含。
