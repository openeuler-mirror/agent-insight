# Interface: GeneratorFileEntry

目录列表中的一项。

## Properties

### modified\_at

```ts
modified_at: string;
```

最后修改时间，ISO 8601 字符串。

### name

```ts
name: string;
```

条目的名称。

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

### type

```ts
type: "file" | "dir";
```

`file` 或 `dir`。
