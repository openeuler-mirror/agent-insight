# Interface: AgentRuntimeInput

描述提交给 `AgentRuntime.run` 的一个 Agent 任务。

## Remarks

运行时在受理任务前校验 `agentKey`、`prompt` 和 `timeoutMs`。内置提供方对其他字段的拒绝情况见各成员说明。

## Properties

### agentKey

```ts
readonly agentKey: string;
```

必须等于任务提交到的运行时的 `key`。

### inputs?

```ts
readonly inputs?: readonly ArtifactRef[];
```

预留给制品输入；内置提供方对非空列表抛出 `AGENT_RUNTIME_INPUT_INVALID`。

### model?

```ts
readonly model?: string;
```

`bindRuntimeModel` 返回的模型绑定；省略时运行时使用项目当前启用的模型。

### onEvent?

```ts
readonly onEvent?: (event) => void | Promise<void>;
```

进度回调；每次工具调用结束后触发，`status` 为 `completed` 或 `rejected`，被拒绝时 `code` 携带稳定的错误码。

#### Parameters

##### event

###### code?

`string`

被拒绝调用的稳定错误码。

###### kind

`"tool"`

固定为 `tool`。

###### name

`string`

工具名；当模型的回复不是合法的工具调用时为 `unknown`。

###### status

`"completed"` \| `"rejected"`

调用是已完成还是被拒绝。

#### Returns

`void` \| `Promise`\<`void`\>

#### Remarks

OpenCode 提供方还会把每个结束的模型步骤作为 `completed` 事件上报，其 `name` 是 token 用量摘要。

### prompt

```ts
readonly prompt: string;
```

任务文本；不能为空白，也不能包含 NUL 字符。OpenCode 提供方将其限制为 24 KiB，设置了 `systemAgent` 时为 512 KiB。

### requireToolCompletion?

```ts
readonly requireToolCompletion?: boolean;
```

仅当调用方自行执行权威的运行后校验时为 false。

#### Default Value

`true`

### system?

```ts
readonly system?: string;
```

可信的平台或 Skill 指令；来源证据应放在任务输入或工具中。

### systemAgent?

```ts
readonly systemAgent?: string;
```

可信指令位于 `system` 中的平台 Agent 角色名。

### timeoutMs?

```ts
readonly timeoutMs?: number;
```

整个运行的预算，从受理时开始计算；有效范围是 1 到 `RuntimeCapabilities.maximumTimeoutMs`，传入 `tools` 时为 1 到 `maximumToolTimeoutMs`。

#### Default Value

`120000`

### tools?

```ts
readonly tools?: readonly AgentRuntimeTool[];
```

模型可以调用的工具；名称必须是唯一的小写标识符。需要 `RuntimeCapabilities.toolProtocol`。
