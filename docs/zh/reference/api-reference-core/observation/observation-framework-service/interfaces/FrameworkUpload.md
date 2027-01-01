# Interface: FrameworkUpload

以交互轮次形式上传的框架会话。

## Properties

### agentName?

```ts
readonly agentName?: string;
```

运行该会话的 Agent 名称。

### completed

```ts
readonly completed: boolean;
```

会话结束后为 `true`；只有 `opencode` 框架会读取该字段。

### framework

```ts
readonly framework: string;
```

框架名称。

### interactions

```ts
readonly interactions: readonly FrameworkInteraction[];
```

会话的交互轮次。

### query?

```ts
readonly query?: string;
```

任务的输入。

### result?

```ts
readonly result?: string;
```

任务的最终结果。

### skill?

```ts
readonly skill?: string;
```

会话使用的 Skill。

### skillVersion?

```ts
readonly skillVersion?: string;
```

该 Skill 的版本。

### taskId

```ts
readonly taskId: string;
```

会话所属的任务。

### timestamp?

```ts
readonly timestamp?: number;
```

会话的开始时间，Unix 毫秒；缺省时为服务器时间。
