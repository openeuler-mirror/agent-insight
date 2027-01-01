# Interface: InteractiveAgentService

运行会暂停等待用户许可或回答的 Agent 会话，并把用户的回复转发给会话。

## Remarks

权限范围：`context` 必须携带 `workspaceId`；交互按项目、工作区和所有者隔离。
跨请求状态：每个提示连同请求编号一起存储。回复按请求编号和对话范围匹配，并按幂等键去重。
调用方：`packages/core/optimization/application/skill-generator.ts`；回复也经由 `apps/server/src/controllers/foundation/agent-runtime/platform-operations.ts` 到达。

## Methods

### reply()

```ts
reply(
   context, 
   input, 
   key
): Promise<{
  success: true;
}>;
```

提交用户对一个待处理提示的回答。

#### Parameters

##### context

`CallContext`

调用上下文；必须携带提出该提示时的 `workspaceId`。

##### input

[`InteractionReply`](../type-aliases/InteractionReply.md)

回答；`requestId`、`scope` 和 `kind` 必须与同一账号提出的待处理提示匹配。

##### key

`string`

幂等键；用同一个键重新提交相同的回答不产生任何操作，而对同一个提示提交不同的回答会冲突。

#### Returns

`Promise`\<\{
  `success`: `true`;
\}\>

确认回答已转发给 Agent 并已记录。

#### Throws

RUNTIME_INTERACTION_FORBIDDEN - `context` 未携带 `workspaceId`。

RUNTIME_INTERACTION_NOT_FOUND - 该账号和 scope 下没有与 `requestId` 匹配的待处理提示、提示已过期，或提示的类型与 `kind` 不同。

RUNTIME_INTERACTION_REPLY_CONFLICT - 该提示已经提交过不同的回答。

RUNTIME_INTERACTION_REPLY_UNCONFIRMED - 之前已提交过相同的回答，但确认仍未完成；请用同一个键重试。

RUNTIME_INTERACTIVE_PROVIDER_FAILED - Agent 服务器拒绝了该回答。

#### Remarks

幂等：重试沿用同一个 `key`；完全相同的重试直接返回成功，不会重新发送回答。
调用方：`packages/core/optimization/application/skill-generator.ts`、`apps/server/src/controllers/foundation/agent-runtime/platform-operations.ts`。
REST 对应接口：`POST /v1/platform/agent/respond`，该接口只接受 `generator` 范围。

### run()

```ts
run(
   context, 
   input, 
   emit
): Promise<{
  interaction: "timed-out" | "answered" | "auto-deny";
  runtimeId: string;
  text: string;
}>;
```

运行一次交互式 Agent 会话，并发出每个提示供调用方展示给用户。

#### Parameters

##### context

`CallContext`

调用上下文；必须携带 `workspaceId`，可以携带中止信号。

##### input

会话请求：对话 `scope`、开场 `prompt` 和两个超时值。

###### interactionTimeoutMs?

`number`

每个提示等待用户回复的时长，单位为毫秒；上限为 `timeoutMs`。

**Default Value**

`30000`

###### prompt

`string`

会话的开场消息。

###### scope

[`RuntimeInteractionScope`](../type-aliases/RuntimeInteractionScope.md)

本会话的提示所属的对话。

###### timeoutMs?

`number`

整个会话的预算，单位为毫秒。

**Default Value**

`120000`

##### emit

(`event`) => `void`

在会话运行期间接收每个提示和每次过期。

#### Returns

`Promise`\<\{
  `interaction`: `"timed-out"` \| `"answered"` \| `"auto-deny"`;
  `runtimeId`: `string`;
  `text`: `string`;
\}\>

最终回复、运行该会话的运行时标识符，以及交互的结束方式：至少提交了一个回复时为 `answered`，Agent 没有提出任何提示时为 `auto-deny`，某个提示过期时为 `timed-out`。

#### Throws

RUNTIME_INTERACTION_FORBIDDEN - `context` 未携带 `workspaceId`。

RUNTIME_INTERACTION_LIMIT - Agent 在一次会话中提出了超过 64 个提示。

RUNTIME_INTERACTIVE_PROVIDER_FAILED - 配置的 Agent 服务器失败或返回了无法使用的响应。

#### Remarks

超时：`timeoutMs` 限制整个会话，`interactionTimeoutMs` 限制每次等待回复的时间；过期的提示会以 `reject` 或 `null` 作答。
取消：中止 `context.signal` 会停止会话。

#### Example

```ts
import type { InteractiveAgentService, RuntimeDialogEvent } from './interactive-service';
import type { WorkspaceContext } from '../../common/context/call-context';

declare const service: InteractiveAgentService;
declare const context: WorkspaceContext;
declare const forward: (event: RuntimeDialogEvent) => void;

const result = await service.run(context, { scope: { kind: 'generator', sessionId: 'gen-1' }, prompt: 'Draft the Skill.' }, forward);
```
