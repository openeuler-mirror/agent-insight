# Interface: AgentRuntimeTool

调用模块在传入 `tools` 的 `run` 中提供给 Agent 的工具。

## Remarks

模型只能使用 `AgentRuntimeInput.tools` 中传入的条目；运行时不会从项目文件加载工具。
调用方：由运行时提供方调用，见 `packages/core/foundation/agent-runtime/adapters/tool-agent.ts` 和 `packages/core/foundation/agent-runtime/adapters/opencode/native-tools.ts`。

## Properties

### description

```ts
readonly description: string;
```

紧跟工具名交给模型的使用说明。

### inputSchema?

```ts
readonly inputSchema?: Readonly<Record<string, unknown>>;
```

模型必须提供的参数的 JSON Schema。

#### Default Value

`{ type: 'object', additionalProperties: true }`

### name

```ts
readonly name: string;
```

展示给模型的工具名；只能使用小写字母和下划线，长度 1 到 32 个字符，在一次运行内唯一。

### readOnly?

```ts
readonly readOnly?: boolean;
```

为 true 时，委派的只读调研任务也可以调用该工具；其他工具在只读任务中会被拒绝。

## Methods

### invoke()

```ts
invoke(
   context, 
   input, 
   scope
): Promise<{
  completed?: boolean;
  output: unknown;
}>;
```

用模型生成的参数执行一次工具。

#### Parameters

##### context

`CallContext`

调用上下文；运行被取消或超时时其信号会中止。

##### input

`Readonly`\<`Record`\<`string`, `unknown`\>\>

模型生成的参数；在 JSON 工具协议下该对象还带有 `tool` 字段。

##### scope

执行模式；在处理委派的只读调研任务时 `readOnly` 为 true。

###### readOnly

`boolean`

#### Returns

`Promise`\<\{
  `completed?`: `boolean`;
  `output`: `unknown`;
\}\>

`output` 作为工具结果交还给模型；当证明任务已完成的工具成功后把 `completed` 设为 true，运行随之结束。

#### Remarks

取消：遵循 `context.signal`；观察到中止的工具应停止执行并拒绝。
