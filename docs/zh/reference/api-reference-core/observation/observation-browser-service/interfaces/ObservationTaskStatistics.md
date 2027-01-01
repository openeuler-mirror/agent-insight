# Interface: ObservationTaskStatistics

一个任务的统计数字。

## Properties

### cost?

```ts
readonly cost?: number;
```

该执行上报的成本。

### found

```ts
readonly found: boolean;
```

没有执行使用这个任务 id 时为 `false`。

### framework?

```ts
readonly framework?: string;
```

上报该执行的框架。

### input\_tokens?

```ts
readonly input_tokens?: number;
```

模型输入的 token 数。

### latency?

```ts
readonly latency?: number;
```

时长，单位为毫秒。

### llm\_call\_count?

```ts
readonly llm_call_count?: number;
```

模型调用次数。

### model?

```ts
readonly model?: string;
```

回答该执行的模型。

### output\_tokens?

```ts
readonly output_tokens?: number;
```

模型输出的 token 数。

### task\_id

```ts
readonly task_id: string;
```

查询所用的任务 id。

### timestamp?

```ts
readonly timestamp?: string;
```

执行的开始时间，ISO 8601 字符串。

### tokens?

```ts
readonly tokens?: number;
```

token 总数。

### tool\_call\_count?

```ts
readonly tool_call_count?: number;
```

工具调用次数。

### tool\_call\_error\_count?

```ts
readonly tool_call_error_count?: number;
```

以错误结束的工具调用数。

### upload\_id

```ts
readonly upload_id: string;
```

执行 id；没有找到时等于 `task_id`。
