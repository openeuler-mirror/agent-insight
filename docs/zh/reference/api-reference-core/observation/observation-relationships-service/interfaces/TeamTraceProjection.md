# Interface: TeamTraceProjection

团队运行的成员执行，由负责人 Trace 及属于它的执行投影而来。

## Remarks

调用方：由 `packages/core/observation/application/team-evidence.ts` 构建，由 `packages/core/observation/application/trace-bundle.ts` 序列化到 Trace bundle 中。

## Properties

### incomplete

```ts
readonly incomplete: boolean;
```

负责人或某个成员 Trace 仍在索引，或任务的成员执行多于已读取的数量时为 `true`。

### members

```ts
readonly members: readonly object[];
```

属于该运行的成员执行。

### revision

```ts
readonly revision: string;
```

投影的摘要；成员、执行或交接发生变化时它随之变化。

### traceRevision

```ts
readonly traceRevision: string;
```

构建投影所用的负责人 Trace 的归档版本。
