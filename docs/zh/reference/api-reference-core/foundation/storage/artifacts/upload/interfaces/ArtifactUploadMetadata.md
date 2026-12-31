# Interface: ArtifactUploadMetadata

描述客户端声明的一次上传；宿主据此校验内容。

## Properties

### mediaType

```ts
readonly mediaType: string;
```

内容的媒体类型；不超过 128 个字符。

### name

```ts
readonly name: string;
```

文件名；以字母或数字开头，可包含 `.`、`_`、`-` 和 `/`，长度不超过 128 个字符。

### sha256

```ts
readonly sha256: string;
```

声明的内容摘要，形式为 `sha256:` 加 64 位小写十六进制数字。

### sizeBytes

```ts
readonly sizeBytes: number;
```

声明的内容大小，单位为字节；正的安全整数。
