# Interface: BackgroundTaskQuery

缩小 `AgentBackgroundTaskReader` 返回的任务范围；省略的字段匹配所有任务。

## Remarks

所有字段都是可选的，并且按 AND 组合。

## Properties

### skill?

```ts
skill?: string;
```

只返回该名称 Skill 的任务。

### taskType?

```ts
taskType?: string;
```

只返回该类型的任务；见 `AgentBackgroundTask.taskType`。

### version?

```ts
version?: number;
```

只返回该 Skill 版本的任务。
