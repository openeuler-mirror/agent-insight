# Interface: LangfuseTraceIntake

受理以 Langfuse 式密钥认证的、Langfuse 兼容的 Trace 导出。

## Remarks

调用方：`apps/server/src/controllers/observation/collector-integration.ts`。

## Methods

### authenticate()

```ts
authenticate(input): WorkspaceContext | Promise<WorkspaceContext>;
```

对 Langfuse 导出请求进行认证。

#### Parameters

##### input

取自请求的项目 id、公钥和私钥，以及请求 id。

###### projectId

`string`

###### publicKey

`string`

###### requestId

`string`

###### secretKey

`string`

#### Returns

`WorkspaceContext` \| `Promise`\<`WorkspaceContext`\>

密钥与配置的密钥对匹配时返回项目的调用上下文；校验个人采集密钥时返回 Promise。

#### Throws

LANGFUSE_AUTH_REQUIRED - 密钥既不匹配配置的密钥对，也不匹配任何个人采集密钥。

LANGFUSE_PROJECT_FORBIDDEN - 项目 id 与部署的项目不一致。

### ingest()

```ts
ingest(
   context, 
   content, 
   wire?
): Promise<{
  received: number;
  sessions: readonly string[];
  status: "accepted";
}>;
```

把 Langfuse Trace 导出作为一个 OTLP 批次受理。

#### Parameters

##### context

`WorkspaceContext`

`authenticate` 返回的调用上下文。

##### content

`Uint8Array`

原始 OTLP 请求体；JSON 或 protobuf，可选 gzip 压缩。

##### wire?

[`OtlpWireFormat`](../../trace-service/interfaces/OtlpWireFormat.md)

请求体的媒体类型、压缩方式和大小上限；缺省时按未压缩的 JSON 读取。

#### Returns

`Promise`\<\{
  `received`: `number`;
  `sessions`: readonly `string`[];
  `status`: `"accepted"`;
\}\>

受理结果；`received` 是 Span 数，`sessions` 是导出数据中找到的 Trace id。

#### Throws

LANGFUSE_TRACE_INVALID - 请求体不是合法的 OTLP 导出。

LANGFUSE_TRACE_TOO_LARGE - 解码后的请求体超过 `wire.maxBytes`。

TRACE_ARTIFACT_UNAVAILABLE - 批次无法存储。

TRACE_STORAGE_UNAVAILABLE - 事务存储未提交；可重试。

#### Remarks

幂等：回执键由内容派生，因此相同的导出只存储一次。
REST 对应接口：`POST /v1/projects/{projectId}/observation/langfuse/api/public/otel/v1/traces`。

#### Example

```ts
import type { LangfuseTraceIntake } from './collector-integration-service';
import type { WorkspaceContext } from '../../foundation/common/context/call-context';

declare const intake: LangfuseTraceIntake;
declare const context: WorkspaceContext;
declare const body: Uint8Array;

const accepted = await intake.ingest(context, body);
console.log(accepted.received);
```
