# Interface: RuntimeCapabilities

声明一个运行时支持哪些操作；依赖工具或工作区之前，先用 `AgentRuntime.capabilities` 读取它。

## Remarks

请求不支持的操作会使调用被拒绝并抛出 `AGENT_RUNTIME_UNSUPPORTED`。

## Properties

### maximumTimeoutMs

```ts
readonly maximumTimeoutMs: number;
```

普通任务的 `timeoutMs` 上限，单位为毫秒。

### maximumToolTimeoutMs?

```ts
readonly maximumToolTimeoutMs?: number;
```

传入 `tools` 的任务的 `timeoutMs` 上限，单位为毫秒；省略时适用 `maximumTimeoutMs`。

### toolProtocol?

```ts
readonly toolProtocol?: "native" | "json";
```

用于暴露 `AgentRuntimeInput.tools` 的协议；`native` 通过提供方自身的工具机制传入，`json` 要求模型以 JSON 工具调用的形式回复。

#### Remarks

省略时不支持传入 `tools`。

### workspace

```ts
readonly workspace: boolean;
```

支持 `runWorkspace` 时为 true。
