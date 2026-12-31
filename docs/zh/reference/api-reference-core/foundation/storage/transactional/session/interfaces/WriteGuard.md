# Interface: WriteGuard

每个写入口在宿主登记自己的保护依据，便于审查同一对象的其他写者。

## Properties

### keyFields

```ts
readonly keyFields: readonly [string, string];
```

其取值能标识被保护行的列名。

### resource

```ts
readonly resource: string;
```

存放被保护行的表名。

### strategy

```ts
readonly strategy: "unique-key" | "conditional-write" | "row-lock";
```

`unique-key` 依赖唯一约束，`conditional-write` 依赖语句中的条件，`row-lock` 依赖先锁定行。
