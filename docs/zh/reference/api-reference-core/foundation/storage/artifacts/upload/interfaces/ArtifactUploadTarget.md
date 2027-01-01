# Interface: ArtifactUploadTarget

把已受理的上传绑定到工作区，以及业务模块为它持有的预留。

## Remarks

调用方：`packages/core/foundation/storage/runtime/artifact-upload.ts` 中的 `persistArtifactUpload`；目标由 `apps/server/src/controllers/foundation/storage/artifact-upload.ts` 和 `packages/core/evaluation/application/benchmark-native-callbacks.ts` 生成。

## Properties

### context

```ts
readonly context: WorkspaceContext;
```

拥有上传制品的工作区。

### previous?

```ts
readonly previous?: ArtifactUploadReceipt;
```

此前一次相同上传的回执；存在时会重新校验内容并直接返回该回执，不再存储任何内容。

## Methods

### reserve()

```ts
reserve(): Promise<{
  associate(ref): Promise<ArtifactUploadReceipt>;
}>;
```

预留上传的业务标识。

#### Returns

`Promise`\<\{
  `associate`(`ref`): `Promise`\<[`ArtifactUploadReceipt`](ArtifactUploadReceipt.md)\>;
\}\>

一个对象，其 `associate` 把已存储的引用转换为回执。

#### Remarks

只在全部内容通过校验后调用，因此被截断或损坏的上传不会预留任何标识。
