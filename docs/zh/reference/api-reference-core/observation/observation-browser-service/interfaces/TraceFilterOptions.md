# Interface: TraceFilterOptions

执行列表的筛选项可以提供的去重取值。

## Properties

### agents

```ts
readonly agents: readonly string[];
```

去重后的 Agent 名称。

### frameworks

```ts
readonly frameworks: readonly string[];
```

去重后的框架或平台名称；最多 200 个。

### hosts?

```ts
readonly hosts?: readonly string[];
```

去重后的 Trace 主机；只有至少一个执行上报了主机时才出现。

### sources

```ts
readonly sources: readonly string[];
```

去重后的接入来源类型。

### users?

```ts
readonly users?: readonly string[];
```

去重后的 Trace 用户；无权访问全部 Trace 的调用方得到的响应中不含该字段。
