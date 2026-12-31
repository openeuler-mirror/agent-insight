# Interface: GeneratorFileInfo

工作区中单个文件或目录的元数据。

## Properties

### created\_at

```ts
created_at: string;
```

创建时间，ISO 8601 字符串；目录的创建时间等于 `modified_at`。

### isDirectory

```ts
isDirectory: boolean;
```

目录为 `true`。

### mimeType

```ts
mimeType: string;
```

文件为 `text/plain`，目录为 `inode/directory`。

### modified\_at

```ts
modified_at: string;
```

最后修改时间，ISO 8601 字符串。

### name

```ts
name: string;
```

路径的最后一段；根目录为 `workspace`。

### path

```ts
path: string;
```

`/workspace` 下的绝对路径。

### size

```ts
size: number;
```

文件大小，单位为字节；目录为 0。
