# Interface: GeneratorAttachmentInput

一个待上传的附件。

## Properties

### bytes

```ts
bytes: Uint8Array;
```

附件的内容；必须是 UTF-8 文本。

### mime

```ts
mime: string;
```

附件的媒体类型。

### name

```ts
name: string;
```

不含目录的文件名。
