# Interface: GoalPlusSnapshot

GoalPlus 数据源的一个已存储快照。

## Properties

### contentHash

```ts
readonly contentHash: string;
```

内容的哈希。

### contentMode?

```ts
readonly contentMode?: "bounded" | "metadata-only";
```

内容存储到上限时为 `bounded`，只存储元数据时为 `metadata-only`。

### kind

```ts
readonly kind: 
  | "candidate"
  | "goal"
  | "goal_event"
  | "frozen_spec"
  | "run"
  | "agent_session"
  | "best"
  | "report_meta";
```

快照所含对象的类型。

### objectKey

```ts
readonly objectKey: string;
```

对象在其类型内的键。

### observedAt

```ts
readonly observedAt: string;
```

观测到对象的时间，按来源存储的原样。

### parentKeys

```ts
readonly parentKeys: Readonly<Record<string, unknown>>;
```

对象各级父对象的键，例如 `goalId` 或 `runId`。

### payload

```ts
readonly payload: Readonly<Record<string, unknown>>;
```

对象的内容；所有投影字段都从中读取。

### snapshotId

```ts
readonly snapshotId: string;
```

快照的 id。

### sourceId

```ts
readonly sourceId: string;
```

快照所属的数据源。

### sourceSchemaVersion?

```ts
readonly sourceSchemaVersion?: number;
```

来源的 Schema 版本；高于 1 的快照为 `unsupported`。
