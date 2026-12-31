# Interface: ArtifactUploadReceipt

把已存储制品与预留它的模块所持业务标识绑定起来的回执。

## Properties

### artifactId

```ts
readonly artifactId: string;
```

上传制品的业务标识，由预留它的模块分配。

### sha256

```ts
readonly sha256: string;
```

已存储内容的摘要，形式为 `sha256:<hex>`。

### size

```ts
readonly size: number;
```

已存储内容的大小，单位为字节。
