# Interface: AgentBackgroundTasks

调用方可见的任务，以及各状态的数量和容量快照。

## Remarks

基于已存储任务日志的读取器用返回的任务填充 `snapshot`：`max` 为 1，`active` 为运行中的任务数，`waiting` 为 0。

## Properties

### counts

```ts
counts: Record<BackgroundTaskStatus, number>;
```

返回任务在各状态下的数量；四个状态始终都存在。

### snapshot

```ts
snapshot: object;
```

读取时刻的执行容量。

#### active

```ts
active: number;
```

读取时刻运行中的任务数。

#### max

```ts
max: number;
```

配置的并发执行数量。

#### permitsLeft

```ts
permitsLeft: number;
```

配置的并发数减去运行中的任务数。

#### waiting

```ts
waiting: number;
```

等待空闲槽位的任务数。

### tasks

```ts
tasks: AgentBackgroundTask[];
```

符合查询条件的任务。
