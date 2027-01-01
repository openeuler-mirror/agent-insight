# Interface: WorkspaceInput

描述提交给 `AgentRuntime.runWorkspace` 的一次工作区运行；Agent 在隔离的临时目录中读取和编辑声明的文件。

## Remarks

每个路径必须是相对路径，使用 `/` 作为分隔符，只能包含 `A-Z`、`a-z`、`0-9`、`_`、`.`、空格、`/` 或 `-`。任何路径段都不能为空、以 `.` 开头，或是 `.` 或 `..`，并且一个路径不能是另一个已声明路径的父路径。`files` 和 `writable` 合计至少要声明一个路径，`files` 的总大小不能超过 512 KiB。违反规则会使运行被拒绝并抛出 `AGENT_RUNTIME_INPUT_INVALID`。

## Properties

### files

```ts
files: Readonly<Record<string, string>>;
```

运行前写入工作目录的文件，以相对路径为键；Agent 可以读取每个已声明的路径。

### prompt

```ts
prompt: string;
```

任务文本；约束与 `AgentRuntimeInput.prompt` 相同。

### timeoutMs?

```ts
timeoutMs?: number;
```

整个运行的预算；范围与 `AgentRuntimeInput.timeoutMs` 相同。

#### Default Value

`120000`

### writable

```ts
writable: readonly string[];
```

Agent 可以创建或编辑的路径；每一项都必须满足路径规则，可以是 `files` 中不存在的文件。

## Methods

### onTool()

```ts
onTool(event): Promise<void>;
```

进度回调；文件工具调用结束后触发，每次运行最多 80 次。

#### Parameters

##### event

###### kind

`"tool"`

固定为 `tool`。

###### path?

`string`

工具目标的已声明路径。

###### status

`"error"` \| `"completed"`

调用是已成功还是出错。

###### tool

`string`

文件工具的名称。

#### Returns

`Promise`\<`void`\>

#### Remarks

仅当工具的目标是某个已声明的路径时才设置 `path`。
