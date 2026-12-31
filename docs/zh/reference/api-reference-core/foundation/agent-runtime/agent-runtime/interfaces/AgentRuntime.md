# Interface: AgentRuntime

内置的 Agent 执行能力；评测、诊断和优化通过它运行模型任务和工作区编辑。

## Remarks

权限范围：任务使用调用方的 `context` 运行；它可以读写什么由调用模块及其工具决定。
跨请求状态：运行时不跨调用保存状态，因此重试是一次新的运行。依赖模型的运行通过 `bindRuntimeModel` 固定模型。
调用方：`apps/server/src/bootstrap/http.ts`、`apps/server/src/bootstrap/diagnosis-copilot.ts`、`packages/core/evaluation/application/workbench-native.ts`、`packages/core/evaluation/application/candidate-comparison.ts`、`extensions/diagnosis/analyzers/artifact-diagnosis/index.ts`、`extensions/evaluation/evaluators/opencode-judge.ts`。

## Properties

### key

```ts
readonly key: string;
```

运行时的稳定标识符；把它作为 `AgentRuntimeInput.agentKey` 传入。内置运行时使用 `opencode` 和 `platform-tool-agent`。

### modelBinding?

```ts
readonly modelBinding?: string;
```

固定模型快照的不透明指纹。

#### Remarks

仅当提供方运行固定模型时存在。把它作为 `AgentRuntimeInput.model` 传入，这样当模型变化时任务会以 `AGENT_RUNTIME_MODEL_CHANGED` 失败，而不会在另一个模型上运行。

### version

```ts
readonly version: string;
```

运行时实现的版本。

## Methods

### bindRuntimeModel()?

```ts
bindRuntimeModel?(context): Promise<string | undefined>;
```

返回把任务固定到项目当前启用模型的模型绑定。

#### Parameters

##### context

`CallContext`

调用上下文；携带调用方身份和项目范围。

#### Returns

`Promise`\<`string` \| `undefined`\>

可作为 `AgentRuntimeInput.model` 传入的绑定；未配置启用的模型时为 `undefined`。

#### Remarks

仅在运行时从模型登记表解析模型时可用。
调用方：`packages/core/diagnosis/adapters/diagnosis-model.ts`。

### capabilities()

```ts
capabilities(): RuntimeCapabilities;
```

返回支持的操作和超时上限。

#### Returns

[`RuntimeCapabilities`](RuntimeCapabilities.md)

启动时配置的能力；它们不会在调用之间变化。

### run()

```ts
run(context, input): Promise<AgentRuntimeOutput>;
```

运行一个 Agent 任务并返回其最终回复。

#### Parameters

##### context

`CallContext`

调用上下文；携带调用方身份和可选的中止信号。

##### input

[`AgentRuntimeInput`](AgentRuntimeInput.md)

任务；`agentKey` 必须等于本运行时的 `key`。

#### Returns

`Promise`\<[`AgentRuntimeOutput`](AgentRuntimeOutput.md)\>

最终回复；运行已经结束，其进程和临时文件已经释放。

#### Throws

AGENT_RUNTIME_INPUT_INVALID - `agentKey` 不是本运行时的 `key`、`prompt` 为空白或包含 NUL 字符、`timeoutMs` 超出允许范围，或者工具名不是唯一的小写标识符。

AGENT_RUNTIME_UNSUPPORTED - 传入了 `tools`，但未声明 `RuntimeCapabilities.toolProtocol`。

AGENT_RUNTIME_MODEL_REQUIRED - 项目未配置启用的模型。

AGENT_RUNTIME_MODEL_CHANGED - `input.model` 与当前登记的模型不匹配。

AGENT_RUNTIME_CANCELLED - `context.signal` 已中止，包括在等待空闲执行槽位时。

AGENT_RUNTIME_TIMEOUT - 运行超过了 `timeoutMs`。

AGENT_RUNTIME_VERIFICATION_REQUIRED - 没有工具报告完成，而 `requireToolCompletion` 不为 `false`。

AGENT_RUNTIME_TURN_LIMIT - Agent 需要的模型轮次超过了提供方允许的数量。

AGENT_RUNTIME_CONTEXT_LIMIT - 对话或工具输入超过了提供方的大小限制。

AGENT_RUNTIME_TOOL_OUTPUT_LIMIT - 单个工具结果超过了提供方的大小限制。

AGENT_RUNTIME_REPEATED_TOOL_FAILURE - 连续三次工具调用失败。

AGENT_RUNTIME_MODEL_OUTPUT_INVALID - 模型连续三次没有以合法的工具调用回复。

MODEL_COMPLETION_TRUNCATED - 模型输出在一次精简重试后再次被截断。

AGENT_RUNTIME_TOOLS_UNAVAILABLE - 提供方的工具通道未能就绪。

AGENT_RUNTIME_ISOLATION_UNAVAILABLE - 提供方无法验证其隔离配置。

AGENT_RUNTIME_CONFIG_INVALID - 提供方配置对请求的模型无效。

DIAGNOSIS_MODEL_REQUIRED - 模型服务没有返回补全结果。

AGENT_RUNTIME_FAILED - 提供方进程失败或没有返回完整的回复。

#### Remarks

超时：`timeoutMs` 从调用被受理时开始计时；超出进程级并发上限的调用会等待空闲槽位。
取消：在等待槽位和执行期间都遵循 `context.signal`。

#### Example

```ts
import type { AgentRuntime } from './agent-runtime';
import type { WorkspaceContext } from '../../common/context/call-context';

declare const runtime: AgentRuntime;
declare const context: WorkspaceContext;

const output = await runtime.run(context, { agentKey: runtime.key, prompt: 'Summarize the findings.', timeoutMs: 60_000 });
```

### runWorkspace()

```ts
runWorkspace(context, input): Promise<WorkspaceOutput>;
```

在隔离的临时工作区中运行一个 Agent 任务并返回编辑后的文件。

#### Parameters

##### context

`CallContext`

调用上下文；携带调用方身份和可选的中止信号。

##### input

[`WorkspaceInput`](WorkspaceInput.md)

任务和声明的文件；至少要声明一个路径。

#### Returns

`Promise`\<[`WorkspaceOutput`](WorkspaceOutput.md)\>

最终回复和运行后仍然存在的每个已声明路径的内容；临时目录已被删除。

#### Throws

AGENT_RUNTIME_INPUT_INVALID - `prompt` 或 `timeoutMs` 违反 `AgentRuntimeInput` 的规则，或者声明的路径违反 `WorkspaceInput` 中的规则。

AGENT_RUNTIME_UNSUPPORTED - `RuntimeCapabilities.workspace` 为 `false`。

AGENT_RUNTIME_MODEL_REQUIRED - 项目未配置启用的模型。

AGENT_RUNTIME_CANCELLED - `context.signal` 已中止。

AGENT_RUNTIME_TIMEOUT - 运行超过了 `timeoutMs`。

AGENT_RUNTIME_FAILED - 提供方进程失败、某个输出路径不是普通文件，或者输出超过 512 KiB。

AGENT_RUNTIME_ISOLATION_UNAVAILABLE - 提供方无法验证其隔离配置。

AGENT_RUNTIME_CONFIG_INVALID - 提供方配置无效。

#### Remarks

访问：Agent 读取每个已声明的路径，只编辑 `writable` 中的路径。
取消：遵循 `context.signal`；临时目录在调用拒绝前已被删除。
调用方：`apps/server/src/bootstrap/diagnosis-copilot.ts`。

#### Example

```ts
import type { AgentRuntime } from './agent-runtime';
import type { WorkspaceContext } from '../../common/context/call-context';

declare const runtime: AgentRuntime;
declare const context: WorkspaceContext;

const output = await runtime.runWorkspace(context, {
  prompt: 'Rewrite the summary section.',
  files: { 'README.md': '# Title' },
  writable: ['README.md'],
  onTool: async () => {},
});
```
