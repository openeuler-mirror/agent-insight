# Interface: AgentBackgroundTask

为调用账号记录的一个 Agent 后台任务。

## Properties

### endedAt

```ts
endedAt: number | null;
```

任务到达 `done` 或 `failed` 的时间；在此之前为 `null`。

### id

```ts
id: string;
```

任务的稳定标识符。

### label?

```ts
label?: string;
```

任务的简短显示名。

### queuedAt

```ts
queuedAt: number;
```

任务被受理的时间；Unix 纪元以来的毫秒数。

### skill?

```ts
skill?: string;
```

任务所属 Skill 的名称。

### skillVersion?

```ts
skillVersion?: number;
```

任务所属 Skill 的版本。

### startedAt

```ts
startedAt: number | null;
```

执行开始的时间；任务排队中时为 `null`。

### status

```ts
status: BackgroundTaskStatus;
```

任务的生命周期状态。

### taskType

```ts
taskType: "agent-stream" | "agent-run";
```

任务类型；取值为 `agent-run` 或 `agent-stream`。
