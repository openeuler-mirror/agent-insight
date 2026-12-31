# Interface: GeneratorAttachment

会话中单个附件的元数据。

## Properties

### mime

```ts
mime: string;
```

上传者提供的媒体类型。

### mtimeMs

```ts
mtimeMs: number;
```

上传时间，Unix 毫秒。

### name

```ts
name: string;
```

附件的名称；在会话内唯一。

### relPath

```ts
relPath: string;
```

附件在 `attachments/` 下的标签。

### size

```ts
size: number;
```

附件的大小，单位为字节。
