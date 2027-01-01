# Interface: ArtifactStore

按 SHA-256 摘要存储制品内容；同一工作区内的相同内容只存储一次。

## Remarks

权限范围：每次调用都需要 `WorkspaceContext`；引用只能用同一工作区的上下文读取或删除。
调用方：`packages/core/evaluation/application/harbor-native-jobs.ts`、`packages/core/observation/adapters/telemetry-archive.ts`、`packages/core/optimization/application/skill-generator.ts`、`packages/core/foundation/storage/runtime/artifact-upload.ts`、`extensions/evaluation/benchmarks/harbor/index.ts`。

## Methods

### put()

```ts
put(context, content): Promise<ArtifactRef>;
```

成功返回的引用可从同一部署的其他实例读取。

#### Parameters

##### context

`WorkspaceContext`

拥有该制品的工作区。

##### content

`AsyncIterable`\<`Uint8Array`\<`ArrayBufferLike`\>\>

分块的内容；写入时边流式处理边计算摘要。

#### Returns

`Promise`\<`ArtifactRef`\>

已存储内容的引用；`revision` 是其 SHA-256 十六进制摘要，`digest` 是带 `sha256:` 前缀的同一值。

#### Remarks

取消：流式处理期间遵循 `context.signal`；中止或失败的上传不会留下文件。

### read()

```ts
read(context, ref): Promise<AsyncIterable<Uint8Array<ArrayBufferLike>, any, any>>;
```

以流的方式读取制品内容。

#### Parameters

##### context

`WorkspaceContext`

拥有该制品的工作区。

##### ref

`ArtifactRef`

`put` 返回的引用。

#### Returns

`Promise`\<`AsyncIterable`\<`Uint8Array`\<`ArrayBufferLike`\>, `any`, `any`\>\>

分块的内容；存储在流式处理期间校验大小和摘要，不匹配时拒绝。

#### Remarks

取消：流式处理期间遵循 `context.signal`。

### remove()

```ts
remove(context, ref): Promise<void>;
```

删除制品。

#### Parameters

##### context

`WorkspaceContext`

拥有该制品的工作区。

##### ref

`ArtifactRef`

`put` 返回的引用。

#### Returns

`Promise`\<`void`\>

文件解除链接后才完成的 Promise。

#### Remarks

删除已不存在的制品会成功返回。
